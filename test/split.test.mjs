import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import { memoryLayer } from "ledgervibe";
import { lower } from "ledgervibe/compiler";

const chart = `currency USD { decimals 2; minor "cents" }
account Cash<C: Currency> { kind asset }
account Due<C: Currency> { kind liability }`;

function* terms() {
  for (const offset of [-1n, 0n, 1n])
    for (const divisor of [2n, 3n]) yield { offset, divisor };
}

// The same inner quotient can be written in three different orders.
// Vary the three terms independently so a changed divisor or constant
// must not be lost when the checker normalizes nested quotients.
function split(debit, bulk, tail, size) {
  return `${chart}
entry split(idempotencyKey: string, x: Money<USD>, y: Money<USD>) {
  debit Cash<USD> 20 + (x - y + (${debit.offset})) / ${debit.divisor}
  credit Due<USD> 10 + ${size} * (((x + (${bulk.offset}) - y) / ${bulk.divisor}) / ${size})
  credit Due<USD> 10 + (((${tail.offset} - (y - x)) / ${tail.divisor}) % ${size})
}`;
}

// Compute concrete postings with native bigint arithmetic. The offsets
// of 20 and 10 keep all three legs nonnegative throughout the grid.
function* postings(debit, bulk, tail, size) {
  for (let delta = -9n; delta <= 9n; delta++) {
    const units = ({ offset, divisor }) => (delta + offset) / divisor;
    const cash = 20n + units(debit);
    const whole = 10n + size * (units(bulk) / size);
    const remainder = 10n + (units(tail) % size);
    yield { delta, cash, whole, remainder };
  }
}

function* programs() {
  for (const debit of terms())
    for (const bulk of terms())
      for (const tail of terms())
        for (const size of [2n, 3n])
          yield {
            source: split(debit, bulk, tail, size),
            grid: [...postings(debit, bulk, tail, size)],
          };
}

test("nested splits agree with concrete debit and credit totals on signed differences", () => {
  let accepted = 0;
  let rejected = 0;
  for (const { source, grid } of programs()) {
    const { code, diagnostics, segments } = lower({ source });
    if (
      grid.every(({ cash, whole, remainder }) => cash === whole + remainder)
    ) {
      assert.deepEqual(diagnostics, [], source);
      assert.ok(code.length > 0, source);
      accepted++;
    } else {
      assert.deepEqual(
        diagnostics.map(({ code, line }) => [code, line]),
        [["LV1001", 7]],
        source,
      );
      assert.equal(code, "", source);
      assert.deepEqual(segments, [], source);
      rejected++;
    }
  }
  assert.deepEqual({ accepted, rejected }, { accepted: 12, rejected: 420 });
});

test("lowered splits post the modeled bigint amounts, including negative remainders", async (t) => {
  // This subset lowers to plain TypeScript. Node can load it directly
  // from a sibling directory where the package self-reference resolves.
  const dir = mkdtempSync(".ledgervibe-split-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // At this magnitude a conversion to Number would erase every difference.
  const base = 2n ** 60n;
  let posted = 0;
  for (const term of terms()) {
    for (const size of [2n, 3n]) {
      const source = split(term, term, term, size);
      const { code, diagnostics } = lower({ source });
      assert.deepEqual(diagnostics, [], source);
      const file = join(dir, `split-${term.offset}-${term.divisor}-${size}.ts`);
      writeFileSync(file, code);
      const { split: postSplit, USD } = await import(pathToFileURL(file));
      const grid = postings(term, term, term, size);
      await Effect.runPromise(
        Effect.gen(function* () {
          for (const { delta, cash, whole, remainder } of grid) {
            const receipt = yield* postSplit(
              String(delta),
              USD.money(base + delta),
              USD.money(base),
            );
            assert.deepEqual(
              receipt.legs.map((leg) => leg.amount),
              [cash, whole, remainder],
              `${file} delta=${delta}`,
            );
            posted++;
          }
        }).pipe(Effect.provide(memoryLayer)),
      );
    }
  }
  assert.equal(posted, 228);
});

test("FX checks currency membership before eliminating zero terms", () => {
  const source = (zero) => `${chart}
currency EUR { decimals 2; minor "cents" }
fx entry exchange(idempotencyKey: string, usd: Money<USD>, eur: Money<EUR>) {
  debit Cash<USD> usd
  credit Due<USD> ${zero}
  credit Due<USD> usd
  debit Cash<EUR> eur
  credit Due<EUR> eur
}`;
  for (const zero of [
    "eur - eur",
    "0 * eur",
    "eur % 1",
    "(eur / 2) - (eur / 2)",
  ]) {
    assert.deepEqual(
      lower({ source: source(zero.replaceAll("eur", "usd")) }).diagnostics,
      [],
      zero,
    );
    const result = lower({ source: source(zero) });
    assert.deepEqual(
      result.diagnostics,
      [{ code: "LV1002", line: 7, message: "eur is EUR, expected USD" }],
      zero,
    );
    assert.equal(result.code, "", zero);
    assert.deepEqual(result.segments, [], zero);
  }
});
