import prisma from "../config/prisma";

/** Most extra addresses one customer can keep. */
export const MAX_SHIPPING_ADDRESSES = 10;

export interface ShippingAddressInput {
  label?: unknown;
  address1?: unknown;
  address2?: unknown;
  city?: unknown;
  state?: unknown;
  zipCode?: unknown;
  country?: unknown;
}

export class ShippingAddressError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const select = {
  id: true,
  label: true,
  address1: true,
  address2: true,
  city: true,
  state: true,
  zipCode: true,
  country: true,
  createdAt: true,
} as const;

function text(value: unknown, field: string, max: number, required: boolean): string | null {
  if (value != null && typeof value !== "string") throw new ShippingAddressError(`${field} must be text`);
  const trimmed = (value ?? "").trim().replace(/\s+/g, " ");
  if (!trimmed) {
    if (required) throw new ShippingAddressError(`${field} is required`);
    return null;
  }
  if (trimmed.length > max) throw new ShippingAddressError(`${field} is too long (max ${max} characters)`);
  return trimmed;
}

export function parseShippingAddress(input: ShippingAddressInput) {
  return {
    label: text(input.label, "Label", 60, false),
    address1: text(input.address1, "Address", 200, true)!,
    address2: text(input.address2, "Suite or unit", 200, false),
    city: text(input.city, "City", 100, true)!,
    state: text(input.state, "State", 100, true)!,
    zipCode: text(input.zipCode, "ZIP code", 20, true)!,
    country: text(input.country, "Country", 100, true)!,
  };
}

export function listShippingAddresses(userId: string) {
  return prisma.shippingAddress.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select });
}

export async function createShippingAddress(userId: string, input: ShippingAddressInput) {
  const data = parseShippingAddress(input);
  return prisma.$transaction(async (tx) => {
    const count = await tx.shippingAddress.count({ where: { userId } });
    if (count >= MAX_SHIPPING_ADDRESSES) {
      throw new ShippingAddressError(`You can save up to ${MAX_SHIPPING_ADDRESSES} addresses. Remove one first.`);
    }
    return tx.shippingAddress.create({ data: { ...data, userId }, select });
  });
}

export async function updateShippingAddress(userId: string, id: string, input: ShippingAddressInput) {
  const data = parseShippingAddress(input);
  const { count } = await prisma.shippingAddress.updateMany({ where: { id, userId }, data });
  if (!count) throw new ShippingAddressError("Address not found", 404);
  return prisma.shippingAddress.findUniqueOrThrow({ where: { id }, select });
}

export async function deleteShippingAddress(userId: string, id: string) {
  const { count } = await prisma.shippingAddress.deleteMany({ where: { id, userId } });
  if (!count) throw new ShippingAddressError("Address not found", 404);
}
