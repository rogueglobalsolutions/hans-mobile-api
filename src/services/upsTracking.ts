// Pure helpers for the UPS Tracking API (GET /api/track/v1/details/{trackingNumber}).
// Kept free of network and database code so they can be unit tested.

export type TrackingState = "label_created" | "in_transit" | "delivered" | "exception" | "returned" | "not_found" | "unknown";

/** Where a single scan puts the parcel, for the customer's timeline. */
export type TrackingMilestone =
  | "label_created"
  | "picked_up"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "exception"
  | "returned";

export interface TrackingEvent {
  occurredAt: Date;
  milestone: TrackingMilestone;
  /** UPS's wording, tidied: "Departed from Facility". */
  description: string;
  /** "Castlegar, BC, CA"; null when UPS gives no place. */
  location: string | null;
  /** UPS status code, kept to tell repeated scans apart. */
  code: string | null;
}

export interface TrackingResult {
  state: TrackingState;
  /** UPS's own wording of the latest scan, e.g. "Delivered" or "Departed from Facility". */
  description: string;
  /** When the latest scan happened. */
  occurredAt: Date | null;
  /** Every scan, newest first. */
  events?: TrackingEvent[];
  /** UPS's scheduled delivery date while the parcel is on its way. */
  estimatedDelivery?: Date | null;
}

// UPS activity status types. Most recent activity is first in the list.
const TYPE_STATES: Record<string, TrackingState> = {
  M: "label_created", // manifest: label printed, UPS has not scanned the box yet
  MV: "label_created", // manifest voided
  P: "in_transit", // picked up
  I: "in_transit",
  O: "in_transit", // out for delivery
  W: "in_transit", // warehousing
  D: "delivered",
  DO: "delivered",
  DD: "delivered",
  X: "exception",
  RS: "returned", // returned to shipper
};

/** Milestones in journey order; a later one outranks an earlier one. */
export const MILESTONE_ORDER: TrackingMilestone[] = [
  "label_created",
  "picked_up",
  "in_transit",
  "out_for_delivery",
  "delivered",
];

/** A UPS tracking number: "1Z" + 16 letters/digits. */
export function isUpsTrackingNumber(value: string | null | undefined): boolean {
  return /^1Z[0-9A-Z]{16}$/i.test(String(value ?? "").trim());
}

export function parseUpsDateTime(date?: string, time?: string): Date | null {
  if (!date || !/^\d{8}$/.test(date)) return null;
  const t = time && /^\d{6}$/.test(time.replace(/:/g, "")) ? time.replace(/:/g, "") : "000000";
  const parsed = new Date(
    Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6)),
  );
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** UPS sends GMT date/time on each scan; that is the true moment. Local date/time is the fallback. */
function activityTime(activity: any): Date | null {
  return parseUpsDateTime(activity?.gmtDate, activity?.gmtTime) ?? parseUpsDateTime(activity?.date, activity?.time);
}

function titleCaseIfShouting(text: string) {
  return text === text.toUpperCase() ? text.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : text;
}

function activityMilestone(activity: any): TrackingMilestone {
  const type = String(activity?.status?.type ?? "").toUpperCase();
  const description = String(activity?.status?.description ?? "");
  if (type === "D" || type === "DO" || type === "DD") return "delivered";
  if (type === "X") return "exception";
  if (type === "RS") return "returned";
  if (activity?.status?.statusCode === "021" || /out for delivery/i.test(description)) return "out_for_delivery";
  if (type === "P" || /pick ?up scan|picked up|drop-?off/i.test(description)) return "picked_up";
  if (type === "M" || type === "MV") return "label_created";
  return "in_transit";
}

