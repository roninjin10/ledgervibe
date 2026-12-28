import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { lower } from "ledgervibe/compiler";
const read = (p) => fs.readFileSync(p, "utf8");
const fixture = (name) => read("test/fixtures/bad-" + name + ".ledger");
for (const [i, name] of [
  "unbalanced",
  "currency",
  "empty",
  "unknown",
  "duplicate",
  "key",
  "negative",
].entries()) {
  test("reject " + name, () => {
    const { code, diagnostics } = lower({ source: fixture(name) });
    assert.equal(code, "");
    assert.equal(diagnostics[0].code, "LV" + (1001 + i));
    if (i === 0) {
      assert.equal(diagnostics[0].line, 7);
      assert.match(diagnostics[0].message, /residual: fee$/);
    }
  });
}
test("TypeScript diagnostics use original positions", () => {
  const result = spawnSync(
    process.execPath,
    ["bin/ledgervibe.mjs", "check", "test/fixtures/bad-type.ledger"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /bad-type\.ledger\(5,14\).*TS2322/);
});
test("ordinary Vibe, template literals and segment offsets", () => {
  const source =
    "const currency = 42\nconst entry = `\nentry fake() {}\n`\nexport effect function answer() { return currency }\n" +
    read("examples/marketplace.ledger");
  const { code, segments, diagnostics } = lower({ source });
  assert.deepEqual(diagnostics, []);
  assert.equal(code.split("\n").length, source.split("\n").length);
  assert.ok(code.startsWith(source.slice(0, source.indexOf("export brand"))));
  for (const { source: a, lowered: b } of segments) {
    const slice = (s, p) =>
      s.split("\n")[p.line - 1].slice(p.column - 1, p.column - 1 + p.length);
    assert.equal(slice(source, a), slice(code, b));
  }
  const map = JSON.parse(read("dist/examples/marketplace.ledger.js.map"));
  assert.ok(map.sources[0].endsWith("marketplace.ledger"));
  assert.equal(map.sourcesContent[0], read("examples/marketplace.ledger"));
});
test("exact linear identities and truncation", () => {
  const check = (a, b) =>
    lower({
      source: fixture("unbalanced")
        .replace("> amount\n credit", "> " + a + "\n credit")
        .replace("amount - fee", b),
    }).diagnostics;
  assert.deepEqual(check("amount + fee * 2", "fee + (amount + fee)"), []);
  assert.deepEqual(check("amount", "2 * (amount / 2) + amount % 2"), []);
  assert.deepEqual(check("amount", "amount / 2 + (amount - amount / 2)"), []);
  assert.match(check("amount + 1", "amount")[0].message, /residual: 1$/);
  assert.equal(check("amount", "2 * (amount / 2)")[0].code, "LV1001");
  for (const bad of [
    "amount * fee",
    "Math.random()",
    "0.2",
    "amount / 0",
    "amount ** 2",
  ])
    assert.equal(check("amount", bad)[0].code, "LV1008");
});
test("symbolic division keeps the remainder of a signed difference", () => {
  const template = fixture("unbalanced");
  for (const divisor of [2, 3, 100]) {
    const quotient = `((amount - fee) / ${divisor})`;
    const remainder = `((amount - fee) % ${divisor})`;
    const check = (credit) =>
      lower({ source: template.replace("amount - fee", credit) });
    const base = `fee + ${divisor} * ${quotient}`;
    assert.deepEqual(check(`${base} + ${remainder}`).diagnostics, []);
    for (const wrong of [base, `${base} - ${remainder}`]) {
      const result = check(wrong);
      assert.equal(result.diagnostics[0].code, "LV1001");
      assert.equal(result.code, "");
    }
  }
});
test("Docs: Opposite USD and EUR residuals each produce LV1001.", () => {
  const source = read("examples/fx-treasury.ledger")
    .replace(
      "credit Treasury<USD> fromAmount",
      "credit Treasury<USD> fromAmount + 1",
    )
    .replace(
      "debit Treasury<EUR> toAmount",
      "debit Treasury<EUR> toAmount + 1",
    );
  const { code, diagnostics } = lower({ source });
  assert.equal(code, "");
  assert.deepEqual(diagnostics, [
    { line: 15, code: "LV1001", message: "convertFx [USD] debit - credit residual: -1" },
    { line: 17, code: "LV1001", message: "convertFx [EUR] debit - credit residual: 1" },
  ]);
});
test("multiline signature, guard and leg retain positions", () => {
  const source = fixture("unbalanced")
    .replace(
      "idempotencyKey: string, amount: Money<USD>, fee: Money<USD>) {",
      "\n idempotencyKey: string,\n amount: Money<USD>,\n fee: Money<USD>\n) requires amount >= fee {",
    )
    .replace("amount - fee", "amount - fee + fee");
  const { code, segments, diagnostics } = lower({ source });
  assert.deepEqual(diagnostics, []);
  assert.match(code.split("\n")[5], /idempotencyKey: string/);
  assert.match(code.split("\n")[8], /amount >= fee/);
  for (const expr of ["amount >= fee", "amount - fee + fee"]) {
    const s = segments.find(
      (s) =>
        s.source.length === expr.length &&
        source
          .split("\n")
          [s.source.line - 1].slice(s.source.column - 1)
          .startsWith(expr),
    );
    assert.ok(s, expr);
    assert.equal(s.source.line, s.lowered.line);
  }
});
test("concrete currency codes cannot masquerade as generic variables", () => {
  const source = read("examples/marketplace.ledger");
  for (const changed of [
    source.replace("Money<C>", 'Money<"C">'),
    source.replace("Cash<C> amount", 'Cash<"C"> amount'),
    source.replace("ledger entry checkout", "fx entry checkout"),
  ]) {
    assert.ok(
      lower({ source: changed }).diagnostics.some((d) => d.code === "LV1002"),
    );
  }
});
test("ordinary entries cannot combine even independently balanced currency groups", () => {
  const source = read("examples/fx-treasury.ledger").replace(
    "fx entry",
    "entry",
  );
  assert.equal(lower({ source }).diagnostics[0].code, "LV1002");
});
test("integer splits lower to bigint division", () => {
  const source = fixture("unbalanced").replace(
    "credit Due<USD> amount - fee",
    "credit Due<USD> amount / 2; credit Due<USD> amount - amount / 2",
  );
  const { code, diagnostics } = lower({ source });
  assert.deepEqual(diagnostics, []);
  assert.match(code, /amount \/ 2n/);
});

test("negative intermediates use bigint truncation for division and remainder", () => {
  const template = fixture("unbalanced");
  // Truncation gives -5 / 2 = -2 and -5 % 2 = -1. Floor division would
  // instead produce -3 and 1, so test the two operations independently.
  for (const [expr, result] of [
    ["(1 - 6) / 2", -2],
    ["(1 - 6) % 2", -1],
  ]) {
    const credit = (offset) =>
      template.replace("amount - fee", `amount + ${expr} - (${offset})`);
    const { code, diagnostics } = lower({ source: credit(result) });
    assert.deepEqual(diagnostics, []);
    assert.ok(code.includes(expr.replace(/\d+/g, "$&n")));
    const wrong = lower({ source: credit(result + 1) });
    assert.equal(wrong.diagnostics[0].code, "LV1001");
  }
});
