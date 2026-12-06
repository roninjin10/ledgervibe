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
