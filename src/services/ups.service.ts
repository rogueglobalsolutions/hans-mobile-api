import {
  UPS_ACCOUNT_NUMBER,
  UPS_BASE_URL,
  UPS_CLIENT_ID,
  UPS_CLIENT_SECRET,
  UPS_SHIPPER,
  isUpsConfigured,
} from "../config/ups";
import { getCountries, getStatesOfCountry } from "@countrystatecity/countries";
import { parseUpsTracking, type TrackingResult } from "./upsTracking";
import {
  UNAVAILABLE_CHECK,
  parseAddressValidation,
  parseTransitTimes,
  shipDateFor,
  type AddressCheck,
  type DeliveryEstimates,
} from "./upsExtras";

// UPS OAuth 2.0 "Client Credentials" grant. The token is short-lived (a few
// hours) and shared across requests, so we cache it in memory instead of
// fetching a new one on every rate lookup.
let cachedToken: { value: string; expiresAt: number } | null = null;
const SHIPPING_API_VERSION = "v2409";

async function getAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 30_000) {
    return cachedToken.value;
  }
  if (!UPS_CLIENT_ID || !UPS_CLIENT_SECRET) {
    throw new Error("UPS is not configured");
  }

  const basicAuth = Buffer.from(`${UPS_CLIENT_ID}:${UPS_CLIENT_SECRET}`).toString("base64");
  let response: Response;
  try {
    response = await fetch(`${UPS_BASE_URL}/security/v1/oauth/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
  } catch (error) {
    console.error("[ups.service] Token request failed:", error);
    throw new Error("Unable to reach UPS");
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    console.error("[ups.service] Failed to obtain access token:", response.status, text);
    throw new Error("Unable to reach UPS");
  }

  const data = (await response.json()) as { access_token: string; expires_in: string };
  cachedToken = {
    value: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in) * 1000,
  };
  return cachedToken.value;
}

export interface ShippingAddress {
  address1: string;
  address2?: string | null;
  city: string;
  state: string;
  zipCode: string;
  country?: string | null;
}

async function normalizeDestinationAddress<T extends ShippingAddress>(destination: T) {
  const countryInput = (destination.country || "US").trim();
  const countries = await getCountries();
  const country = countries.find(
    (item) => item.iso2.toLowerCase() === countryInput.toLowerCase() ||
      item.name.toLowerCase() === countryInput.toLowerCase(),
  );
  if (!country) throw new Error("Shipping country is invalid");
  if (country.iso2 !== "US") throw new Error("UPS shipping is currently limited to US addresses");

  const stateInput = destination.state.trim();
  const states = await getStatesOfCountry(country.iso2);
  const state = states.find(
    (item) => item.iso2.toLowerCase() === stateInput.toLowerCase() ||
      item.name.toLowerCase() === stateInput.toLowerCase(),
  );
  if (!state) throw new Error("Shipping state is invalid");

  return { ...destination, country: country.iso2, state: state.iso2 };
}

export interface RateQuote {
  serviceCode: string;
  serviceName: string;
  amountUsd: number;
  currency: string;
}

const DOMESTIC_SERVICES = {
  GROUND: { code: "03", description: "Ground", name: "UPS Ground" },
  SECOND_DAY_AIR: { code: "02", description: "2nd Day Air", name: "UPS 2nd Day Air" },
} as const;

export type DomesticService = keyof typeof DOMESTIC_SERVICES;

// Rating API - published (non-negotiated) rates for the selected UPS service.
// Docs: https://developer.ups.com/api/reference?loc=en_US#operation/Rate
export async function getRate(destination: ShippingAddress, weightLbs: number, method: DomesticService): Promise<RateQuote> {
  if (!isUpsConfigured()) {
    throw new Error("UPS is not configured");
  }

  const token = await getAccessToken();
  const normalizedDestination = await normalizeDestinationAddress(destination);
  const service = DOMESTIC_SERVICES[method];
  const transactionId = `hans-${Date.now()}`;

  const requestBody = {
    RateRequest: {
      Request: {
        TransactionReference: { CustomerContext: transactionId },
      },
      Shipment: {
        Shipper: {
          Name: UPS_SHIPPER.name,
          ShipperNumber: UPS_ACCOUNT_NUMBER || undefined,
          Address: {
            AddressLine: [UPS_SHIPPER.address1, UPS_SHIPPER.address2].filter(Boolean),
            City: UPS_SHIPPER.city,
            StateProvinceCode: UPS_SHIPPER.state,
            PostalCode: UPS_SHIPPER.zip,
            CountryCode: UPS_SHIPPER.country,
          },
        },
        ShipFrom: {
          Name: UPS_SHIPPER.name,
          Address: {
            AddressLine: [UPS_SHIPPER.address1, UPS_SHIPPER.address2].filter(Boolean),
            City: UPS_SHIPPER.city,
            StateProvinceCode: UPS_SHIPPER.state,
            PostalCode: UPS_SHIPPER.zip,
            CountryCode: UPS_SHIPPER.country,
          },
        },
        ShipTo: {
          Address: {
            AddressLine: [normalizedDestination.address1, normalizedDestination.address2 || ""].filter(Boolean),
            City: normalizedDestination.city,
            StateProvinceCode: normalizedDestination.state,
            PostalCode: normalizedDestination.zipCode,
            CountryCode: normalizedDestination.country,
          },
        },
        Service: { Code: service.code, Description: service.description },
        Package: {
          PackagingType: { Code: "02", Description: "Package" },
          PackageWeight: {
            UnitOfMeasurement: { Code: "LBS" },
            Weight: Math.max(weightLbs, 0.1).toFixed(1),
          },
        },
      },
    },
  };

  let response: Response;
  try {
    response = await fetch(`${UPS_BASE_URL}/api/rating/v1/Rate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        transId: transactionId,
        transactionSrc: "hans-mobile",
      },
      body: JSON.stringify(requestBody),
    });
  } catch (error) {
    console.error("[ups.service] Rate request failed to connect:", error);
    throw new Error("Unable to reach UPS");
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    console.error("[ups.service] Rate request failed:", response.status, text);
    throw new Error("Unable to calculate shipping cost");
  }

  const data = await response.json();
  const rated = data?.RateResponse?.RatedShipment;
  const shipment = Array.isArray(rated) ? rated[0] : rated;
  const charge = shipment?.TotalCharges;

  if (!charge?.MonetaryValue) {
    console.error("[ups.service] Unexpected rate response shape:", JSON.stringify(data));
    throw new Error("Unable to calculate shipping cost");
  }

  return {
    serviceCode: service.code,
    serviceName: service.name,
    amountUsd: Number(charge.MonetaryValue),
    currency: charge.CurrencyCode || "USD",
  };
}

