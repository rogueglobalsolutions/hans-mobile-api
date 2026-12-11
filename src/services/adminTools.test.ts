import assert from "node:assert/strict";
import test from "node:test";
import { CollectionError, parseCollectionInput } from "./collection.validation";
import { CustomerAdminError, parseCreditAdjustment, parseCustomerFields } from "./adminCustomer.service";

test("collection input needs a title on create and dedupes product ids", () => {
  assert.throws(() => parseCollectionInput({ title: "  " }, false), CollectionError);
  assert.deepEqual(parseCollectionInput({ title: " Fillers ", description: "", productIds: ["a", "b", "a"] }, false), {
    title: "Fillers",
    description: null,
    productIds: ["a", "b"],
  });
  assert.deepEqual(parseCollectionInput({ ruleVendor: " Hans " }, true), { ruleVendor: "Hans" });
  assert.throws(() => parseCollectionInput({ productIds: [1] }, true), CollectionError);
});

test("customer fields are trimmed, email lowercased, identity required on create", () => {
  assert.throws(() => parseCustomerFields({ fullName: "A", email: "a@b.co" }, true), CustomerAdminError);
  assert.throws(() => parseCustomerFields({ email: "not-an-email" }, false), CustomerAdminError);
  assert.throws(() => parseCustomerFields({ fullName: " " }, false), CustomerAdminError);
  assert.deepEqual(parseCustomerFields({ fullName: " Ana ", email: " Ana@Clinic.COM ", phoneNumber: "555", city: "" }, true), {
    fullName: "Ana",
    email: "ana@clinic.com",
    phoneNumber: "555",
    city: null,
  });
});

test("credit adjustments are whole non-zero dollars with a reason; only additions expire", () => {
  const now = new Date("2026-12-11T10:00:00Z");
  assert.throws(() => parseCreditAdjustment({ amount: 0, reason: "x" }, now), CustomerAdminError);
  assert.throws(() => parseCreditAdjustment({ amount: 12.5, reason: "x" }, now), CustomerAdminError);
  assert.throws(() => parseCreditAdjustment({ amount: 10, reason: " " }, now), CustomerAdminError);
  assert.throws(() => parseCreditAdjustment({ amount: -10, reason: "x", expiresAt: "2027-01-01" }, now), CustomerAdminError);
  assert.throws(() => parseCreditAdjustment({ amount: 10, reason: "x", expiresAt: "2026-01-01" }, now), CustomerAdminError);
  const added = parseCreditAdjustment({ amount: "25", reason: " Goodwill ", expiresAt: "2027-01-31" }, now);
  assert.equal(added.amount, 25);
  assert.equal(added.reason, "Goodwill");
  assert.ok(added.expiresAt && added.expiresAt > now);
  assert.equal(parseCreditAdjustment({ amount: -5, reason: "Correction" }, now).expiresAt, null);
});
