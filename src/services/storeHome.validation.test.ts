import assert from "node:assert/strict";
import test from "node:test";
import { brandSlot, parseSlot, planSlotCrop, StoreHomeError } from "./storeHome.validation";

test("store home slots: three hero spots and one per brand; anything else is refused", () => {
  assert.equal(parseSlot("hero-1").rule.ratio, 4 / 3);
  assert.equal(parseSlot("hero-2").rule.ratio, 1);
  assert.equal(parseSlot("hero-3").kind, "hero");
  const brand = parseSlot(brandSlot("MINT"));
  assert.equal(brand.kind, "brand");
  assert.equal(brand.brand, "MINT");
  assert.equal(brand.rule.ratio, 1);
  for (const bad of ["hero-4", "", "brand:", "brand: MINT", "brand:" + "x".repeat(81), "brand:a\nb", 7, null]) {
    assert.throws(() => parseSlot(bad), StoreHomeError);
  }
});

test("store home photos are cropped to their spot's shape and tiny ones are refused", () => {
  const square = parseSlot("hero-2");
  assert.deepEqual(planSlotCrop(square, 3000, 2000), { width: 1600, height: 1600, cropped: true, soft: false });
  const wide = parseSlot("hero-1");
  assert.deepEqual(planSlotCrop(wide, 1200, 900), { width: 1200, height: 900, cropped: false, soft: false });
  assert.deepEqual(planSlotCrop(wide, 800, 1000), { width: 800, height: 600, cropped: true, soft: true });
  assert.throws(() => planSlotCrop(wide, 400, 300), StoreHomeError);
  const brand = parseSlot("brand:klardie");
  assert.deepEqual(planSlotCrop(brand, 600, 900), { width: 600, height: 600, cropped: true, soft: true });
  assert.throws(() => planSlotCrop(brand, 300, 300), StoreHomeError);
});