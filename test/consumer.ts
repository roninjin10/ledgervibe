import { checkout, USD } from "../dist/examples/marketplace.ledger.js";
import { EUR } from "../dist/examples/fx-treasury.ledger.js";
checkout("ok", USD.money(20n), USD.money(1n));
// @ts-expect-error currencies cannot be mixed
checkout("mixed", USD.money(20n), EUR.money(1n));
// @ts-expect-error no floating point money
USD.money(1.25);
