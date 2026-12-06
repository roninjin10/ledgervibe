#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --ignore-scripts --pack-destination "$tmp" --silent
cp examples/marketplace.ledger "$tmp"
cd "$tmp"
echo '{"type":"module","private":true}' > package.json
npm i --no-audit --no-fund ./ledgervibe-*.tgz
bin=node_modules/.bin/ledgervibe
"$bin" prompt | grep -q '^name: ledgervibe'
"$bin" lower marketplace.ledger > lowered.vibe
"$bin" check marketplace.ledger
"$bin" build marketplace.ledger
"$bin" verify marketplace.ledger
test -s dist/marketplace.ledger.d.vibe.ts
node --input-type=module <<'EOF'
import {checkout,USD} from "./dist/marketplace.ledger.js"
import {Effect} from "effect"
import {memoryLayer} from "ledgervibe"
import assert from "node:assert/strict"
const receipt=await Effect.runPromise(checkout("smoke",USD.money(100n),USD.money(4n)).pipe(Effect.provide(memoryLayer)))
assert.equal(receipt.legs[1].amount,96n)
EOF
cat > split.ledger <<'LEDGER'
currency JPY { decimals 0; minor "yen" }
account Vault<C: Currency> { kind asset }
account Left<C: Currency> { kind liability }
account Right<C: Currency> { kind liability }
entry split(idempotencyKey: string, total: Money<JPY>) {
  debit Vault<JPY> total
  credit Left<JPY> total / 2
  credit Right<JPY> total - total / 2
}
LEDGER
"$bin" build split.ledger
node --input-type=module <<'EOF'
import {split,JPY} from "./dist/split.ledger.js"
import {Effect} from "effect"
import {memoryLayer} from "ledgervibe"
import assert from "node:assert/strict"
const result=await Effect.runPromise(split("odd",JPY.money(101n)).pipe(Effect.provide(memoryLayer)))
assert.deepEqual(result.legs.map(l=>l.amount),[101n,50n,51n])
EOF
sed 's/total - total/total/' split.ledger > lost.ledger
if "$bin" build lost.ledger 2>error.log; then exit 1; fi
grep LV1001 error.log
test ! -e dist/lost.ledger.js
