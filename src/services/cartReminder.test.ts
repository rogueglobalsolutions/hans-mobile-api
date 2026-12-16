import assert from "node:assert/strict";
import test from "node:test";
import { cartRemindersEnabled, isReminderDue, parseCartLines, reminderWindow } from "./cartReminder";

const now = new Date("2026-12-15T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 60 * 60 * 1000);

test("reminders are off unless ABANDONED_CART_EMAILS=on", () => {
  assert.equal(cartRemindersEnabled({}), false);
  assert.equal(cartRemindersEnabled({ ABANDONED_CART_EMAILS: "off" }), false);
  assert.equal(cartRemindersEnabled({ ABANDONED_CART_EMAILS: "true" }), false);
  assert.equal(cartRemindersEnabled({ ABANDONED_CART_EMAILS: " ON " }), true);
});

test("a cart is due after a day idle and before a week", () => {
  const cart = (h: number, extra: Partial<{ reminderSentAt: Date | null; itemCount: number }> = {}) => ({
    updatedAt: hoursAgo(h),
    reminderSentAt: null,
    itemCount: 2,
    ...extra,
  });
  assert.equal(isReminderDue(cart(23), now), false);
  assert.equal(isReminderDue(cart(24), now), true);
  assert.equal(isReminderDue(cart(24 * 7), now), true);
  assert.equal(isReminderDue(cart(24 * 7 + 1), now), false);
  assert.equal(isReminderDue(cart(30, { reminderSentAt: hoursAgo(1) }), now), false);
  assert.equal(isReminderDue(cart(30, { itemCount: 0 }), now), false);
});

test("the query window matches isReminderDue", () => {
  const { from, to } = reminderWindow(now);
  assert.deepEqual(to, hoursAgo(24));
  assert.deepEqual(from, hoursAgo(24 * 7));
});

test("cart lines from the app or the web store are read safely", () => {
  assert.deepEqual(parseCartLines(null), []);
  assert.deepEqual(parseCartLines("x"), []);
  assert.deepEqual(
    parseCartLines([
      { productId: " p1 ", variantId: "v1", quantity: 2, productName: "A", unitPrice: 10 },
      { productId: "p2", quantity: "3" },
      { productId: "", quantity: 1 },
      { productId: "p3", quantity: 0 },
      { productId: "p4", quantity: 5000 },
      null,
    ]),
    [
      { productId: "p1", variantId: "v1", quantity: 2 },
      { productId: "p2", variantId: null, quantity: 3 },
      { productId: "p4", variantId: null, quantity: 999 },
    ],
  );
});
