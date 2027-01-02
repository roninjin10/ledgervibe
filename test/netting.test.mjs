import { test } from "node:test";
import assert from "node:assert/strict";
import { Effect } from "effect";
import { memoryLayer, sqliteLayer, post, report, voidEntry } from "ledgervibe";

const cash = { name: "Cash", kind: "asset", allowNegative: false };
const position = { name: "Position", kind: "asset", allowNegative: true };

function flows(currency, received, spent) {
  return [
    { currency, account: cash, side: "credit", amount: spent },
    { currency, account: position, side: "debit", amount: spent },
    { currency, account: cash, side: "debit", amount: received },
    { currency, account: position, side: "credit", amount: received },
  ];
}

function* amounts() {
  for (const received of [0n, 1n, 2n])
    for (const spent of [0n, 1n, 2n])
      yield { received, spent, net: received - spent };
}

// Interleave the currencies, then reverse the order to put receipts first.
function* batches() {
  for (const usd of amounts()) {
    for (const eur of amounts()) {
      const dollars = flows("USD", usd.received, usd.spent);
      const euros = flows("EUR", eur.received, eur.spent);
      const legs = dollars.flatMap((leg, i) => [leg, euros[i]]);
      const net = { USD: usd.net, EUR: eur.net };
      const label = `USD +${usd.received} -${usd.spent}, EUR +${eur.received} -${eur.spent}`;
      yield { legs, net, label: label + ", spend first" };
      yield { legs: legs.toReversed(), net, label: label + ", receive first" };
    }
  }
}

function checkBalances(audit, usd, eur, label) {
  assert.deepEqual(audit.trialBalance, { USD: 0n, EUR: 0n }, label);
  assert.equal(audit.balances.length, 4, label);
  const balances = Object.fromEntries(
    audit.balances.map(({ currency, account, balance }) => [
      currency + "/" + account.name,
      balance,
    ]),
  );
  assert.deepEqual(
    balances,
    {
      "USD/Cash": usd,
      "USD/Position": -usd,
      "EUR/Cash": eur,
      "EUR/Position": -eur,
    },
    label,
  );
}

const run = (layer, body) =>
  Effect.runPromise(Effect.gen(body).pipe(Effect.provide(layer)));

for (const [backend, layer] of [
  ["memory", memoryLayer],
  ["sqlite", sqliteLayer(":memory:")],
]) {
  test(backend + " checks net cash per currency after all legs", async () => {
    let posted = 0;
    let refused = 0;
    for (const { legs, net, label } of batches()) {
      const posting = { key: "batch", name: "net", legs };
      // Provision a fresh book for every batch, with zero initial cash.
      await run(layer, function* () {
        if (net.USD < 0n || net.EUR < 0n) {
          const error = yield* Effect.flip(post(posting));
          assert.equal(error._tag, "InsufficientFunds", label);
          assert.equal(error.account, "Cash", label);
          assert.ok(net[error.currency] < 0n, label);
          assert.equal(error.balance, net[error.currency], label);
          assert.deepEqual(
            yield* report,
            { history: [], balances: [], trialBalance: {} },
            label,
          );
          refused++;
          return;
        }

        const receipt = yield* post(posting);
        assert.deepEqual(receipt, { ...posting, sequence: 1 }, label);
        const audit = yield* report;
        assert.deepEqual(audit.history, [receipt], label);
        checkBalances(audit, net.USD, net.EUR, label);
        posted++;
      });
    }
    assert.deepEqual({ posted, refused }, { posted: 72, refused: 90 });
  });

  test(backend + " rolls back FX reversals when one currency is short", () =>
    run(layer, function* () {
      const n = 9_007_199_254_740_993n;
      const deposit = {
        key: "fund",
        name: "deposit",
        legs: [...flows("USD", n, 0n), ...flows("EUR", n, 0n)],
      };
      // Equal and opposite residuals conserve the global sum only.
      const crossed = {
        ...deposit,
        legs: [
          ...deposit.legs,
          { account: cash, currency: "USD", side: "debit", amount: 1n },
          { account: cash, currency: "EUR", side: "credit", amount: 1n },
        ],
      };
      const error = yield* Effect.flip(post(crossed));
      assert.equal(error._tag, "InvalidPosting");
      assert.match(error.reason, /^Unbalanced (USD|EUR)$/);
      assert.equal((yield* post(deposit)).sequence, 1);
      yield* post({
        key: "spend",
        name: "spend",
        legs: flows("EUR", 0n, 1n),
      });
      const before = yield* report;
      checkBalances(before, n, n - 1n);
      const failure = yield* Effect.flip(voidEntry("fund"));
      assert.equal(failure._tag, "InsufficientFunds");
      assert.equal(failure.currency, "EUR");
      assert.equal(failure.account, "Cash");
      assert.equal(failure.balance, -1n);
      assert.deepEqual(yield* report, before);

      yield* voidEntry("spend");
      const reversal = yield* voidEntry("fund");
      assert.equal(reversal.sequence, 4);
      assert.deepEqual(yield* voidEntry("fund"), reversal);
      const end = yield* report;
      assert.equal(end.history.length, 4);
      checkBalances(end, 0n, 0n);
    }),
  );
}
