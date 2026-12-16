// Pure helpers for two optional UPS APIs used at checkout:
//  - Address Validation (POST /api/addressvalidation/v2/3): "did you mean…?" for the ship-to address.
//  - Time in Transit (POST /api/shipments/v1/transittimes): estimated delivery date per service.
// Both are extras: when UPS fails, checkout goes on without them.

export interface PlainAddress {
  address1: string;
  address2?: string | null;
  city: string;
  state: string;
  zipCode: string;
  country?: string | null;
}

export type AddressCheckStatus = "valid" | "corrected" | "ambiguous" | "not_found" | "unavailable";
export type AddressClassification = "commercial" | "residential" | "unknown";

export interface AddressCheck {
  status: AddressCheckStatus;
  classification: AddressClassification;
  /** UPS's version of the address; empty unless status is corrected or ambiguous. */
  candidates: PlainAddress[];
}

export const UNAVAILABLE_CHECK: AddressCheck = { status: "unavailable", classification: "unknown", candidates: [] };

const asArray = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

function classify(code: unknown): AddressClassification {
  if (code === "1") return "commercial";
  if (code === "2") return "residential";
  return "unknown";
}

// UPS answers with its own abbreviations (ROAD -> RD). Those are not a correction worth showing.
const WORDS: Record<string, string> = {
  STREET: "ST", ROAD: "RD", AVENUE: "AVE", AV: "AVE", BOULEVARD: "BLVD", DRIVE: "DR", PARKWAY: "PKWY",
  LANE: "LN", COURT: "CT", PLACE: "PL", CIRCLE: "CIR", TERRACE: "TER", HIGHWAY: "HWY", SQUARE: "SQ",
  TRAIL: "TRL", WAY: "WAY", SUITE: "STE", APARTMENT: "APT", BUILDING: "BLDG", FLOOR: "FL", ROOM: "RM",
  NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W", NORTHEAST: "NE", NORTHWEST: "NW", SOUTHEAST: "SE", SOUTHWEST: "SW",
};

export function normalizeLine(line: string | null | undefined): string {
  return (line ?? "")
    .toUpperCase()
    .replace(/[.,#]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => WORDS[w] ?? w)
    .join(" ");
}

const zip5 = (zip: string | null | undefined) => (zip ?? "").replace(/\D/g, "").slice(0, 5);

function sameAddress(a: PlainAddress, b: PlainAddress): boolean {
  return (
    normalizeLine(a.address1) === normalizeLine(b.address1) &&
    normalizeLine(a.city) === normalizeLine(b.city) &&
    a.state.trim().toUpperCase() === b.state.trim().toUpperCase() &&
    zip5(a.zipCode) === zip5(b.zipCode)
  );
}

/** A UPS candidate as an address. UPS often drops the suite line; then the customer's own line 2 is kept. */
function candidateToAddress(c: any, input: PlainAddress): PlainAddress | null {
  const k = c?.AddressKeyFormat;
  const lines = asArray<string>(k?.AddressLine).map((l) => String(l).trim()).filter(Boolean);
  if (!lines.length || !k?.PoliticalDivision2 || !k?.PoliticalDivision1 || !k?.PostcodePrimaryLow) return null;
  return {
    address1: lines[0],
    address2: lines[1] ?? input.address2 ?? "",
    city: String(k.PoliticalDivision2),
    state: String(k.PoliticalDivision1),
    zipCode: String(k.PostcodePrimaryLow),
    country: String(k.CountryCode || input.country || "US"),
  };
}

export function parseAddressValidation(data: any, input: PlainAddress): AddressCheck {
  const r = data?.XAVResponse;
  if (!r) return UNAVAILABLE_CHECK;
  const candidates = asArray<any>(r.Candidate)
    .map((c) => candidateToAddress(c, input))
    .filter((c): c is PlainAddress => c !== null)
    .slice(0, 3);
  const first = asArray<any>(r.Candidate)[0];
  const classification = classify(first?.AddressClassification?.Code ?? r.AddressClassification?.Code);

  if ("NoCandidatesIndicator" in r || !candidates.length) return { status: "not_found", classification, candidates: [] };
  if ("ValidAddressIndicator" in r) {
    const match = candidates[0];
    return sameAddress(match, input)
      ? { status: "valid", classification, candidates: [] }
      : { status: "corrected", classification, candidates: [match] };
  }
  // Ambiguous (or no indicator): only worth showing if UPS's list differs from what was typed.
  if (candidates.some((c) => sameAddress(c, input))) return { status: "valid", classification, candidates: [] };
  return { status: candidates.length === 1 ? "corrected" : "ambiguous", classification, candidates };
}

export interface DeliveryEstimate {
  /** YYYY-MM-DD */
  date: string;
  businessDays: number;
}

export type DeliveryEstimates = Record<"GROUND" | "SECOND_DAY_AIR", DeliveryEstimate | null>;

const SERVICE_LEVELS = { GROUND: "GND", SECOND_DAY_AIR: "2DA" } as const;

export function parseTransitTimes(data: any): DeliveryEstimates | null {
  const services = asArray<any>(data?.emsResponse?.services);
  if (!services.length) return null;
  const pick = (level: string): DeliveryEstimate | null => {
    const matches = services.filter((s) => s?.serviceLevel === level && /^\d{4}-\d{2}-\d{2}$/.test(String(s?.deliveryDate)));
    // UPS may list a Saturday-delivery variant of the same service; the plain one is what we buy.
    const s = matches.find((m) => m.saturdayDeliveryIndicator !== "1") ?? matches[0];
    return s ? { date: String(s.deliveryDate), businessDays: Number(s.businessTransitDays) || 0 } : null;
  };
  const out = { GROUND: pick(SERVICE_LEVELS.GROUND), SECOND_DAY_AIR: pick(SERVICE_LEVELS.SECOND_DAY_AIR) };
  return out.GROUND || out.SECOND_DAY_AIR ? out : null;
}

/**
 * The day the order should leave the warehouse: `handlingDays` business days after `now`,
 * counted in the warehouse's time zone (Los Angeles), never on a weekend.
 */
export function shipDateFor(now: Date, handlingDays: number, timeZone = "America/Los_Angeles"): string {
  const local = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const d = new Date(`${local}T12:00:00Z`);
  const isWeekend = () => d.getUTCDay() === 0 || d.getUTCDay() === 6;
  let left = Math.max(0, Math.floor(handlingDays));
  while (left > 0 || isWeekend()) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (!isWeekend()) left--;
  }
  return d.toISOString().slice(0, 10);
}
