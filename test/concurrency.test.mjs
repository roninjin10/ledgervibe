import { test } from "node:test";
import { races } from "../src/races.mjs";
import * as market from "../dist/examples/marketplace.ledger.js";
test("mutated fiber schedules expose lost updates and preserve ledger invariants", () =>
  races(market));
