/**
 * Rules for the abandoned-cart reminder email. Pure functions, no database, so they are
 * unit-tested without a .env. The service that sends the emails is cartReminder.service.ts.
 */

/** A cart must sit untouched this long before the reminder goes out. */
export const REMINDER_IDLE_HOURS = 24;
/** Carts older than this are left alone: a reminder weeks later reads as spam. */
export const REMINDER_MAX_AGE_DAYS = 7;

const HOUR_MS = 60 * 60 * 1000;

/** Off unless ABANDONED_CART_EMAILS=on, so a local copy of real data never emails anyone by accident. */
export function cartRemindersEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.ABANDONED_CART_EMAILS ?? "").trim().toLowerCase() === "on";
}

/** The updatedAt range of carts that are due for a reminder right now. */
export function reminderWindow(now: Date): { from: Date; to: Date } {
  return {
    from: new Date(now.getTime() - REMINDER_MAX_AGE_DAYS * 24 * HOUR_MS),
    to: new Date(now.getTime() - REMINDER_IDLE_HOURS * HOUR_MS),
  };
}

export function isReminderDue(
  cart: { updatedAt: Date; reminderSentAt: Date | null; itemCount: number },
  now: Date,
): boolean {
  if (cart.reminderSentAt || cart.itemCount <= 0) return false;
  const { from, to } = reminderWindow(now);
  return cart.updatedAt >= from && cart.updatedAt <= to;
}

export interface StoredCartLine {
  productId: string;
  variantId: string | null;
  quantity: number;
}

/** Reads the Cart.items JSON (written by the app or the web store), dropping anything malformed. */
export function parseCartLines(raw: unknown): StoredCartLine[] {
  if (!Array.isArray(raw)) return [];
  const lines: StoredCartLine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const productId = typeof (item as any).productId === "string" ? (item as any).productId.trim() : "";
    const quantity = Math.floor(Number((item as any).quantity));
    if (!productId || !Number.isFinite(quantity) || quantity < 1) continue;
    const variantId = typeof (item as any).variantId === "string" && (item as any).variantId ? (item as any).variantId : null;
    lines.push({ productId, variantId, quantity: Math.min(quantity, 999) });
  }
  return lines;
}
