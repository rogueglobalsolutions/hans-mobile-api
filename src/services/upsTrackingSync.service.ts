import prisma from "../config/prisma";
import { isUpsConfigured } from "../config/ups";
import { CommerceOrderStatus, CommercePaymentStatus } from "../generated/prisma/enums";
import * as upsService from "./ups.service";
import { sendToUsers } from "./push.service";
import { sendShipmentUpdateEmail, type ShipmentUpdateKind } from "./email.service";
import { isUpsTrackingNumber, planTrackingChange, type TrackingEvent, type TrackingResult } from "./upsTracking";

// Hourly job: asks UPS where each open UPS shipment is and moves the order along
// (Processing -> Shipped on the first scan, Shipped -> Delivered on delivery), so staff do not
// have to press the buttons by hand. The manual buttons keep working.

const MAX_ORDERS_PER_RUN = 200;
const PAUSE_BETWEEN_CALLS_MS = 250;

const trackedOrderSelect = {
  id: true,
  orderNumber: true,
  userId: true,
  status: true,
  verificationStatus: true,
  deliveryStatus: true,
  shippedAt: true,
  trackingNumber: true,
  trackingUrl: true,
  courierName: true,
  customerName: true,
  customerEmail: true,
  estimatedDeliveryAt: true,
} as const;

type TrackedOrderRow = {
  id: string;
  orderNumber: string;
  userId: string | null;
  status: string;
  verificationStatus: string;
  deliveryStatus: string;
  shippedAt: Date | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  courierName: string | null;
  customerName: string;
  customerEmail: string;
  estimatedDeliveryAt: Date | null;
};

const eventKey = (occurredAt: Date, description: string) => `${occurredAt.getTime()}|${description}`;

/** Stores scans not seen before and returns them, newest first. */
async function saveNewEvents(order: TrackedOrderRow, ups: TrackingResult): Promise<TrackingEvent[]> {
  const events = ups.events ?? [];
  const trackingNumber = order.trackingNumber!.trim().toUpperCase();
  if (events.length) {
    const existing = await prisma.shipmentEvent.findMany({
      where: { orderId: order.id, trackingNumber },
      select: { occurredAt: true, description: true },
    });
    const seen = new Set(existing.map((e) => eventKey(e.occurredAt, e.description)));
    const fresh = events.filter((e) => !seen.has(eventKey(e.occurredAt, e.description)));
    if (fresh.length) {
      await prisma.shipmentEvent.createMany({
        data: fresh.map((e) => ({
          orderId: order.id,
          trackingNumber,
          occurredAt: e.occurredAt,
          milestone: e.milestone,
          description: e.description,
          location: e.location,
          code: e.code,
        })),
        skipDuplicates: true,
      });
    }
    const estimate = ups.estimatedDelivery ?? null;
    if ((estimate?.getTime() ?? null) !== (order.estimatedDeliveryAt?.getTime() ?? null)) {
      await prisma.order.update({ where: { id: order.id }, data: { estimatedDeliveryAt: estimate } });
    }
    return fresh;
  }
  return [];
}

/** Which customer notice the newest new scan calls for, if any. */
function noticeFor(fresh: TrackingEvent[], becameShipped: boolean): { kind: ShipmentUpdateKind; event: TrackingEvent | null } | null {
  const newest = fresh[0] ?? null;
  if (newest?.milestone === "delivered") return { kind: "delivered", event: newest };
  if (newest?.milestone === "exception" || newest?.milestone === "returned") return { kind: "exception", event: newest };
  if (newest?.milestone === "out_for_delivery") return { kind: "out_for_delivery", event: newest };
  if (becameShipped) return { kind: "shipped", event: newest };
  return null;
}

const PUSH_COPY: Record<ShipmentUpdateKind, (orderNumber: string, event: TrackingEvent | null) => { title: string; body: string }> = {
  shipped: (n) => ({ title: `Order ${n} is on its way`, body: "UPS has your parcel. Tap to follow it." }),
  out_for_delivery: (n) => ({ title: `Order ${n} is out for delivery`, body: "Your parcel should arrive today." }),
  delivered: (n, e) => ({
    title: `Order ${n} was delivered`,
    body: e?.location ? `Delivered in ${e.location}. Tap to view your order.` : "Tap to view your order.",
  }),
  exception: (n, e) => ({
    title: `Delivery update for order ${n}`,
    body: `UPS reports: ${e?.description ?? "a problem with the delivery"}. Tap for details.`,
  }),
};

async function notifyCustomer(order: TrackedOrderRow, notice: { kind: ShipmentUpdateKind; event: TrackingEvent | null }, estimate: Date | null) {
  if (order.userId) {
    void sendToUsers([order.userId], {
      ...PUSH_COPY[notice.kind](order.orderNumber, notice.event),
      data: { type: "order", orderId: order.id },
    });
  }
  void sendShipmentUpdateEmail({
    kind: notice.kind,
    to: order.customerEmail,
    customerName: order.customerName,
    orderId: order.id,
    orderNumber: order.orderNumber,
    trackingNumber: order.trackingNumber!,
    trackingUrl: order.trackingUrl,
    description: notice.event?.description ?? null,
    location: notice.event?.location ?? null,
    occurredAt: notice.event?.occurredAt ?? null,
    estimatedDelivery: estimate,
  });
}

