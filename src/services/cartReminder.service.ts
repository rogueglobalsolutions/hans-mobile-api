import prisma from "../config/prisma";
import { AccountStatus, ProductStatus, Role } from "../generated/prisma/enums";
import { signCartRemindersOffToken } from "../utils/jwt";
import { formatProduct } from "./commerce.service";
import { sendCartReminderEmail } from "./email.service";
import { cartRemindersEnabled, parseCartLines, reminderWindow } from "./cartReminder";

const BATCH_SIZE = 50;

function trimmedBase(value: string | undefined): string {
  return (value || "").trim().replace(/\/+$/, "");
}

/** Absolute photo URL for the email; product photos are served from the API host. */
function absoluteImage(path: string | null, apiBase: string): string | null {
  if (!path) return null;
  if (/^https?:\/\//.test(path)) return path;
  return apiBase ? `${apiBase}/${path.replace(/^\/+/, "")}` : null;
}

/**
 * Hourly: emails medical professionals whose cart has sat for a day (up to a week) without an
 * order. One email per idle cart; changing the cart makes it eligible again. Off unless
 * ABANDONED_CART_EMAILS=on. Needs STORE_URL (cart link) and PUBLIC_API_URL (opt-out link).
 */
export async function sendAbandonedCartReminders(now: Date = new Date()): Promise<{ sent: number; skipped: number }> {
  if (!cartRemindersEnabled()) return { sent: 0, skipped: 0 };
  const storeUrl = trimmedBase(process.env.STORE_URL);
  const apiBase = trimmedBase(process.env.PUBLIC_API_URL);
  if (!storeUrl || !apiBase) {
    console.warn("Cart reminders are on but STORE_URL or PUBLIC_API_URL is missing; nothing sent.");
    return { sent: 0, skipped: 0 };
  }

  const { from, to } = reminderWindow(now);
  const carts = await prisma.cart.findMany({
    where: {
      reminderSentAt: null,
      itemCount: { gt: 0 },
      updatedAt: { gte: from, lte: to },
      user: { role: Role.MED, accountStatus: AccountStatus.ACTIVE, cartRemindersOff: false, deletedAt: null },
    },
    orderBy: { updatedAt: "asc" },
    take: BATCH_SIZE,
    include: { user: { select: { id: true, fullName: true, email: true } } },
  });

  let sent = 0;
  let skipped = 0;
  for (const cart of carts) {
    // Claim the cart first so two servers or overlapping runs never email twice. updatedAt is
    // written back unchanged: the admin's "idle since" must not move, and a cart edited since
    // the query (different updatedAt) is not claimed.
    const claim = await prisma.cart.updateMany({
      where: { id: cart.id, reminderSentAt: null, updatedAt: cart.updatedAt },
      data: { reminderSentAt: now, updatedAt: cart.updatedAt },
    });
    if (claim.count === 0) continue;

    // Bought since the cart was last touched (e.g. in the app, or by a draft order): no reminder.
    const paidSince = await prisma.order.count({
      where: { userId: cart.userId, paidAt: { gte: cart.updatedAt } },
    });
    const lines = parseCartLines(cart.items);
    const products = lines.length
      ? await prisma.product.findMany({
          where: { id: { in: lines.map((line) => line.productId) }, status: ProductStatus.ACTIVE },
          include: { variants: true, images: true },
        })
      : [];
    const byId = new Map(products.map((product) => [product.id, product]));
    const items = lines.flatMap((line) => {
      const product = byId.get(line.productId);
      if (!product) return [];
      const variant = line.variantId ? product.variants.find((v) => v.id === line.variantId) : null;
      const label = variant?.label && variant.label !== "Default" ? variant.label : null;
      return [{
        name: product.name,
        variant: label,
        quantity: line.quantity,
        imageUrl: absoluteImage(formatProduct(product).imageUrl, apiBase),
      }];
    });

    if (paidSince > 0 || items.length === 0) {
      skipped += 1; // stays claimed: nothing to remind about for this cart
      continue;
    }

    const ok = await sendCartReminderEmail({
      customerName: cart.user.fullName,
      customerEmail: cart.user.email,
      items,
      cartUrl: `${storeUrl}/cart/restore`,
      unsubscribeUrl: `${apiBase}/api/cart/reminders/off?token=${encodeURIComponent(signCartRemindersOffToken(cart.userId))}`,
    });
    if (ok) {
      sent += 1;
    } else {
      // Let the next run try again; updatedAt stays as it was.
      await prisma.cart.updateMany({
        where: { id: cart.id, reminderSentAt: now },
        data: { reminderSentAt: null, updatedAt: cart.updatedAt },
      });
    }
  }
  if (sent || skipped) console.log(`Cart reminders: ${sent} sent, ${skipped} skipped`);
  return { sent, skipped };
}

/** From the email's "Stop cart reminders" link. */
export async function turnOffCartReminders(userId: string): Promise<boolean> {
  const result = await prisma.user.updateMany({ where: { id: userId }, data: { cartRemindersOff: true } });
  return result.count > 0;
}
