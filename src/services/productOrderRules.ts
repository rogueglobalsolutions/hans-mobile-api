/**
 * Per-product order rules taken from the product text, e.g. "Limit 2 kits per order. This product
 * is excluded from all promotions." Pure functions, no database, so they are unit-tested without a .env.
 */

export interface RuledLine {
  productId: string;
  productName: string;
  /** null = no limit. */
  maxPerOrder: number | null;
  excludeFromDiscounts: boolean;
  quantity: number;
  lineTotalCents: number;
}

/** "You can order up to 2 of MINT Signature Threads Kit per order." */
export function perOrderLimitMessage(productName: string, max: number): string {
  return `You can order up to ${max} of ${productName} per order.`;
}

/**
 * Throws a customer-safe message when an order holds more of a product than its limit. Units of
 * every option of the product count together, as do several lines of the same product.
 */
export function assertPerOrderLimits(lines: RuledLine[]): void {
  const totals = new Map<string, { name: string; max: number; quantity: number }>();
  for (const line of lines) {
    if (line.maxPerOrder == null) continue;
    const entry = totals.get(line.productId) ?? { name: line.productName, max: line.maxPerOrder, quantity: 0 };
    entry.quantity += line.quantity;
    totals.set(line.productId, entry);
  }
  for (const { name, max, quantity } of totals.values()) {
    if (quantity > max) throw new Error(perOrderLimitMessage(name, max));
  }
}

/** The part of the merchandise a discount code may come off: products not excluded from promotions. */
export function discountableSubtotalCents(lines: Pick<RuledLine, "excludeFromDiscounts" | "lineTotalCents">[]): number {
  return lines.reduce((sum, line) => sum + (line.excludeFromDiscounts ? 0 : line.lineTotalCents), 0);
}

/**
 * A per-order limit as typed in the admin or written in all_products.json: a whole number of at
 * least 1, or null for "no limit" (empty, 0, or anything unreadable).
 */
export function parseMaxPerOrder(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(Math.floor(n), 9999);
}
