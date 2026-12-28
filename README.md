# LedgerVibe

[![CI](https://github.com/roninjin10/ledgervibe/actions/workflows/ci.yml/badge.svg)](https://github.com/roninjin10/ledgervibe/actions/workflows/ci.yml)

A `.ledger` file is a VibeLang module with double-entry declarations. Before emitting code, LedgerVibe subtracts the credits from the debits in **each currency**. Every coefficient must vanish. The generated functions return Effect 4 transactions backed by memory or SQLite.

```ts
currency USD { decimals 2; minor "cents" }
account Cash<C: Currency> { kind asset; allowNegative false }
account MerchantPayable<C: Currency> { kind liability }
account PlatformRevenue<C: Currency> { kind revenue }
invariant trialBalanceZero

entry checkout<C: Currency>(idempotencyKey: string, amount: Money<C>, fee: Money<C>) requires amount >= fee {
  debit Cash<C> amount
  credit MerchantPayable<C> amount - fee
  credit PlatformRevenue<C> fee
}
```

Remove the last credit and the compiler identifies exactly what went missing. The [negative fixture](test/fixtures/bad-unbalanced.ledger) produces

```text
test/fixtures/bad-unbalanced.ledger(7,1): LV1001 broken [USD] debit - credit residual: fee
```

## Run it

Use Node 26.15.1 in an ESM project. From this checkout, `npm ci` builds the runtime and three example modules with VibeLang 0.0.16 and Effect 4.2.1.

```sh
npm ci
node bin/ledgervibe.mjs lower examples/marketplace.ledger
node bin/ledgervibe.mjs check examples/*.ledger
node bin/ledgervibe.mjs build examples/*.ledger
npm test
npm run verify
```

Use the emitted modules directly from TypeScript or JavaScript.

```ts
import { Effect } from "effect"
import { sqliteLayer, report } from "ledgervibe"
import { checkout, USD } from "./dist/examples/marketplace.ledger.js"

const settlement = Effect.gen(function* () {
  const sale = checkout("sale-42", USD.money(1000n), USD.money(30n))
  yield* sale
  yield* sale
  return yield* report
})
const audit = await Effect.runPromise(settlement.pipe(Effect.provide(sqliteLayer("book.db"))))
console.log(audit.trialBalance.USD) // 0n
```

Use `post(posting)` to append a journal and `voidEntry(key)` to reverse an original entry. Swapping their argument types fails with `InvalidPosting` and leaves the journal unchanged.

The same key and payload return the original receipt. A changed payload fails with `IdempotencyConflict`. Posting beyond a constrained balance fails with `InsufficientFunds` and leaves no partial journal.

After upgrading, rebuild your `.ledger` files so generated entries capture each money argument at call time and reject malformed money before evaluating posting expressions. Existing journals need no migration.

For a provider that can time out after accepting a payout, pass `{ isDecline: error => error === "bank declined" }` as the third argument to `payoutSaga`, adapting the predicate to the provider's confirmed declines. This leaves unknown outcomes posted for reconciliation. The two-argument form attempts reversal on every provider failure or interruption. See the [payout contract](docs/language.md#payouts).

## Race evidence

With seed 1, VibeLang’s `Experimental.FuzzSimulation` shrank a naive lost update to two one-unit withdrawals. The generated marketplace ran **2,000 evaluations with zero discards**. Each raced two payments and a duplicate retry against 100 units, checking both balances, the journal, and the trial balance. [Reproduce the campaign](docs/evidence/README.md).

## Explore

- [Marketplace](examples/marketplace.ledger) splits fees, pays merchants, handles refunds and sets aside reserves.
- [FX treasury](examples/fx-treasury.ledger) offsets USD and EUR independently through position accounts.
- [Subscription billing](examples/subscription-billing.ledger) moves prepaid value into deferred and earned revenue, then compensates a failed bank payout.
- [Language and runtime contract](docs/language.md) covers supported arithmetic, CLI output and operational limits.
- [Agent instructions](SKILL.md) are also available through `ledgervibe prompt`.

This is a reference ledger. SQLite replays the journal on writes. External payment recovery requires provider idempotency and reconciliation.

## Behaviors checked by the test suite

<!-- smithers:examples -->
- A posting that leaves a residual fee fails the balance check. The compiler reports `LV1001`. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/docs.test.mjs#L28)
- The README checkout accepts a fee equal to the amount. A larger fee fails without changing the journal. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/docs.test.mjs#L38)
- Opposite USD and EUR residuals each produce LV1001. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/compiler.test.mjs#L90)
- After reopening SQLite, retrying a sale returns its original sequence. A failed refund adds no entry. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/runtime.test.mjs#L266)
- Three SQLite connections compete for 100 units. One 80-unit withdrawal posts and leaves 20. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/sqlite.test.mjs#L11)
- The schedule campaign finds a lost update in the naive withdrawal and checks 2,000 marketplace races. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/concurrency.test.mjs#L4)
- The benchmark checks three examples and reports median and p95 over 31 samples after 15 warmups. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/benchmark.test.mjs#L5)
<!-- tests 8fdb7d9724beec750143474bc2b61711f496f644b65329dfa30a6769f8ff1bf1 -->
<!-- /smithers:examples -->

[Refresh these examples](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing any linked test. Each page records the tests it depends on.

## Lowering benchmark

From a checkout with Node 26.15.1, run `npm ci --ignore-scripts` once, then
`npm run --silent bench`. Each sample calls `lower()` from `ledgervibe/compiler` on
3 checked-in examples. The benchmark reads the files before timing and
doesn't run the generated programs.

Run `npm run --silent bench -- --check` for one pass without warmups or timing
samples. Both commands verify the output digest and reject a fee deducted from
only one side of a ledger entry (LV1001 at 7). The JSON names the failing input
in `rejected`. A missing or unexpected diagnostic stops the run.

The full benchmark reports import plus the first pass (`firstMs` and `firstCpuMs`),
then 31 whole-corpus wall times after 15 warmups, with median and p95 in
milliseconds. Compare runs on the same machine and Node version with matching
input and output hashes. Every pass checks the generated output outside the
timer. If it changes intentionally, review the code and source mappings before
updating the expected digest in [the benchmark](bench/lower.mjs).
