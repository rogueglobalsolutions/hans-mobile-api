/**
 * Input checks for admin collections. Kept free of database and Stripe imports so the
 * unit tests can load it in CI, where neither is configured.
 */

export class CollectionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const TITLE_MAX = 120;
const DESCRIPTION_MAX = 2000;
const MAX_MANUAL_PRODUCTS = 500;

export interface CollectionInput {
  title?: unknown;
  description?: unknown;
  ruleVendor?: unknown;
  productIds?: unknown;
}

function cleanText(value: unknown, max: number) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new CollectionError("Expected text");
  const trimmed = value.trim();
  if (trimmed.length > max) throw new CollectionError(`Keep it under ${max} characters`);
  return trimmed || null;
}

export function parseCollectionInput(input: CollectionInput, partial: boolean) {
  const out: {
    title?: string;
    description?: string | null;
    ruleVendor?: string | null;
    productIds?: string[];
  } = {};

  if (!partial || input.title !== undefined) {
    const title = cleanText(input.title, TITLE_MAX);
    if (!title) throw new CollectionError("Give the collection a title");
    out.title = title;
  }
  if (input.description !== undefined) out.description = cleanText(input.description, DESCRIPTION_MAX);
  if (input.ruleVendor !== undefined) out.ruleVendor = cleanText(input.ruleVendor, TITLE_MAX);
  if (input.productIds !== undefined) {
    if (!Array.isArray(input.productIds) || input.productIds.some((id) => typeof id !== "string")) {
      throw new CollectionError("productIds must be a list of product ids");
    }
    const unique = [...new Set(input.productIds as string[])];
    if (unique.length > MAX_MANUAL_PRODUCTS) {
      throw new CollectionError(`A collection can hold up to ${MAX_MANUAL_PRODUCTS} products`);
    }
    out.productIds = unique;
  }
  return out;
}
