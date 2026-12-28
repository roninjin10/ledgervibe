# The LedgerVibe language

LedgerVibe implements the [conservation-law example](https://github.com/smithersai/vibelang/blob/vibe/docs/user/src/vibelang-features/vibe-a-lang.md) on VibeLang 0.0.16. Its front end checks a restricted arithmetic language inside posting legs. Imports, brand declarations, effect functions, guards and other host code go through the Vibe compiler.

## Module grammar

Start a declaration on its own line. Separate fields and legs with newlines or semicolons. Put each leg expression on a single line. Blocks end with a closing brace and optional semicolon. Domain declarations export their names automatically.

```text
currency Code { decimals N; minor "label" }
account Name<C: Currency> { kind Kind; allowNegative Boolean }
ledger Name
invariant trialBalanceZero
[ledger | fx] entry Name[<C: Currency>](parameters) [requires condition] {
  debit Account<Code> expression
  credit Account<Code> expression
}
```

Square brackets mark optional syntax. `ledger Name` exports a label. A LedgerStore instance defines the isolation boundary and key namespace. Chart declarations belong to one file. `ledger entry` and `entry` have identical semantics. Ordinary identifiers such as `const entry = 4` keep their meaning.

### Money and account types

A currency exports a factory. `USD.money(125n)` represents 125 minor units. `decimals 2` describes display precision. No multiplication by 100, parsing of decimal strings, floating-point math or implicit exchange occurs. `USD.positive(0n)` throws RangeError at construction. Validate external data at the boundary.

`Money<C>` carries a runtime currency code and a bigint with a unique-symbol currency brand. `PositiveMoney<C>` adds a positivity brand. This representation lets a generic entry recover C at runtime. VibeLang's nominal `export brand PayoutId = string` works directly for keys. The first generic money argument fixes C and later arguments use NoInfer. The generated transaction checks currency tags again for JavaScript callers.

| Kind | Debit | Credit |
| --- | --- | --- |
| asset, expense | increase | decrease |
| liability, equity, revenue | decrease | increase |

Each account has a separate normal balance per currency. `allowNegative` defaults to false. The guard applies to the net result of a complete entry. A credit position in an FX asset account needs `allowNegative true`. The store rejects changes to a previously posted account's kind or overdraft policy.

### Entry parameters and guards

Give each entry an explicit `idempotencyKey: string` or a branded string. Other parameters are Money or PositiveMoney. A currency argument can be a declared code, a quoted code or the entry's generic currency variable. Generic legs need a money argument to bind their runtime currency. In guards and legs the parameter names denote bigint minor units. Write guards as pure, total TypeScript boolean expressions, e.g. `requires amount >= fee && fee >= 0n`. A failed guard returns InvalidPosting. A guard never licenses an otherwise unbalanced expression.

Generated functions read each argument's currency and units once when called. Guards, posting legs and the receipt's inputs use those same values even if the caller changes the argument before running the Effect. Missing money arguments and non-bigint units produce a failed Effect with `InvalidPosting` before the guard or posting arithmetic runs. The raw `post` API validates its posting when the Effect runs. Every index in `legs` and any supplied `inputs` array must contain a valid value. A hole fails with `InvalidPosting` and leaves the key available.

### Proof rules

The checker parses each expression with TypeScript, rejects unsupported nodes, and computes a sparse vector with one coefficient per variable and a constant term. Decimal integer literals with or without an n suffix become exact bigint literals. It accepts parentheses, unary minus, addition, subtraction, multiplication by a constant and division or remainder by a positive integer constant. Dynamic products, calls, rounding functions and float literals fail closed.

For each currency it adds debit vectors and subtracts credit vectors. A zero vector proves an identity over all integer inputs. For example, `amount - (amount - fee - tax) - fee - tax` has zero coefficients for all three parameters. Currency membership is checked before cancellation, so `eur - eur` cannot be smuggled into a USD leg.

Integer division truncates toward zero. If all coefficients divide exactly, divide them. Otherwise keep the quotient as a symbolic term keyed by normalized numerator and divisor. Use the bigint identity `x % d = x - d * (x / d)`. For a two-way split use `amount / 2` and `amount - amount / 2`. Crediting two identical halves loses a unit on odd inputs. The prover is conservative and may reject identities outside these rules.

An ordinary entry uses a single currency. An FX entry uses two concrete, independently balanced currency groups. Generic FX currency parameters are rejected because the two codes must remain distinct. The [treasury example](../examples/fx-treasury.ledger) credits USD Treasury and debits USD Position, then debits EUR Treasury and credits EUR Position. Pricing and rate authorization belong to the caller.

| Diagnostic | Meaning |
| --- | --- |
| LV1001 | Nonzero debit minus credit residual on the last contributing line of that currency |
| LV1002 | Currency mismatch, unknown currency or incorrect number of currencies |
| LV1003 | No legs |
| LV1004 | Unknown account |
| LV1005 | Duplicate account or currency |
| LV1006 | Missing idempotencyKey |
| LV1007 | Statically negative amount |
| LV1008 | Invalid declaration or unsupported arithmetic |

No module is emitted on a front-end error. Dynamic negative legs fail in the transaction. Zero legs in the sense of a zero amount are allowed for optional fees.

## Compiler and CLI

```ts
import { lower } from "ledgervibe/compiler"
const { code, diagnostics, segments } = lower({ fileName: "book.ledger", source })
```

This pure entry point implements the proposed [VIP-84](https://github.com/smithersai/vibelang/blob/vibe/docs/design/vips/0084-project-file-types.md) mapping contract. Lines and columns start at one. Each segment maps an unchanged span. Synthetic code falls back to column one. The CLI supplies the adapter on 0.0.16, creates temporary sibling `.ledger.vibe` files exclusively, and cleans up on exit. Run it from the project root with paths inside the project. Use Node 26.15.1 or newer in an ESM project with LedgerVibe installed.

| Command | Result |
| --- | --- |
| `lower book.ledger` | Write a line-preserving Vibe module to stdout |
| `check book.ledger` | Static proof and real Vibe --noEmit |
| `build book.ledger` | Emit dist/book.ledger.js, .js.map, .d.ts and .d.vibe.ts, preserving subdirectories |
| `verify book.ledger` | Check supplied modules, then run the bundled marketplace race and trial-balance checks |
| `prompt` | Print SKILL.md |

Check, build and verify accept multiple files. The verifier does not infer business inputs for arbitrary exports. Add scenario tests for each application. The compiler composes JavaScript mappings back to the original .ledger text. TypeScript resolves the .d.ts sibling directly.

## Runtime contract

Provide one layer around a complete Effect program. A fresh provision of memoryLayer starts a new book. sqliteLayer(path) opens a scoped node:sqlite connection. The in-memory service serializes operations with a one-permit Effect semaphore. SQLite acquires a write lock with BEGIN IMMEDIATE before lookup, checks the complete candidate journal, inserts one record containing all legs and commits. A failure rolls back. Amounts persist as decimal strings and decode as bigint.

The key identifies an ordered posting including name, input money, chart metadata, sides, currencies and amounts. An identical retry returns the committed sequence. Different valid payloads conflict. The append-only journal is the source of truth. Writes replay it, so cost grows with history. This favors straightforward auditing for small books. SQLite operations are synchronous and can block the Node thread.

`report` and a declared `invariant trialBalanceZero` return an Effect with ordered history, normal balances and a trialBalance record. Each commit checks the signed sum per currency and all constrained accounts. Assets plus expenses equal liabilities plus equity plus revenue. Typed failures include InvalidPosting, InsufficientFunds, IdempotencyConflict and StorageFailure.

`voidEntry(key)` swaps each debit and credit under the reserved `@void/` prefix. Repeating it is idempotent.

### Payouts

`payoutSaga(posting, provider)` posts first, then runs the provider. The two-argument form attempts a reversal on every provider failure or interruption. Use it only when all such outcomes mean the provider did not complete the payout.

If the provider can accept a payout and then time out, supply a pure predicate for confirmed declines. The [subscription example](../examples/subscription-billing.ledger) uses a string error.

```ts
payoutSaga(posting, provider, {
  isDecline: (error) => error === "bank declined"
})
```

With this option, only a single typed failure matching the predicate triggers reversal. Other failures, defects, interruptions and causes with multiple reasons propagate with the original posting intact. Reconcile them with the provider using the journal key. If reconciliation confirms a decline, call `voidEntry(key)`. A retry can invoke the provider again, so the provider must deduplicate by journal key. A completed reversal prevents resending through the helper.

A successful reversal propagates the original provider failure. If reversal also fails, inspect the failed `Effect.exit` result's `cause.reasons` for both errors and resolve the outstanding posting. A process crash or simultaneous provider retry also needs durable reconciliation. Ledger atomicity ends at the store boundary.

## Behaviors checked by the test suite

<!-- smithers:examples -->
- A posting that leaves a residual fee fails the balance check. The compiler reports `LV1001`. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/docs.test.mjs#L28)
- The README checkout accepts a fee equal to the amount. A larger fee fails without changing the journal. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/docs.test.mjs#L38)
- Opposite USD and EUR residuals each produce LV1001. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/compiler.test.mjs#L90)
- After reopening SQLite, retrying a sale returns its original sequence. A failed refund adds no entry. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/runtime.test.mjs#L266)
- The CLI lists invalid inputs in argument order without generating files. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/cli.test.mjs#L143)
- Three SQLite connections compete for 100 units. One 80-unit withdrawal posts and leaves 20. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/sqlite.test.mjs#L11)
- Generated histories on memory match an independent ledger and unwind to zero. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/history.test.mjs#L117)
- Generated histories on sqlite match an independent ledger and unwind to zero. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/history.test.mjs#L117)
<!-- tests 0705960d702ab1698412b8a2eba6f1460ce8540570b6009f61f7cb4d42bfed01 -->
<!-- /smithers:examples -->
