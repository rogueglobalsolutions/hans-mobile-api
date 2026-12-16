import assert from "node:assert/strict";
import test from "node:test";
import {
  assertUsableForProducts,
  normalizeDiscountCode,
  productDiscountCents,
  type ProductDiscountRule,
} from "./productDiscount";

const rule = (over: Partial<ProductDiscountRule> = {}): ProductDiscountRule => ({
  code: "SAVE10",
  type: "PERCENTAGE",
  value: 10,
  applicableTo: "PRODUCTS",
  isActive: true,
  expiresAt: null,
  maxUses: null,
  usedCount: 0,
  ...over,
});

test("normalizes the typed code", () => {
  assert.equal(normalizeDiscountCode("  save10 "), "SAVE10");
  assert.equal(normalizeDiscountCode(""), null);
  assert.equal(normalizeDiscountCode("   "), null);
  assert.equal(normalizeDiscountCode(undefined), null);
  assert.equal(normalizeDiscountCode(42), null);
});

test("percentage takes a share of the merchandise, rounded to the cent", () => {
  assert.equal(productDiscountCents({ type: "PERCENTAGE", value: 10 }, 48_100), 4_810);
  assert.equal(productDiscountCents({ type: "PERCENTAGE", value: 15 }, 999), 150);
  assert.equal(productDiscountCents({ type: "PERCENTAGE", value: 150 }, 10_000), 10_000);
});

test("fixed amounts are dollars and never exceed the merchandise", () => {
  assert.equal(productDiscountCents({ type: "FIXED", value: 25 }, 48_100), 2_500);
  assert.equal(productDiscountCents({ type: "FIXED", value: 25 }, 1_000), 1_000);
  assert.equal(productDiscountCents({ type: "FIXED", value: 0 }, 1_000), 0);
  assert.equal(productDiscountCents({ type: "FIXED", value: -5 }, 1_000), 0);
});

test("accepts product and both-kind codes that are live", () => {
  assert.doesNotThrow(() => assertUsableForProducts(rule()));
  assert.doesNotThrow(() => assertUsableForProducts(rule({ applicableTo: "BOTH", maxUses: 5, usedCount: 4 })));
});

test("refuses missing, off, expired, used-up and training-only codes", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  assert.throws(() => assertUsableForProducts(null, now), /invalid or no longer available/);
  assert.throws(() => assertUsableForProducts(rule({ isActive: false }), now), /invalid or no longer available/);
  assert.throws(() => assertUsableForProducts(rule({ expiresAt: new Date("2026-12-15T11:59:59Z") }), now), /invalid or no longer available/);
  assert.throws(() => assertUsableForProducts(rule({ maxUses: 3, usedCount: 3 }), now), /invalid or no longer available/);
  assert.throws(() => assertUsableForProducts(rule({ applicableTo: "TRAINING" }), now), /trainings only/);
});
