import assert from "node:assert/strict";
import test from "node:test";
import {
  assertPerOrderLimits,
  discountableSubtotalCents,
  parseMaxPerOrder,
  perOrderLimitMessage,
  type RuledLine,
} from "./productOrderRules";

const kit = (over: Partial<RuledLine> = {}): RuledLine => ({
  productId: "mint_mint-signature-threads-kit",
  productName: "MINT Signature Threads Kit",
  maxPerOrder: 2,
  excludeFromDiscounts: true,
  quantity: 1,
  lineTotalCents: 159900,
  ...over,
});
const cannula = (over: Partial<RuledLine> = {}): RuledLine => ({
  productId: "mint_mint-microcannula-25g",
  productName: "MINT Microcannula 25G",
  maxPerOrder: null,
  excludeFromDiscounts: false,
  quantity: 50,
  lineTotalCents: 20000,
  ...over,
});

test("up to the limit is allowed", () => {
  assert.doesNotThrow(() => assertPerOrderLimits([kit({ quantity: 2 }), cannula()]));
});

test("more than the limit is refused with the product named", () => {
  assert.throws(() => assertPerOrderLimits([kit({ quantity: 3 })]), {
    message: perOrderLimitMessage("MINT Signature Threads Kit", 2),
  });
});

test("several lines (options) of one product count together", () => {
  assert.throws(() => assertPerOrderLimits([kit({ quantity: 2 }), kit({ quantity: 1 })]), /up to 2/);
});

test("products without a limit are never refused", () => {
  assert.doesNotThrow(() => assertPerOrderLimits([cannula({ quantity: 999 })]));
});

test("a discount only counts products not excluded from promotions", () => {
  assert.equal(discountableSubtotalCents([kit(), cannula()]), 20000);
  assert.equal(discountableSubtotalCents([kit()]), 0);
  assert.equal(discountableSubtotalCents([cannula(), cannula({ lineTotalCents: 500 })]), 20500);
});

test("parseMaxPerOrder reads admin and JSON values", () => {
  assert.equal(parseMaxPerOrder(2), 2);
  assert.equal(parseMaxPerOrder("3"), 3);
  assert.equal(parseMaxPerOrder(" 4 "), 4);
  assert.equal(parseMaxPerOrder(2.7), 2);
  assert.equal(parseMaxPerOrder(""), null);
  assert.equal(parseMaxPerOrder(null), null);
  assert.equal(parseMaxPerOrder(undefined), null);
  assert.equal(parseMaxPerOrder(0), null);
  assert.equal(parseMaxPerOrder(-1), null);
  assert.equal(parseMaxPerOrder("two"), null);
});
