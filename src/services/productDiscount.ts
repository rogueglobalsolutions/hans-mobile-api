/**
 * Discount codes on product orders. Pure math, no database, so it is unit-tested without a .env.
 * A code takes money off the merchandise only, never off shipping. FIXED values are whole US
 * dollars (as typed in the admin), PERCENTAGE values are 0–100.
 */

export interface ProductDiscountRule {
  code: string;
  type: "FIXED" | "PERCENTAGE";
  value: number;
  applicableTo: "TRAINING" | "PRODUCTS" | "BOTH";
  isActive: boolean;
  expiresAt: Date | null;
  maxUses: number | null;
  usedCount: number;
}

export const DISCOUNT_CODE_INVALID = "Discount code is invalid or no longer available";
export const DISCOUNT_CODE_NOT_FOR_PRODUCTS = "This discount code is for trainings only";
/** Every product in the order is "excluded from all promotions". */
export const DISCOUNT_CODE_EXCLUDED_ITEMS = "Discount codes cannot be used on the items in this order";

/** Upper-case, trimmed code, or null when the customer left the field empty. */
export function normalizeDiscountCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  const trimmed = code.trim().toUpperCase();
  return trimmed ? trimmed.slice(0, 64) : null;
}

/** Throws a customer-safe message when the code cannot be used for a product order right now. */
export function assertUsableForProducts(rule: ProductDiscountRule | null, now: Date = new Date()): asserts rule is ProductDiscountRule {
  if (!rule || !rule.isActive) throw new Error(DISCOUNT_CODE_INVALID);
  if (rule.expiresAt && now >= rule.expiresAt) throw new Error(DISCOUNT_CODE_INVALID);
  if (rule.maxUses !== null && rule.usedCount >= rule.maxUses) throw new Error(DISCOUNT_CODE_INVALID);
  if (rule.applicableTo === "TRAINING") throw new Error(DISCOUNT_CODE_NOT_FOR_PRODUCTS);
}

/** Cents taken off the merchandise subtotal; never more than the subtotal, never negative. */
export function productDiscountCents(rule: Pick<ProductDiscountRule, "type" | "value">, subtotalCents: number): number {
  if (!Number.isFinite(rule.value) || rule.value <= 0 || subtotalCents <= 0) return 0;
  const raw = rule.type === "FIXED"
    ? Math.round(rule.value * 100)
    : Math.round((subtotalCents * Math.min(rule.value, 100)) / 100);
  return Math.max(0, Math.min(subtotalCents, raw));
}