// ---- Optional checkout extras: never throw, so checkout goes on when UPS is slow or the app lacks the product. ----

const EXTRAS_TIMEOUT_MS = 5000;

/** Address Validation (street level + business/residential). Docs: developer.ups.com, "Address Validation". */
export async function validateAddress(destination: ShippingAddress): Promise<AddressCheck> {
  if (!isUpsConfigured()) return UNAVAILABLE_CHECK;
  try {
    const address = await normalizeDestinationAddress(destination);
    const token = await getAccessToken();
    const transactionId = `hans-${Date.now()}`;
    const response = await fetch(
      `${UPS_BASE_URL}/api/addressvalidation/v2/3?regionalrequestindicator=false&maximumcandidatelistsize=3`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", transId: transactionId, transactionSrc: "hans-mobile" },
        body: JSON.stringify({
          XAVRequest: {
            AddressKeyFormat: {
              AddressLine: [address.address1, address.address2 || ""].filter(Boolean),
              PoliticalDivision2: address.city,
              PoliticalDivision1: address.state,
              PostcodePrimaryLow: address.zipCode,
              CountryCode: address.country,
            },
          },
        }),
        signal: AbortSignal.timeout(EXTRAS_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      console.warn("[ups.service] Address validation unavailable:", response.status, (await response.text().catch(() => "")).slice(0, 300));
      return UNAVAILABLE_CHECK;
    }
    return parseAddressValidation(await response.json(), address);
  } catch (error) {
    console.warn("[ups.service] Address validation skipped:", error instanceof Error ? error.message : error);
    return UNAVAILABLE_CHECK;
  }
}

const estimateCache = new Map<string, { value: DeliveryEstimates | null; expiresAt: number }>();

/** Time in Transit: estimated delivery date for Ground and 2nd Day Air. null when UPS has no answer. */
export async function getDeliveryEstimates(destination: ShippingAddress, weightLbs: number): Promise<DeliveryEstimates | null> {
  if (!isUpsConfigured() || !UPS_SHIPPER.zip) return null;
  try {
    const address = await normalizeDestinationAddress(destination);
    const handlingDays = Number(process.env.UPS_HANDLING_DAYS ?? 1);
    const shipDate = shipDateFor(new Date(), Number.isFinite(handlingDays) ? handlingDays : 1);
    const weight = Math.max(weightLbs, 0.1).toFixed(1);
    const key = [address.zipCode.slice(0, 5), address.state, address.city.toUpperCase(), shipDate, weight].join("|");
    const hit = estimateCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    const token = await getAccessToken();
    const transactionId = `hans-${Date.now()}`;
    const response = await fetch(`${UPS_BASE_URL}/api/shipments/v1/transittimes`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", transId: transactionId, transactionSrc: "hans-mobile" },
      body: JSON.stringify({
        originCountryCode: UPS_SHIPPER.country,
        originStateProvince: UPS_SHIPPER.state,
        originCityName: UPS_SHIPPER.city,
        originPostalCode: UPS_SHIPPER.zip,
        destinationCountryCode: address.country,
        destinationStateProvince: address.state,
        destinationCityName: address.city,
        destinationPostalCode: address.zipCode,
        weight,
        weightUnitOfMeasure: "LBS",
        billType: "03",
        shipDate,
        numberOfPackages: "1",
      }),
      signal: AbortSignal.timeout(EXTRAS_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.warn("[ups.service] Time in transit unavailable:", response.status, (await response.text().catch(() => "")).slice(0, 300));
      return null;
    }
    const value = parseTransitTimes(await response.json());
    if (estimateCache.size > 500) estimateCache.clear();
    estimateCache.set(key, { value, expiresAt: Date.now() + 60 * 60 * 1000 });
    return value;
  } catch (error) {
    console.warn("[ups.service] Time in transit skipped:", error instanceof Error ? error.message : error);
    return null;
  }
}

export interface ShipmentResult {
  trackingNumber: string;
  shipmentId: string;
  trackingUrl: string;
  serviceCode: string;
  serviceName: string;
  amountUsd: number | null;
  currency: string;
  labelFormat: string;
  labelBase64: string;
}

// Shipping API - creates a real UPS shipment and returns a tracking number +
// a printable label image. Requires a real UPS account/shipper number
// (UPS_ACCOUNT_NUMBER) that's registered to the shipper address - unlike the
// Rating API, UPS validates this strictly since it actually books the pickup.
// Docs: https://developer.ups.com/api/reference?loc=en_US#operation/Shipment
export async function createShipment(
  destination: ShippingAddress & { name?: string; phone?: string },
  weightLbs: number,
  method: DomesticService,
): Promise<ShipmentResult> {
  if (!isUpsConfigured()) {
    throw new Error("UPS is not configured");
  }
  if (!UPS_ACCOUNT_NUMBER) {
    throw new Error("UPS account number is not configured");
  }
  if (!UPS_SHIPPER.phone) {
    throw new Error("UPS shipper phone is not configured");
  }

  const token = await getAccessToken();
  const normalizedDestination = await normalizeDestinationAddress(destination);
  const service = DOMESTIC_SERVICES[method];
  const transactionId = `hans-${Date.now()}`;

  const requestBody = {
    ShipmentRequest: {
      Request: {
        RequestOption: "nonvalidate",
        TransactionReference: { CustomerContext: transactionId },
      },
      Shipment: {
        Description: "Product order",
        Shipper: {
          Name: UPS_SHIPPER.name,
          ShipperNumber: UPS_ACCOUNT_NUMBER,
          Phone: { Number: UPS_SHIPPER.phone },
          Address: {
            AddressLine: [UPS_SHIPPER.address1, UPS_SHIPPER.address2].filter(Boolean),
            City: UPS_SHIPPER.city,
            StateProvinceCode: UPS_SHIPPER.state,
            PostalCode: UPS_SHIPPER.zip,
            CountryCode: UPS_SHIPPER.country,
          },
        },
        ShipFrom: {
          Name: UPS_SHIPPER.name,
          Phone: { Number: UPS_SHIPPER.phone },
          Address: {
            AddressLine: [UPS_SHIPPER.address1, UPS_SHIPPER.address2].filter(Boolean),
            City: UPS_SHIPPER.city,
            StateProvinceCode: UPS_SHIPPER.state,
            PostalCode: UPS_SHIPPER.zip,
            CountryCode: UPS_SHIPPER.country,
          },
        },
        ShipTo: {
          Name: normalizedDestination.name || "Customer",
          Phone: normalizedDestination.phone ? { Number: normalizedDestination.phone } : undefined,
          Address: {
            AddressLine: [normalizedDestination.address1, normalizedDestination.address2 || ""].filter(Boolean),
            City: normalizedDestination.city,
            StateProvinceCode: normalizedDestination.state,
            PostalCode: normalizedDestination.zipCode,
            CountryCode: normalizedDestination.country,
          },
        },
        PaymentInformation: {
          ShipmentCharge: [
            {
              Type: "01",
              BillShipper: { AccountNumber: UPS_ACCOUNT_NUMBER },
            },
          ],
        },
        Service: { Code: service.code, Description: service.description },
        Package: [
          {
            Packaging: { Code: "02", Description: "Package" },
            PackageWeight: {
              UnitOfMeasurement: { Code: "LBS" },
              Weight: Math.max(weightLbs, 0.1).toFixed(1),
            },
          },
        ],
      },
      LabelSpecification: {
        LabelImageFormat: { Code: "GIF", Description: "GIF" },
        LabelStockSize: { Height: "6", Width: "4" },
      },
    },
  };

  const response = await fetch(`${UPS_BASE_URL}/api/shipments/${SHIPPING_API_VERSION}/ship`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      transId: transactionId,
      transactionSrc: "hans-mobile",
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    console.error("[ups.service] Shipment request failed:", response.status, text);
    throw new Error("Unable to generate shipping label");
  }

  const data = await response.json();
  const results = data?.ShipmentResponse?.ShipmentResults;
  const packageResult = Array.isArray(results?.PackageResults) ? results.PackageResults[0] : results?.PackageResults;

  if (!packageResult?.TrackingNumber || !packageResult?.ShippingLabel?.GraphicImage) {
    console.error("[ups.service] Unexpected shipment response shape:", JSON.stringify(data));
    throw new Error("Unable to generate shipping label");
  }

  const trackingNumber = packageResult.TrackingNumber as string;
  const chargeValue = results?.ShipmentCharges?.TotalCharges?.MonetaryValue;

  return {
    trackingNumber,
    shipmentId: results.ShipmentIdentificationNumber,
    trackingUrl: `https://www.ups.com/track?tracknum=${trackingNumber}`,
    serviceCode: service.code,
    serviceName: service.name,
    amountUsd: chargeValue != null ? Number(chargeValue) : null,
    currency: results?.ShipmentCharges?.TotalCharges?.CurrencyCode || "USD",
    labelFormat: "GIF",
    labelBase64: packageResult.ShippingLabel.GraphicImage as string,
  };
}

// UPS must accept the cancellation before callers change local label state.
export async function voidShipment(shipmentId: string, trackingNumber?: string | null): Promise<void> {
  if (!isUpsConfigured()) {
    throw new Error("UPS is not configured");
  }
  if (!shipmentId.trim()) {
    throw new Error("UPS shipment identifier is missing");
  }

  const token = await getAccessToken();
  const transactionId = `hans-${Date.now()}`;
  const query = trackingNumber?.trim()
    ? `?trackingnumber=${encodeURIComponent(trackingNumber.trim().toUpperCase())}`
    : "";
  const response = await fetch(
    `${UPS_BASE_URL}/api/shipments/${SHIPPING_API_VERSION}/void/cancel/${encodeURIComponent(shipmentId.trim().toUpperCase())}${query}`,
    {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        transId: transactionId,
        transactionSrc: "hans-mobile",
      },
    },
  );

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    console.error("[ups.service] Shipment void failed:", response.status, text);
    throw new Error("Unable to void UPS shipment");
  }
}

// Tracking API: the latest scan for one package. UPS answers 404 when it has never seen the
// number (for example a label that was printed but not yet scanned); that is "not_found".
export async function trackPackage(trackingNumber: string): Promise<TrackingResult> {
  if (!isUpsConfigured()) {
    throw new Error("UPS is not configured");
  }
  const number = trackingNumber.trim().toUpperCase();
  const token = await getAccessToken();
  let response: Response;
  try {
    response = await fetch(
      `${UPS_BASE_URL}/api/track/v1/details/${encodeURIComponent(number)}?locale=en_US&returnSignature=false`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          transId: `hans-${Date.now()}`,
          transactionSrc: "hans-mobile",
        },
      },
    );
  } catch (error) {
    console.error("[ups.service] Tracking request failed:", error);
    throw new Error("Unable to reach UPS");
  }
  if (response.status === 404) {
    return { state: "not_found", description: "UPS has no tracking information yet", occurredAt: null };
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    console.error("[ups.service] Tracking failed:", response.status, text.slice(0, 500));
    throw new Error("UPS tracking is unavailable right now");
  }
  return parseUpsTracking(await response.json());
}