import test from "node:test";
import assert from "node:assert/strict";
import { isUpsTrackingNumber, parseUpsTracking, planTrackingChange, type TrackingResult } from "./upsTracking";

const body = (type: string, description: string, date = "20261210", time = "143000") => ({
  trackResponse: { shipment: [{ package: [{ activity: [{ status: { type, description }, date, time }] }] }] },
});

test("recognises UPS tracking numbers", () => {
  assert.equal(isUpsTrackingNumber("1Z12345E0205271688"), true);
  assert.equal(isUpsTrackingNumber(" 1z12345e0205271688 "), true);
  assert.equal(isUpsTrackingNumber("9400111899223857265432"), false);
  assert.equal(isUpsTrackingNumber(null), false);
});

test("parses the latest UPS scan", () => {
  const r = parseUpsTracking(body("D", "DELIVERED"));
  assert.equal(r.state, "delivered");
  assert.equal(r.description, "DELIVERED");
  assert.equal(r.occurredAt?.toISOString(), "2026-12-10T14:30:00.000Z");
  assert.equal(parseUpsTracking(body("I", "Departed")).state, "in_transit");
  assert.equal(parseUpsTracking(body("M", "Label created")).state, "label_created");
  assert.equal(parseUpsTracking(body("X", "Address issue")).state, "exception");
  assert.equal(parseUpsTracking(body("ZZ", "?")).state, "unknown");
  const missing = parseUpsTracking({ trackResponse: { shipment: [{ warnings: [{ message: "Tracking Information Not Found" }] }] } });
  assert.equal(missing.state, "not_found");
});

const result = (state: TrackingResult["state"], description = "x"): TrackingResult => ({
  state,
  description,
  occurredAt: new Date("2026-12-10T14:30:00Z"),
});
const order = (status: string, verificationStatus = "VERIFIED", deliveryStatus = "NOT_APPLICABLE") => ({
  status,
  verificationStatus,
  deliveryStatus,
  shippedAt: null,
});

test("first scan ships a verified processing order", () => {
  const c = planTrackingChange(order("PROCESSING"), result("in_transit", "Picked up"));
  assert.equal(c?.data.status, "SHIPPED");
  assert.equal(c?.data.deliveryStatus, "IN_TRANSIT");
  assert.equal(c?.note, "UPS: Picked up");
  assert.equal(planTrackingChange(order("PROCESSING", "PENDING"), result("in_transit")), null);
  assert.equal(planTrackingChange(order("SHIPPED", "VERIFIED", "IN_TRANSIT"), result("in_transit")), null);
});

test("delivery marks the order delivered with the UPS date", () => {
  const c = planTrackingChange(order("SHIPPED", "VERIFIED", "IN_TRANSIT"), result("delivered"));
  assert.equal(c?.data.status, "DELIVERED");
  assert.equal(c?.data.deliveredAt?.toISOString(), "2026-12-10T14:30:00.000Z");
  assert.equal(planTrackingChange(order("DELIVERED", "VERIFIED", "DELIVERED"), result("delivered")), null);
  assert.equal(planTrackingChange(order("CANCELLED"), result("delivered")), null);
});

test("exceptions and returns are flagged, labels change nothing", () => {
  const ex = planTrackingChange(order("SHIPPED", "VERIFIED", "IN_TRANSIT"), result("exception", "Bad address"));
  assert.deepEqual(ex?.data, {});
  assert.equal(ex?.note, "UPS exception: Bad address");
  assert.equal(planTrackingChange(order("SHIPPED"), result("returned"))?.data.deliveryStatus, "RETURNED");
  assert.equal(planTrackingChange(order("PROCESSING"), result("label_created")), null);
  assert.equal(planTrackingChange(order("PROCESSING"), result("not_found")), null);
});

test("turns every UPS scan into a timeline event", () => {
  const r = parseUpsTracking({
    trackResponse: {
      shipment: [
        {
          package: [
            {
              deliveryDate: [{ type: "SDD", date: "20261214" }],
              activity: [
                {
                  status: { type: "I", description: "Out For Delivery", code: "OF", statusCode: "021" },
                  location: { address: { city: "Castlegar", stateProvince: "BC", countryCode: "CA" } },
                  date: "20261212", time: "082944", gmtDate: "20261212", gmtTime: "15:29:44",
                },
                {
                  status: { type: "P", description: "PICKUP SCAN", code: "PU" },
                  location: { address: { city: "LOS ANGELES", stateProvince: "CA", countryCode: "US" } },
                  date: "20261210", time: "170000",
                },
                { status: { type: "M", description: "Shipper created a label" }, date: "20261209", time: "100000" },
              ],
            },
          ],
        },
      ],
    },
  });
  assert.equal(r.events?.length, 3);
  const [ofd, pickup, label] = r.events!;
  assert.equal(ofd.milestone, "out_for_delivery");
  assert.equal(ofd.occurredAt.toISOString(), "2026-12-12T15:29:44.000Z");
  assert.equal(ofd.location, "Castlegar, BC, CA");
  assert.equal(pickup.milestone, "picked_up");
  assert.equal(pickup.description, "Pickup Scan");
  assert.equal(pickup.location, "Los Angeles, CA, US");
  assert.equal(label.milestone, "label_created");
  assert.equal(label.location, null);
  assert.equal(r.estimatedDelivery?.toISOString(), "2026-12-14T12:00:00.000Z");
});
