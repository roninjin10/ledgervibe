import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect } from "effect";
import {
  LedgerStore,
  StorageFailure,
  memoryLayer,
  payoutSaga,
  post,
  report,
  sqliteLayer,
  voidEntry,
} from "ledgervibe";
import * as m from "../dist/examples/marketplace.ledger.js";
import * as f from "../dist/examples/fx-treasury.ledger.js";
import * as s from "../dist/examples/subscription-billing.ledger.js";
const run = (layer, body) =>
  Effect.runPromise(Effect.gen(body).pipe(Effect.provide(layer)));
const fail = (eff) => Effect.flip(eff);
const balance = (r, name, c = "USD") =>
  r.balances.find((x) => x.account.name === name && x.currency === c)?.balance;
for (const [backend, layer] of [
  ["memory", memoryLayer],
  ["sqlite", sqliteLayer(":memory:")],
]) {
  test(backend + " keeps posting and voiding distinct", () =>
    run(layer, function* () {
      const sale = yield* m.checkout(
        "sale-42",
        m.USD.money(8n),
        m.USD.money(1n),
      );
      const next = { key: "sale-43", name: sale.name, legs: sale.legs };
      const before = yield* report;
      for (const operation of [
        post(sale.key),
        voidEntry(next),
        post(null),
        post({ key: "bad", name: "bad" }),
        voidEntry(" "),
      ]) {
        assert.equal((yield* fail(operation))._tag, "InvalidPosting");
        assert.deepEqual(yield* report, before);
      }
      assert.equal((yield* post(next)).sequence, 2);
      assert.equal((yield* voidEntry(sale.key)).reversalOf, sale.key);
    }),
  );
  test(backend + " snapshots entry money before the Effect runs", () =>
    run(layer, function* () {
      const usd = m.USD.money;
      const amount = { ...usd(10n) };
      const sale = m.checkout("sale", amount, usd(2n));
      amount.units = 20n;
      amount.currency = "EUR";
      const receipt = yield* sale;
      assert.deepEqual(receipt.inputs, [usd(10n), usd(2n)]);
      assert.deepEqual(receipt.legs.map((leg) => leg.amount), [10n, 8n, 2n]);
      assert.ok(receipt.legs.every((leg) => leg.currency === "USD"));
      assert.deepEqual(yield* m.checkout("sale", usd(10n), usd(2n)), receipt);
      assert.equal(
        (yield* fail(m.checkout("sale", usd(20n), usd(2n))))._tag,
        "IdempotencyConflict",
      );
    }),
  );
  test(backend + " rejects malformed money before evaluating legs", () =>
    run(layer, function* () {
      const usd = m.USD.money;
      for (const operation of [
        m.checkout("sale", usd(10n), { currency: "USD", units: 2 }),
        m.checkout("sale", usd(10n)),
        m.checkout("sale", null, usd(2n)),
        m.checkout("sale", { units: 10n }, { units: 2n }),
        f.capitalize("sale", undefined),
      ])
        assert.equal((yield* fail(operation))._tag, "InvalidPosting");
      assert.deepEqual((yield* report).history, []);
      assert.equal((yield* m.checkout("sale", usd(10n), usd(2n))).sequence, 1);
    }),
  );
  test(backend + " rejects sparse postings without consuming their key", () =>
    run(layer, function* () {
      const sale = m.checkout("sale", m.USD.money(10n), m.USD.money(2n));
      const { legs, inputs, name } = yield* sale;
      const valid = { legs, inputs, name, key: "next" };
      for (const sparse of [{ inputs: Array(1) }, { legs: Array(1) }])
        assert.equal(
          (yield* fail(post({ ...valid, ...sparse })))._tag,
          "InvalidPosting",
        );
      assert.equal((yield* report).history.length, 1);
      const receipt = yield* post(valid);
      assert.equal(receipt.sequence, 2);
      assert.deepEqual(yield* post(valid), receipt);
    }),
  );
  test(backend + " atomic retries, guards and conflicts", () =>
    run(layer, function* () {
      const n = 900719925474099312345678n,
        usd = m.USD.money;
      const p = m.checkout("1", usd(n), usd(3n));
      const [a, b] = yield* Effect.all([p, p], { concurrency: 2 });
      assert.deepEqual(a, b);
      a.legs[0].amount = 0n;
      assert.equal((yield* p).legs[0].amount, n);
      assert.equal(
        (yield* fail(m.checkout("1", usd(n), usd(4n))))._tag,
        "IdempotencyConflict",
      );
      assert.equal(
        (yield* fail(m.checkout("2", usd(1n), usd(4n))))._tag,
        "InvalidPosting",
      );
      assert.equal(
        (yield* fail(m.checkout("3", usd(10n), f.EUR.money(1n))))._tag,
        "InvalidPosting",
      );
      assert.equal(
        (yield* fail(m.payout(m.PayoutId("4"), m.USD.positive(n))))._tag,
        "InsufficientFunds",
      );
      assert.equal(
        (yield* fail(post({ key: "bad", name: "raw", legs: [b.legs[0]] })))
          ._tag,
        "InvalidPosting",
      );
      const r = yield* m.trialBalanceZero;
      assert.equal(r.history.length, 1);
      assert.equal(balance(r, "Cash"), n);
      assert.equal(balance(r, "MerchantPayable"), n - 3n);
      yield* m.fullRefund("full", usd(n), usd(3n));
      yield* m.checkout("next", usd(100n), usd(10n));
      yield* m.reserveChargeback("reserve", usd(20n));
      yield* m.partialRefund("refund", usd(30n));
      yield* m.payout(m.PayoutId("4"), m.USD.positive(40n));
      const end = yield* report;
      assert.equal(balance(end, "Cash"), 30n);
      assert.equal(balance(end, "MerchantPayable"), 0n);
      assert.equal(balance(end, "Reserve"), 20n);
      assert.deepEqual(end.trialBalance, { USD: 0n });
    }),
  );
  test(backend + " rejects voiding unknown keys and reversal keys", () =>
    run(layer, function* () {
      yield* m.checkout("original", m.USD.money(8n), m.USD.money(0n));
      const reversal = yield* voidEntry("original");
      assert.equal(reversal.key, "@void/original");
      assert.equal(reversal.reversalOf, "original");
      const before = yield* report;
      assert.equal(before.history.length, 2);
      for (const key of ["missing", reversal.key]) {
        const error = yield* fail(voidEntry(key));
        assert.equal(error._tag, "InvalidPosting");
        assert.equal(error.reason, "Unknown original");
        assert.deepEqual(yield* report, before);
      }
    }),
  );
  test(backend + " FX position balances", () =>
    run(layer, function* () {
      yield* f.capitalize("capital", f.USD.money(100n));
      yield* f.convertFx(f.FxId("fx"), f.USD.money(80n), f.EUR.money(72n));
      const r = yield* report;
      assert.equal(balance(r, "Treasury"), 20n);
      assert.equal(balance(r, "Position", "EUR"), -72n);
      assert.deepEqual(r.trialBalance, { USD: 0n, EUR: 0n });
    }),
  );
  test(backend + " keeps uncertain payouts posted for reconciliation", () =>
    run(layer, function* () {
      const usd = s.USD.money;
      yield* s.topUp("top", usd(100n));
      const accepted = new Set();
      const provider = ({ key }) => {
        if (accepted.has(key)) return Effect.succeed("already paid");
        accepted.add(key);
        return Effect.fail("timeout");
      };
      const options = { isDecline: (error) => error === "declined" };
      const pay = payoutSaga(s.distribute("bank", usd(10n)), provider, options);
      assert.equal(yield* fail(pay), "timeout");
      assert.ok(accepted.has("bank"));
      assert.equal(balance(yield* report, "Bank"), 90n);
      assert.equal(yield* pay, "already paid");
      for (const [key, failure] of [
        ["defect", Effect.die("unknown")],
        ["interrupted", Effect.interrupt],
        ["mixed", Effect.failCause(Cause.combine(Cause.fail("declined"), Cause.fail("timeout")))],
      ]) {
        const outcome = yield* Effect.exit(
          payoutSaga(s.distribute(key, usd(10n)), () => failure, options),
        );
        assert.equal(outcome._tag, "Failure");
      }
      const r = yield* report;
      assert.equal(r.history.length, 5);
      assert.equal(balance(r, "Bank"), 60n);
      assert.ok(!r.history.some((row) => row.reversalOf));
    }),
  );
  test(backend + " defaults to reversing failures and interruptions", () =>
    run(layer, function* () {
      const usd = s.USD.money;
      yield* s.topUp("top", usd(10n));
      for (const [key, failure] of [
        ["failed", Effect.fail("declined")],
        ["interrupted", Effect.interrupt],
      ]) {
        const outcome = yield* Effect.exit(
          payoutSaga(s.distribute(key, usd(10n)), () => failure),
        );
        assert.equal(outcome._tag, "Failure");
        assert.equal((yield* report).history.at(-1).reversalOf, key);
      }
    }),
  );
  test(backend + " reports both the decline and failed reversal", () =>
    run(layer, function* () {
      const store = yield* LedgerStore;
      const failure = new StorageFailure({ cause: "disk full" });
      yield* s.topUp("top", s.USD.money(10n));
      const outcome = yield* Effect.exit(
        s.bankFailure("bank", s.USD.money(10n)).pipe(
          Effect.provideService(LedgerStore, {
            ...store,
            voidEntry: () => Effect.fail(failure),
          }),
        ),
      );
      assert.equal(outcome._tag, "Failure");
      assert.deepEqual(outcome.cause.reasons.map((reason) => reason.error), [
        "bank declined",
        failure,
      ]);
      assert.equal((yield* report).history.length, 2);
    }),
  );
  test(backend + " Saga compensates exactly once", () =>
    run(layer, function* () {
      const usd = s.USD.money;
      yield* s.topUp("top", usd(200n));
      yield* s.meter("meter", usd(50n));
      yield* s.release("release", usd(40n));
      assert.equal(
        yield* fail(s.bankFailure("bank", usd(40n))),
        "bank declined",
      );
      yield* voidEntry("bank");
      assert.equal(
        (yield* fail(s.bankFailure("bank", usd(40n))))._tag,
        "InvalidPosting",
      );
      const r = yield* report;
      assert.equal(balance(r, "Bank"), 200n);
      assert.equal(balance(r, "Deferred"), 10n);
      assert.equal(balance(r, "Distribution"), 0n);
      assert.equal(r.history.length, 5);
      assert.equal(r.history.at(-1).reversalOf, "bank");
    }),
  );
}
test("Docs: After reopening SQLite, retrying a sale returns its original sequence. A failed refund adds no entry.", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lv-"));
  try {
    const db = () => sqliteLayer(join(dir, "journal.db"));
    const p = m.checkout("key", m.USD.money(8n), m.USD.money(0n));
    await run(db(), function* () {
      yield* p;
      yield* fail(m.partialRefund("over", m.USD.money(9n)));
    });
    await run(db(), function* () {
      assert.equal((yield* p).sequence, 1);
      assert.equal((yield* report).history.length, 1);
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
});

for (const [backend, layer] of [
  ["memory", memoryLayer],
  ["sqlite", sqliteLayer(":memory:")],
]) {
  test(backend + " rejects chart drift without consuming the key", () =>
    run(layer, function* () {
      const cash = { name: "Cash", kind: "asset", allowNegative: false };
      const equity = { name: "Equity", kind: "equity", allowNegative: false };
      const deposit = (key, account) =>
        post({
          key,
          name: "deposit",
          legs: [
            { account, currency: "USD", side: "debit", amount: 5n },
            { account: equity, currency: "USD", side: "credit", amount: 5n },
          ],
        });
      yield* deposit("first", cash);
      for (const malformed of [null, undefined, { ...cash, name: 42 }]) {
        const error = yield* fail(deposit("next", malformed));
        assert.equal(error._tag, "InvalidPosting");
        assert.equal(error.reason, "Invalid journal leg");
        assert.equal((yield* report).history.length, 1);
      }
      for (const drift of [{ kind: "expense" }, { allowNegative: true }]) {
        const error = yield* fail(deposit("next", { ...cash, ...drift }));
        assert.equal(error._tag, "InvalidPosting");
        assert.equal(error.reason, "Chart changed: Cash");
        assert.equal((yield* report).history.length, 1);
      }
      yield* deposit("next", cash);
      const r = yield* report;
      assert.equal(r.history.length, 2);
      assert.equal(balance(r, "Cash"), 10n);
    }),
  );
}