function isUpsOrder(order: TrackedOrderRow): boolean {
  const courier = order.courierName?.trim();
  return isUpsTrackingNumber(order.trackingNumber) && (!courier || /ups/i.test(courier));
}

export interface OrderTrackingOutcome {
  orderId: string;
  orderNumber: string;
  ups: TrackingResult;
  changed: boolean;
  note: string | null;
}

async function applyTracking(order: TrackedOrderRow): Promise<OrderTrackingOutcome> {
  const ups = await upsService.trackPackage(order.trackingNumber!);
  const fresh = await saveNewEvents(order, ups);
  const change = planTrackingChange(order, ups);
  if (!change) {
    const notice = noticeFor(fresh, false);
    if (notice) await notifyCustomer(order, notice, ups.estimatedDelivery ?? null);
    return { orderId: order.id, orderNumber: order.orderNumber, ups, changed: fresh.length > 0, note: null };
  }

  // An exception note is written once, not every hour while UPS keeps reporting it.
  if (change.action === "ups_exception" && Object.keys(change.data).length === 0) {
    const last = await prisma.orderStatusHistory.findFirst({
      where: { orderId: order.id, action: { in: ["ups_tracking", "ups_exception"] } },
      orderBy: { createdAt: "desc" },
      select: { note: true },
    });
    if (last?.note === change.note) {
      return { orderId: order.id, orderNumber: order.orderNumber, ups, changed: fresh.length > 0, note: null };
    }
  }

  const statusChanged = change.data.status !== undefined && change.data.status !== order.status;
  await prisma.$transaction(async (tx) => {
    // Re-check inside the transaction: a staff member may have changed the order meanwhile.
    const fresh = await tx.order.findUnique({ where: { id: order.id }, select: { status: true } });
    if (!fresh || fresh.status !== order.status) return;
    if (Object.keys(change.data).length > 0) {
      await tx.order.update({ where: { id: order.id }, data: change.data as any });
    }
    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        updatedById: null,
        action: change.action,
        note: change.note,
        status: (change.data.status as any) ?? undefined,
        fulfillmentStatus: (change.data.fulfillmentStatus as any) ?? undefined,
        deliveryStatus: (change.data.deliveryStatus as any) ?? undefined,
      },
    });
  });

  const notice = noticeFor(fresh, statusChanged && change.data.status === "SHIPPED");
  if (notice) await notifyCustomer(order, notice, ups.estimatedDelivery ?? null);
  return { orderId: order.id, orderNumber: order.orderNumber, ups, changed: true, note: change.note };
}

/** Checks one order now (the admin "Check UPS now" button). */
export async function refreshOrderTracking(orderId: string): Promise<OrderTrackingOutcome> {
  if (!isUpsConfigured()) throw new Error("UPS is not configured");
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: trackedOrderSelect });
  if (!order) throw new Error("Order not found");
  if (!order.trackingNumber) throw new Error("This order has no tracking number");
  if (!isUpsOrder(order)) throw new Error("Only UPS tracking numbers can be checked automatically");
  return applyTracking(order);
}

/** Runs over every open UPS shipment. Errors on one order do not stop the others. */
export async function syncUpsTracking(): Promise<{ checked: number; changed: number; failed: number }> {
  if (!isUpsConfigured() || process.env.UPS_TRACKING_SYNC === "off") {
    return { checked: 0, changed: 0, failed: 0 };
  }
  const candidates = await prisma.order.findMany({
    where: {
      archivedAt: null,
      paymentStatus: CommercePaymentStatus.PAID,
      status: { in: [CommerceOrderStatus.PROCESSING, CommerceOrderStatus.SHIPPED] },
      trackingNumber: { not: null },
    },
    select: trackedOrderSelect,
    orderBy: { updatedAt: "asc" },
    take: MAX_ORDERS_PER_RUN,
  });

  let checked = 0;
  let changed = 0;
  let failed = 0;
  for (const order of candidates.filter(isUpsOrder)) {
    try {
      checked++;
      const outcome = await applyTracking(order);
      if (outcome.changed) {
        changed++;
        console.log(`[ups-tracking] ${order.orderNumber}: ${outcome.note}`);
      }
    } catch (error) {
      failed++;
      console.error(`[ups-tracking] ${order.orderNumber} failed:`, error instanceof Error ? error.message : error);
    }
    await new Promise((resolve) => setTimeout(resolve, PAUSE_BETWEEN_CALLS_MS));
  }
  return { checked, changed, failed };
}
