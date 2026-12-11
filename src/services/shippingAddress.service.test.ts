import assert from "node:assert/strict";
import test from "node:test";
import { parseShippingAddress, ShippingAddressError } from "./shippingAddress.service";

const base = { address1: " 1 Main  St ", city: "Austin", state: "TX", zipCode: "78701", country: "US" };

test("shipping address input is trimmed and blank optional fields become null", () => {
  assert.deepEqual(parseShippingAddress({ ...base, label: "  ", address2: "" }), {
    label: null,
    address1: "1 Main St",
    address2: null,
    city: "Austin",
    state: "TX",
    zipCode: "78701",
    country: "US",
  });
});

test("shipping address requires every line but the label and suite", () => {
  for (const field of ["address1", "city", "state", "zipCode", "country"] as const) {
    assert.throws(() => parseShippingAddress({ ...base, [field]: " " }), ShippingAddressError);
  }
});

test("shipping address refuses non-text and over-long values", () => {
  assert.throws(() => parseShippingAddress({ ...base, city: 42 }), /must be text/);
  assert.throws(() => parseShippingAddress({ ...base, zipCode: "1".repeat(21) }), /too long/);
  assert.throws(() => parseShippingAddress({ ...base, label: "x".repeat(61) }), /too long/);
});