function activityLocation(activity: any): string | null {
  const address = activity?.location?.address ?? {};
  const city = address.city ? titleCaseIfShouting(String(address.city).trim()) : "";
  const parts = [city, address.stateProvince, address.countryCode ?? address.country]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

export function parseUpsTracking(body: any): TrackingResult {
  const shipment = body?.trackResponse?.shipment?.[0];
  const pkg = shipment?.package?.[0];
  if (!pkg) {
    const warning = shipment?.warnings?.[0]?.message;
    return { state: "not_found", description: String(warning || "UPS has no tracking information yet"), occurredAt: null, events: [] };
  }
  const activities: any[] = Array.isArray(pkg.activity) ? pkg.activity : [];
  const latest = activities[0];
  const type = String(latest?.status?.type ?? "").toUpperCase();
  const description = String(latest?.status?.description ?? pkg.currentStatus?.description ?? "").trim();

  const events: TrackingEvent[] = [];
  for (const activity of activities) {
    const occurredAt = activityTime(activity);
    if (!occurredAt) continue;
    events.push({
      occurredAt,
      milestone: activityMilestone(activity),
      description: titleCaseIfShouting(String(activity?.status?.description ?? "").trim()) || "Update from UPS",
      location: activityLocation(activity),
      code: activity?.status?.code ? String(activity.status.code) : null,
    });
  }
  events.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());

  const scheduled = Array.isArray(pkg.deliveryDate)
    ? pkg.deliveryDate.find((d: any) => d?.type === "SDD" || d?.type === "RDD")
    : undefined;

  return {
    state: TYPE_STATES[type] ?? "unknown",
    description: description || "No description from UPS",
    occurredAt: activityTime(latest),
    events,
    estimatedDelivery: scheduled ? parseUpsDateTime(scheduled.date, "120000") : null,
  };
}
export interface TrackedOrder {
  status: string; // CommerceOrderStatus
  verificationStatus: string; // OrderVerificationStatus
  deliveryStatus: string; // DeliveryStatus
  shippedAt: Date | null;
}

export interface TrackingChange {
  /** Fields to write on the order; empty for a note-only change (an exception). */
  data: {
    status?: "SHIPPED" | "DELIVERED";
    fulfillmentStatus?: "FULFILLED";
    deliveryStatus?: "IN_TRANSIT" | "DELIVERED" | "RETURNED";
    shippedAt?: Date;
    deliveredAt?: Date;
  };
  action: "ups_tracking" | "ups_exception";
  note: string;
}

/**
 * What a UPS scan means for an order, or null when nothing changes. The rules mirror the manual
 * buttons: only a verified order moves to Shipped, and a delivered order is final.
 */
export function planTrackingChange(order: TrackedOrder, result: TrackingResult, now = new Date()): TrackingChange | null {
  const when = result.occurredAt ?? now;
  const movable = order.status === "SHIPPED" || (order.status === "PROCESSING" && order.verificationStatus === "VERIFIED");
  const note = `UPS: ${result.description}`;
  switch (result.state) {
    case "in_transit":
      if (order.status === "PROCESSING" && order.verificationStatus === "VERIFIED") {
        return {
          data: { status: "SHIPPED", fulfillmentStatus: "FULFILLED", deliveryStatus: "IN_TRANSIT", shippedAt: when },
          action: "ups_tracking",
          note,
        };
      }
      if (order.status === "SHIPPED" && order.deliveryStatus !== "IN_TRANSIT") {
        return { data: { deliveryStatus: "IN_TRANSIT" }, action: "ups_tracking", note };
      }
      return null;
    case "delivered":
      if (!movable) return null;
      return {
        data: {
          status: "DELIVERED",
          fulfillmentStatus: "FULFILLED",
          deliveryStatus: "DELIVERED",
          deliveredAt: when,
          ...(order.shippedAt ? {} : { shippedAt: when }),
        },
        action: "ups_tracking",
        note,
      };
    case "returned":
      if (!movable || order.deliveryStatus === "RETURNED") return null;
      return { data: { deliveryStatus: "RETURNED" }, action: "ups_exception", note };
    case "exception":
      if (!movable) return null;
      return { data: {}, action: "ups_exception", note: `UPS exception: ${result.description}` };
    default:
      return null;
  }
}