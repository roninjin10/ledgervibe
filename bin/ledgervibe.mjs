#!/usr/bin/env node
import fs from "node:fs";
import { once } from "node:events";
import { resolve, relative, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { TraceMap, eachMapping } from "@jridgewell/trace-mapping";
import {
  GenMapping,
  addMapping,
  setSourceContent,
  toEncodedMap,
} from "@jridgewell/gen-mapping";
import { lower } from "../src/compiler.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => fs.readFileSync(p, "utf8");
const usage =
  "ledgervibe lower file.ledger | check|build|verify files... | prompt";
const [command, ...paths] = process.argv.slice(2);
function column(mod, line, col) {
  const seg = mod.segments.find(
    ({ lowered: x }) =>
      x.line === line && col >= x.column && col < x.column + x.length,
  );
  return seg ? seg.source.column + col - seg.lowered.column : 1;
}
function compose(mod) {
  const base = join("dist", mod.fileName);
  fs.copyFileSync(base + ".d.ts", base + ".d.vibe.ts");
  const path = base + ".js.map",
    map = JSON.parse(read(path)),
    gen = new GenMapping({ file: map.file });
  const source = relative(dirname(path), mod.fileName);
  setSourceContent(gen, source, mod.source);
  eachMapping(
    new TraceMap(map),
    ({ generatedLine, generatedColumn, originalLine, originalColumn }) => {
      if (originalLine)
        addMapping(gen, {
          source,
          generated: { line: generatedLine, column: generatedColumn },
          original: {
            line: originalLine,
            column: column(mod, originalLine, originalColumn + 1) - 1,
          },
        });
    },
  );
  fs.writeFileSync(path, JSON.stringify(toEncodedMap(gen)));
}
async function compile(files, emit) {
  const mods = files.map((file) => {
    const fileName = relative(".", resolve(file));
    if (!fileName.endsWith(".ledger") || fileName.startsWith("../"))
      throw Error("Expected project .ledger path: " + file);
    const source = read(fileName);
    return { fileName, source, ...lower({ fileName, source }) };
  });
  const errors = mods.flatMap((m) =>
    m.diagnostics.map(
      (d) =>
        m.fileName +
        "(" +
        d.line +
        "," +
        (d.column ?? 1) +
        "): " +
        d.code +
        " " +
        d.message,
    ),
  );
  if (errors.length) throw Error(errors.join("\n"));
  if (command === "lower") return process.stdout.write(mods[0].code);
  const dir = fs.mkdtempSync(".ledgervibe-"),
    config = join(dir, "tsconfig.json"),
    created = [];
  let interrupted;
  try {
    for (const mod of mods) {
      const p = mod.fileName + ".vibe";
      fs.writeFileSync(p, mod.code, { flag: "wx" });
      created.push(p);
    }
    fs.writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          strict: true,
          skipLibCheck: true,
          rootDir: resolve("."),
          outDir: resolve("dist"),
          declaration: true,
          sourceMap: true,
          noEmitOnError: true,
        },
        files: created.map((p) => resolve(p)),
        vibe: { experimental: ["builtins"], sidecarDir: "types" },
      }),
    );
    const vibe = join(
      dirname(fileURLToPath(import.meta.resolve("vibelang/package.json"))),
      "bin/vibelang",
    );
    // A synchronous wait prevents Ctrl-C cleanup while the compiler is running.
    const child = spawn(
      vibe,
      ["-p", config, "--pretty", "false", ...(emit ? [] : ["--noEmit"])],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (chunk) => {
        output += chunk;
      });
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    const interrupt = (signal) => {
      interrupted ??= signal;
      child.kill(signal);
    };
    for (const signal of signals) process.on(signal, interrupt);
    let status;
    try {
      [status] = await once(child, "close");
    } finally {
      for (const signal of signals) process.off(signal, interrupt);
    }
    if (interrupted) return;
    if (status !== 0) {
      const modules = new Map(mods.map((m) => [resolve(m.fileName), m]));
      throw Error(
        output
          .replace(/([^\n]+?\.ledger)\.vibe\((\d+),(\d+)\)/g, (_, p, l, c) => {
            const mod = modules.get(resolve(p));
            return p + "(" + l + "," + (mod ? column(mod, +l, +c) : c) + ")";
          })
          .trim(),
      );
    }
    if (emit) mods.forEach(compose);
  } finally {
    for (const file of created) fs.unlinkSync(file);
    fs.rmSync(dir, { recursive: true, force: true });
    if (interrupted) process.kill(process.pid, interrupted);
  }
}
try {
  if (command === "prompt") process.stdout.write(read(join(root, "SKILL.md")));
  else if (!command || ["help", "--help"].includes(command)) console.log(usage);
  else {
    if (
      !["lower", "check", "build", "verify"].includes(command) ||
      !paths.length ||
      (command === "lower" && paths.length !== 1)
    )
      throw Error(usage);
    await compile(paths, command === "build");
    if (command === "verify") {
      const { races } = await import("../src/races.mjs");
      await races(
        await import(
          pathToFileURL(join(root, "dist/examples/marketplace.ledger.js"))
        ),
      );
    }
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
