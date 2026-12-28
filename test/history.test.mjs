import { test } from "node:test";
import assert from "node:assert/strict";
import { Effect } from "effect";
import { memoryLayer, sqliteLayer, report, post, voidEntry } from "ledgervibe";

const replay = process.env.HISTORY_SEED;
const seeds = replay ? [Number(replay)] : Array.from({ length: 12 }, (_, i) => i + 1);
const account = (name, kind, allowNegative = false) => ({ name, kind, allowNegative });
const Cash = account("Cash", "asset");
const Fees = account("Fees", "expense");
const Payable = account("Payable", "liability");
const Revenue = account("Revenue", "revenue");
const Equity = account("Equity", "equity", true);
const debit = (account, amount) => ({ account, side: "debit", amount });
const credit = (account, amount) => ({ account, side: "credit", amount });
// Deltas are stated by hand so the model never applies the runtime's sign rules.
const operations = {
  fund: (n) => [[debit(Cash, n), credit(Equity, n)], { Cash: n, Equity: n }],
  sale: (n, fee = n % 7n) => [
    [debit(Cash, n), credit(Payable, n - fee), credit(Revenue, fee)],
    { Cash: n, Payable: n - fee, Revenue: fee },
  ],
  payout: (n) => [[debit(Payable, n), credit(Cash, n)], { Payable: -n, Cash: -n }],
  expense: (n) => [[debit(Fees, n), credit(Cash, n)], { Fees: n, Cash: -n }],
  draw: (n) => [[debit(Equity, n), credit(Cash, n)], { Equity: -n, Cash: -n }],
};
const mapLegs = (p, f) => ({ ...p, legs: p.legs.map((leg, i) => ({ ...leg, ...f(leg, i) })) });
const corruptions = {
  skewed: [(p) => mapLegs(p, (l, i) => ({ amount: l.amount + (i ? 0n : 1n) })), /^Unbalanced /],
  crossed: [(p) => mapLegs(p, (l, i) => (i ? {} : { currency: l.currency === "USD" ? "EUR" : "USD" })), /^Unbalanced /],
  negative: [(p) => mapLegs(p, (l) => ({ amount: -l.amount })), /^Invalid journal leg$/],
  reserved: [(p) => ({ ...p, key: "@void/" + p.key }), /^Reserved reversal$/],
  forged: [(p) => ({ ...p, reversalOf: p.key }), /^Reserved reversal$/],
};
const generator = (seed) => (bound) => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) % bound;
};
function commit(model, posting, currency, delta) {
  const next = new Map(model.balances);
  for (const [name, change] of Object.entries(delta)) {
    const id = `${currency}/${name}`;
    next.set(id, (next.get(id) ?? 0n) + change);
  }
  const overdrawn = new Map([...next].filter(([id, n]) => n < 0n && !id.endsWith("/Equity")));
  if (overdrawn.size) return { tag: "InsufficientFunds", overdrawn };
  const journal = { ...posting, sequence: model.history.length + 1 };
  model.balances = next;
  model.history.push(journal);
  return { journal };
}
function undo(model, entry) {
  const { posting, currency, delta } = entry;
  const command = { label: "void " + posting.key, effect: voidEntry(posting.key) };
  if (entry.reversal) return { ...command, outcome: "void retried", expected: { journal: entry.reversal } };
  const flipped = mapLegs(posting, (l) => ({ side: l.side === "debit" ? "credit" : "debit" }));
  const reversal = { key: "@void/" + posting.key, name: "voidEntry", reversalOf: posting.key, legs: flipped.legs };
  const negated = Object.fromEntries(Object.entries(delta).map(([name, n]) => [name, -n]));
  const expected = commit(model, reversal, currency, negated);
  entry.reversal = expected.journal;
  return { ...command, outcome: expected.journal ? "voided" : "void overdrawn", expected };
}
function choose(model, pick) {
  const { entries } = model;
  const any = (values) => values[pick(values.length)];
  const key = "e" + entries.length; // A rejected key is offered again by the next fresh post.
  const roll = entries.length ? pick(11) : 0;
  if (roll <= 5) {
    const currency = any(["USD", "EUR"]);
    const name = any(Object.keys(operations));
    const amount = BigInt(1 + pick(100)) * 1_000_000_000_000_000_003n; // Beyond Number precision.
    const [legs, delta] = operations[name](amount);
    const posting = mapLegs({ key, name, legs }, () => ({ currency }));
    const label = `post ${key} ${name} ${currency} ${amount}`;
    if (roll === 5) {
      const kind = any(Object.keys(corruptions));
      const [corrupt, reason] = corruptions[kind];
      return { label: `${label} ${kind}`, effect: post(corrupt(posting)), outcome: "invalid post", expected: { tag: "InvalidPosting", reason } };
    }
    const expected = commit(model, posting, currency, delta);
    if (expected.journal) entries.push({ posting, currency, delta, receipt: expected.journal });
    return { label, effect: post(posting), outcome: expected.journal ? "posted" : "post overdrawn", expected };
  }
  const entry = any(entries);
  const { posting, receipt } = entry;
  if (roll === 6) return { label: "retry " + posting.key, effect: post(posting), outcome: "post retried", expected: { journal: receipt } };
  if (roll === 7) {
    const changed = mapLegs(posting, (l) => ({ amount: l.amount * 2n }));
    return { label: "conflict " + posting.key, effect: post(changed), outcome: "conflict", expected: { tag: "IdempotencyConflict", key: posting.key } };
  }
  if (roll < 10) return undo(model, entry);
  const target = any([key, "@void/" + posting.key]);
  return { label: "void " + target, effect: voidEntry(target), outcome: "invalid void", expected: { tag: "InvalidPosting", reason: /^Unknown original$/ } };
}
function* check(model, { effect, expected }) {
  const result = yield* Effect.match(effect, { onSuccess: (journal) => ({ journal }), onFailure: (error) => ({ error }) });
  if (expected.journal) assert.deepEqual(result, { journal: expected.journal });
  else {
    const { error } = result;
    assert.equal(error?._tag, expected.tag);
    if (expected.reason) assert.match(error.reason, expected.reason);
    if (expected.key) assert.equal(error.key, expected.key);
    if (expected.overdrawn) assert.equal(error.balance, expected.overdrawn.get(`${error.currency}/${error.account}`));
  }
  const actual = yield* report;
  assert.deepEqual(actual.history, model.history);
  assert.deepEqual(new Map(actual.balances.map((b) => [`${b.currency}/${b.account.name}`, b.balance])), model.balances);
  const currencies = new Set([...model.balances.keys()].map((id) => id.split("/")[0]));
  assert.deepEqual(actual.trialBalance, Object.fromEntries([...currencies].map((c) => [c, 0n])));
}
for (const [backend, layer] of [
  ["memory", memoryLayer],
  ["sqlite", sqliteLayer(":memory:")],
]) {
  test("Docs: Generated histories on " + backend + " match an independent ledger and unwind to zero.", async () => {
    const seen = new Set();
    for (const seed of seeds) {
      const trace = [];
      const history = Effect.gen(function* () {
        const pick = generator(seed);
        const model = { balances: new Map(), history: [], entries: [] };
        const step = function* (command) {
          trace.push(`${trace.length + 1}. ${command.label} => ${command.outcome}`);
          seen.add(command.outcome);
          yield* check(model, command);
        };
        for (let i = 0; i < 60; i++) yield* step(choose(model, pick));
        // Undoing outflows first guarantees that every remaining reversal is funded.
        const inflow = (e) => Number(["fund", "sale"].includes(e.posting.name));
        const open = model.entries.filter((e) => !e.reversal).sort((a, b) => inflow(a) - inflow(b));
        for (const entry of open) yield* step(undo(model, entry));
        const end = yield* report;
        assert.equal(end.history.length, 2 * model.entries.length);
        for (const row of end.balances) assert.equal(row.balance, 0n, row.account.name);
      });
      try {
        await Effect.runPromise(history.pipe(Effect.provide(layer)));
      } catch (cause) {
        const command = `HISTORY_SEED=${seed} node --test test/history.test.mjs`;
        throw new Error(`${backend} history failed. Replay: ${command}\n${trace.join("\n")}`, { cause });
      }
    }
    if (!replay)
      assert.deepEqual([...seen].sort(), [
        "conflict", "invalid post", "invalid void", "post overdrawn", "post retried",
        "posted", "void overdrawn", "void retried", "voided",
      ]);
  });
}
