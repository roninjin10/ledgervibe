import { ts } from "./typescript.cjs";

// A sparse vector of coefficients. "" denotes the constant term.
function add(a, b, k = 1n) {
  const out = new Map(a);
  for (const [x, n] of b) {
    const v = (out.get(x) ?? 0n) + n * k;
    if (v) out.set(x, v);
    else out.delete(x);
  }
  return out;
}
function print(a) {
  return (
    [...a]
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([x, n], i) => {
        const magnitude = n < 0n ? -n : n;
        return (
          (n < 0n ? (i ? " - " : "-") : i ? " + " : "") +
          (x ? (magnitude === 1n ? "" : magnitude + "*") + x : magnitude)
        );
      })
      .join("") || "0"
  );
}
const constant = (a) => !a.size || (a.size === 1 && a.has(""));
const atom = (x) => new Map([[x, 1n]]);
function prove(expr, params, code) {
  const file = ts.createSourceFile(
    "leg.ts",
    "(" + expr + ")",
    ts.ScriptTarget.Latest,
    true,
  );
  const bad = () => {
    throw Error("Expected linear bigint expression, got " + expr);
  };
  if (
    file.parseDiagnostics.length ||
    file.statements.length !== 1 ||
    !ts.isParenthesizedExpression(file.statements[0].expression)
  )
    bad();
  const edits = [];
  function visit(n) {
    if (ts.isParenthesizedExpression(n)) return visit(n.expression);
    if (ts.isIdentifier(n)) {
      if (!params.has(n.text)) bad();
      if (params.get(n.text) !== code)
        throw new RangeError(
          n.text + " is " + params.get(n.text) + ", expected " + code,
        );
      return atom(n.text);
    }
    if (ts.isBigIntLiteral(n) || ts.isNumericLiteral(n)) {
      const raw = n.getText(file);
      if (!/^(0|[1-9](?:_?\d)*)n?$/.test(raw)) bad();
      if (!raw.endsWith("n")) edits.push(n.end - 1);
      const value = BigInt(raw.replace(/[_n]/g, ""));
      return value ? new Map([["", value]]) : new Map();
    }
    if (
      ts.isPrefixUnaryExpression(n) &&
      n.operator === ts.SyntaxKind.MinusToken
    )
      return add(new Map(), visit(n.operand), -1n);
    if (!ts.isBinaryExpression(n)) bad();
    const a = visit(n.left),
      b = visit(n.right),
      v = b.get("") ?? 0n;
    switch (n.operatorToken.getText(file)) {
      case "+":
        return add(a, b);
      case "-":
        return add(a, b, -1n);
      case "*":
        if (constant(b)) return add(new Map(), a, v);
        if (constant(a)) return add(new Map(), b, a.get("") ?? 0n);
        bad();
      case "/":
      case "%": {
        if (!constant(b) || v <= 0n) bad();
        // Truncation is not linear. Intern the quotient, then use x % d = x - d*(x/d).
        if (constant(a)) {
          const x = a.get("") ?? 0n;
          const result =
            n.operatorToken.kind === ts.SyntaxKind.SlashToken ? x / v : x % v;
          return result ? new Map([["", result]]) : new Map();
        }
        const q = [...a.values()].every((x) => x % v === 0n)
          ? new Map([...a].map(([k, x]) => [k, x / v]))
          : atom("((" + print(a) + ") / " + v + ")");
        return n.operatorToken.kind === ts.SyntaxKind.SlashToken
          ? q
          : add(a, q, -v);
      }
      default:
        bad();
    }
  }
  const vector = visit(file.statements[0].expression);
  let js = expr;
  for (const i of edits.reverse()) js = js.slice(0, i) + "n" + js.slice(i);
  return { vector, js };
}
// Keep the caller's argument separate from the snapshot used by the entry.
const moneyRef = (id) => "__money_" + id;
const unquote = (x) => x.replace(/^["']|["']$/g, "");
const blank = (s) => s.replace(/[^\r\n]/g, " ");
export function lower({ source, fileName }) {
  const copies = [],
    diagnostics = [],
    segments = [],
    accounts = new Set(),
    currencies = new Set(),
    forms = [];
  const lines = source.split("\n"),
    out = lines.slice();
  const error = (line, code, message) =>
    diagnostics.push({ line: line + 1, code: "LV" + code, message });
  // Mask comments in both views. Keep template delimiters in the structural
  // view so the original guard (including interpolation) has the same offsets.
  const scan = (maskTemplates) =>
    source
      .replace(
        /\/\*[\s\S]*?\*\/|\/\/[^\n]*|\x60(?:\\[\s\S]|[^\x60\\])*\x60|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
        (s) => {
          if (s.startsWith("/")) return blank(s);
          if (maskTemplates && s.startsWith("`"))
            return "`" + blank(s.slice(1, -1)) + "`";
          return s;
        },
      )
      .split("\n");
  const clean = scan(true),
    text = scan(false);
  const start =
    /^\s*(?:export\s+)?(currency|account|(?:(?:ledger|fx)\s+)?entry|invariant|ledger)\s+([A-Za-z_$][\w$]*)\b/;
  for (let i = 0; i < lines.length; i++) {
    const m = start.exec(clean[i]);
    if (!m) continue;
    const [, kind, name] = m;
    const first = i;
    if (/^(?:as|satisfies|instanceof|in|of|is)$/.test(name)) continue;
    if (kind === "invariant" || kind === "ledger") {
      if (!/^\s*;?\s*$/.test(clean[i].slice(m[0].length)))
        error(i, 1008, "Unexpected " + kind + " body");
      out[i] =
        kind === "ledger"
          ? "export const " + name + " = " + JSON.stringify(name) + ";"
          : "export const " + name + " = __lv.report;";
    } else {
      let header = clean[i];
      while (!header.includes("{") && i + 1 < lines.length)
        header += "\n" + clean[++i];
      const open = i,
        body = [];
      let part = header.slice(header.indexOf("{") + 1);
      for (;;) {
        const end = part.indexOf("}");
        for (const item of (end < 0 ? part : part.slice(0, end)).split(";"))
          if (item.trim()) body.push([i, item.trim()]);
        if (end >= 0) {
          if (!/^\s*;?\s*$/.test(part.slice(end + 1)))
            error(i, 1008, "Unexpected text after declaration");
          break;
        }
        if (++i >= lines.length) {
          error(first, 1008, "Missing }");
          break;
        }
        part = clean[i];
      }
      out.fill("", first, i + 1);
      const tail = header.slice(m[0].length, header.indexOf("{")).trim();
      if (kind === "currency" || kind === "account") {
        const isAccount = kind === "account",
          names = isAccount ? accounts : currencies;
        if (names.has(name))
          error(first, 1005, "Duplicate " + kind + " " + name);
        names.add(name);
        const fields = body.map((x) => x[1]).join(" ");
        const match = isAccount
          ? /^kind\s+(asset|expense|liability|revenue|equity)(?:\s+allowNegative\s+(true|false))?$/.exec(
              fields,
            )
          : /^decimals\s+(\d+)\s+minor\s+("[^"]*"|'[^']*')$/.exec(fields);
        if (
          !match ||
          (tail && (!isAccount || !/^<\w+\s*:\s*Currency>$/.test(tail))) ||
          (!isAccount && Number(match[1]) > 255)
        ) {
          error(first, 1008, "Invalid " + kind + " declaration");
          continue;
        }
        out[first] =
          "export const " +
          name +
          " = " +
          (isAccount
            ? 'Object.freeze({name:"' +
              name +
              '",kind:"' +
              match[1] +
              '",allowNegative:' +
              (match[2] ?? "false") +
              "} as const)"
            : '__lv.currency("' +
              name +
              '",' +
              Number(match[1]) +
              "," +
              match[2] +
              ")") +
          ";";
      } else {
        const entryTail = text
          .slice(first, open + 1)
          .join("\n")
          .slice(m[0].length, header.indexOf("{"))
          .trim();
        forms.push({ first, open, last: i, name, kind, tail: entryTail, body });
      }
    }
  }
  for (const { first, open, last, name, kind, tail, body } of forms) {
    const m =
      /^(?:<(\w+)\s*:\s*Currency>)?\s*\(([^)]*)\)\s*(?:requires\s+([\s\S]+))?$/.exec(
        tail,
      );
    if (!m) {
      error(first, 1008, "Malformed entry header");
      continue;
    }
    const [, generic, args, guard] = m;
    const params = new Map(),
      sign = [],
      checks = ['typeof idempotencyKey === "string"'],
      locals = [],
      inputs = [],
      seen = new Set();
    let key = false;
    const valid = (c, token) =>
      c === generic ? token === c : currencies.has(c);
    if (generic && currencies.has(generic))
      error(first, 1002, "Currency parameter shadows " + generic);
    if (generic && kind.startsWith("fx"))
      error(first, 1002, "FX requires distinct concrete currency codes");
    for (const arg of args
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)) {
      const p = /^([a-zA-Z_$][\w$]*)\s*:\s*(.+)$/.exec(arg);
      if (!p || seen.has(p[1]) || p[1].startsWith("__")) {
        error(first, 1008, "Invalid parameter " + arg);
        continue;
      }
      const [, id, type] = p;
      seen.add(id);
      if (id === "idempotencyKey") {
        if (["any", "never", "unknown"].includes(type))
          error(first, 1006, "Expected string or branded string key");
        key = true;
        sign.push(arg);
        continue;
      }
      const money = /^(PositiveMoney|Money)<("\w+"|'\w+'|\w+)>$/.exec(type);
      if (!money) {
        error(first, 1008, "Expected Money parameter " + arg);
        continue;
      }
      const c = unquote(money[2]),
        argument = "__arg_" + id,
        ref = moneyRef(id);
      if (!valid(c, money[2])) error(first, 1002, "Unknown currency " + c);
      const prior = [...params].find(([, x]) => x === c);
      params.set(id, c);
      inputs.push(ref);
      sign.push(
        argument +
          ": __lv." +
          money[1] +
          "<" +
          (c === generic
            ? prior
              ? "NoInfer<" + c + ">"
              : c
            : JSON.stringify(c)) +
          ">",
      );
      locals.push(
        `const ${ref} = {currency:${argument}?.currency, units:${argument}?.units}; const ${id} = ${ref}.units;`,
      );
      checks.push("typeof " + id + ' === "bigint"');
      if (money[1] === "PositiveMoney") checks.push(id + ">0n");
      if (c !== generic || prior)
        checks.push(
          ref +
            ".currency === " +
            (c === generic
              ? moneyRef(prior[0]) + ".currency"
              : JSON.stringify(c)),
        );
      else
        checks.push(
          `typeof ${ref}.currency === "string" && ${ref}.currency.length > 0`,
        );
    }
    if (!key) error(first, 1006, "Missing idempotencyKey parameter");
    if (!body.length) error(first, 1003, "Entry needs at least one leg");

    const fx = kind.startsWith("fx"),
      totals = new Map(),
      lastLeg = new Map();
    out[first] =
      "export function " +
      name +
      (generic ? "<" + generic + " extends string>" : "") +
      "(";
    let at = first;
    for (const [idx, id] of [...seen].entries()) {
      while (
        at < open &&
        !clean[at].includes(id + ":") &&
        !clean[at].includes(id + " ")
      )
        at++;
      out[at] += (idx ? ", " : "") + sign[idx];
    }
    const endHeader = clean.findIndex(
      (x, i) => i >= first && i <= open && x.includes(")"),
    );
    const head = Math.max(at, endHeader);
    out[head] +=
      "){ " +
      locals.join(" ") +
      " const __ok = " +
      (checks.join(" && ") || "true");
    if (guard) {
      const guardLines = guard.split("\n");
      const start = Math.max(
        head,
        open - guardLines.length + 1 - (clean[open].trim() === "{" ? 1 : 0),
      );
      out[head] += " && (";
      guardLines.forEach((s, j) => {
        out[Math.min(open, start + j)] += s;
      });
      out[open] += ")";
    }
    out[open] +=
      "; return __lv.settle({name:" +
      JSON.stringify(name) +
      ",key:idempotencyKey,inputs:[" +
      inputs.join(",") +
      "],legs:__ok ? [";
    for (const [line, leg] of body) {
      const match =
        /^(debit|credit)\s+([\w$]+)<("\w+"|'\w+'|\w+)>\s+(.+)$/.exec(leg);
      if (!match) {
        error(line, 1008, "Malformed leg " + leg);
        continue;
      }
      const [, side, account, token, expr] = match,
        c = unquote(token);
      if (!accounts.has(account))
        error(line, 1004, "Unknown account " + account);
      const binding = [...params].find(([, x]) => x === c);
      if (!valid(c, token) || (c === generic && !binding)) {
        error(line, 1002, "Unbound currency " + c);
        continue;
      }
      try {
        const { vector, js } = prove(expr, params, c);
        copies.push({ line, expr, js, leg });
        if (constant(vector) && vector.get("") < 0n)
          error(line, 1007, "Negative posting " + expr);
        totals.set(
          c,
          add(totals.get(c) ?? new Map(), vector, side === "debit" ? 1n : -1n),
        );
        lastLeg.set(c, line);
        out[line] +=
          "{account:" +
          account +
          ",currency:" +
          (c === generic
            ? moneyRef(binding[0]) + ".currency"
            : JSON.stringify(c)) +
          ',side:"' +
          side +
          '",amount:(' +
          js +
          ")},";
      } catch (e) {
        error(line, e instanceof RangeError ? 1002 : 1008, e.message);
      }
    }
    if (
      (!fx && new Set([...params.values(), ...totals.keys()]).size > 1) ||
      (fx &&
        (totals.size !== 2 || [...params.values()].some((c) => !totals.has(c))))
    )
      error(
        first,
        1002,
        fx
          ? "FX requires two currencies"
          : "Multiple currencies require fx entry",
      );
    for (const [c, v] of totals)
      if (v.size)
        error(
          lastLeg.get(c),
          1001,
          name + " [" + c + "] debit - credit residual: " + print(v),
        );
    out[last] += "] : []},__ok); }";
  }
  const first = out.findIndex((x, i) => x !== lines[i]);
  if (first >= 0)
    out[first] = 'import * as __lv from "ledgervibe"; ' + out[first];
  for (let i = 0; i < lines.length; i++) {
    const segment = (a, b, length) =>
      segments.push({
        source: { line: i + 1, column: a + 1, length },
        lowered: { line: i + 1, column: b + 1, length },
      });
    if (out[i] === lines[i]) {
      if (lines[i]) segment(0, 0, lines[i].length);
      continue;
    }
    let cursor = 0,
      src = 0;
    // Only record copied text. Generated punctuation and helpers have no source column.
    const copy = (s, a, b) => {
      if (
        a >= 0 &&
        b >= 0 &&
        s.length &&
        lines[i].slice(a, a + s.length) === out[i].slice(b, b + s.length)
      )
        segment(a, b, s.length);
    };
    const decl = start.exec(clean[i]);
    if (decl) {
      const name = decl[2];
      copy(
        name,
        decl[0].length - name.length,
        out[i].indexOf(" " + name, out[i].indexOf("export ")) + 1,
      );
    }
    const guard = clean[i].match(/\brequires\s+(.+?)\s*\{/);
    if (guard) {
      const from = guard.index + guard[0].indexOf(guard[1]);
      const expr = text[i].slice(from, from + guard[1].length);
      const marker = out[i].indexOf(" && (" + expr);
      if (marker >= 0) copy(expr, from, marker + 5);
    }
    for (const token of clean[i].matchAll(
      /([\w$]+)\s*:\s*([\w$]+)(?=\s*[,)]|<)/g,
    )) {
      const [all, id, type] = token;
      const j = out[i].indexOf(id + ":", cursor);
      if (j < 0) continue;
      copy(id, token.index, j);
      const k = out[i].indexOf(type, j + id.length);
      copy(type, token.index + all.lastIndexOf(type), k);
      cursor = k + type.length;
    }
    for (const { line, expr, js, leg } of copies) {
      if (line !== i) continue;
      const a = clean[i].indexOf(leg, src) + leg.length - expr.length;
      const j = out[i].indexOf("amount:(" + js + ")", cursor);
      if (j < 0) continue;
      const b = j + 8;
      let l = 0,
        r = 0;
      while (l < expr.length) {
        const begin = l;
        while (l < expr.length && expr[l] === js[r]) {
          l++;
          r++;
        }
        copy(expr.slice(begin, l), a + begin, b + r - (l - begin));
        if (r >= js.length) break;
        r++;
      }
      cursor = b + js.length;
      src = a + expr.length;
    }
  }
  segments.sort(
    (a, b) =>
      a.lowered.line - b.lowered.line || a.lowered.column - b.lowered.column,
  );
  return {
    code: diagnostics.length ? "" : out.join("\n"),
    diagnostics,
    segments: diagnostics.length ? [] : segments,
  };
}
