import test from "node:test";
import assert from "node:assert/strict";
import { normalizeLine, parseAddressValidation, parseTransitTimes, shipDateFor } from "./upsExtras";

const input = { address1: "1600 Amphitheatre Parkway", address2: "Suite 100", city: "Mountain View", state: "CA", zipCode: "94043", country: "US" };
const cand = (line: string | string[], city: string, state: string, zip: string, cls = "1") => ({
  AddressClassification: { Code: cls },
  AddressKeyFormat: { AddressLine: line, PoliticalDivision2: city, PoliticalDivision1: state, PostcodePrimaryLow: zip, PostcodeExtendedLow: "1351", CountryCode: "US" },
});

test("normalizeLine ignores case, punctuation and UPS abbreviations", () => {
  assert.equal(normalizeLine("26601 Aliso Creek Road"), normalizeLine("26601 ALISO CREEK RD"));
  assert.equal(normalizeLine("500 W. 2nd Street, #3"), "500 W 2ND ST 3");
});

test("a valid address UPS only reformats is valid, with no suggestion", () => {
  const r = parseAddressValidation({ XAVResponse: { ValidAddressIndicator: "", Candidate: [cand(["1600 AMPHITHEATRE PKWY"], "MOUNTAIN VIEW", "CA", "94043")] } }, input);
  assert.deepEqual(r, { status: "valid", classification: "commercial", candidates: [] });
});

test("a valid address with a different ZIP or city is a correction that keeps the suite line", () => {
  const r = parseAddressValidation({ XAVResponse: { ValidAddressIndicator: "", Candidate: cand("1600 AMPHITHEATRE PKWY", "MOUNTAIN VIEW", "CA", "94045", "2") } }, input);
  assert.equal(r.status, "corrected");
  assert.equal(r.classification, "residential");
  assert.deepEqual(r.candidates, [{ address1: "1600 AMPHITHEATRE PKWY", address2: "Suite 100", city: "MOUNTAIN VIEW", state: "CA", zipCode: "94045", country: "US" }]);
});

test("ambiguous: up to three candidates, unless one is what was typed", () => {
  const list = [1, 2, 3, 4].map((n) => cand(`${n}00 MAIN ST`, "AUSTIN", "TX", "78701"));
  const r = parseAddressValidation({ XAVResponse: { AmbiguousAddressIndicator: "", Candidate: list } }, { ...input, address1: "Main St", city: "Austin", state: "TX", zipCode: "78701" });
  assert.equal(r.status, "ambiguous");
  assert.equal(r.candidates.length, 3);
  const typed = parseAddressValidation({ XAVResponse: { AmbiguousAddressIndicator: "", Candidate: list } }, { ...input, address1: "200 Main Street", city: "Austin", state: "TX", zipCode: "78701" });
  assert.equal(typed.status, "valid");
});

test("no candidates is not_found; a missing body is unavailable", () => {
  assert.equal(parseAddressValidation({ XAVResponse: { NoCandidatesIndicator: "" } }, input).status, "not_found");
  assert.equal(parseAddressValidation({ response: { errors: [{ code: "9264030" }] } }, input).status, "unavailable");
  assert.equal(parseAddressValidation(null, input).status, "unavailable");
});

test("parseTransitTimes picks plain Ground (not the Saturday variant) and 2nd Day Air", () => {
  const data = {
    emsResponse: {
      services: [
        { serviceLevel: "1DA", deliveryDate: "2026-12-17", businessTransitDays: 1 },
        { serviceLevel: "2DA", deliveryDate: "2026-12-18", businessTransitDays: 2, saturdayDeliveryIndicator: "0" },
        { serviceLevel: "GND", deliveryDate: "2026-12-19", businessTransitDays: 3, saturdayDeliveryIndicator: "1" },
        { serviceLevel: "GND", deliveryDate: "2026-12-21", businessTransitDays: 3, saturdayDeliveryIndicator: "0" },
      ],
    },
  };
  assert.deepEqual(parseTransitTimes(data), {
    GROUND: { date: "2026-12-21", businessDays: 3 },
    SECOND_DAY_AIR: { date: "2026-12-18", businessDays: 2 },
  });
  assert.equal(parseTransitTimes({ emsResponse: { services: [] } }), null);
  assert.equal(parseTransitTimes({ emsResponse: { services: [{ serviceLevel: "1DA", deliveryDate: "2026-12-17" }] } }), null);
});

test("shipDateFor counts business days in Los Angeles time", () => {
  // Tue 2026-12-15 10:00 LA -> Wed
  assert.equal(shipDateFor(new Date("2026-12-15T18:00:00Z"), 1), "2026-12-16");
  // Fri 2026-12-18 -> Mon 2026-12-21
  assert.equal(shipDateFor(new Date("2026-12-18T18:00:00Z"), 1), "2026-12-21");
  // Sat with 0 handling days -> Mon
  assert.equal(shipDateFor(new Date("2026-12-19T18:00:00Z"), 0), "2026-12-21");
  // 03:00 UTC Wed is still Tue evening in LA -> Wed
  assert.equal(shipDateFor(new Date("2026-12-16T03:00:00Z"), 1), "2026-12-16");
});
