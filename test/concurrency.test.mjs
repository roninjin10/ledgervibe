import { test } from "node:test";
import { races } from "../src/races.mjs";
import * as market from "../dist/examples/marketplace.ledger.js";
test("Docs: The schedule campaign finds a lost update in the naive withdrawal and checks 2,000 marketplace races.", () =>
  races(market));
