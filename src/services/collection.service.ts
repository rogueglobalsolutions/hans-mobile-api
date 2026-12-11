import { randomUUID } from "crypto";
import prisma from "../config/prisma";
import { formatProduct } from "./commerce.service";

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

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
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

async function uniqueSlug(title: string, ignoreId?: string) {
  const base = slugify(title) || "collection";
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const slug = attempt === 0 ? base : `${base}-${attempt + 1}`;
    const taken = await prisma.collection.findUnique({ where: { slug }, select: { id: true } });
    if (!taken || taken.id === ignoreId) return slug;
  }
  return `${base}-${randomUUID().slice(0, 8)}`;
}

function describeRule(ruleVendor: string | null) {
  return ruleVendor ? `Vendor is ${ruleVendor}` : "Products picked by hand";
}

const firstImage = { images: { orderBy: { sortOrder: "asc" as const }, take: 1 } };

/** Every collection, largest first, with a product count and a cover photo. */
export async function listCollections() {
  const [collections, vendorCounts] = await Promise.all([
    prisma.collection.findMany({
      include: {
        _count: { select: { products: true } },
        products: { orderBy: { position: "asc" }, take: 1, include: { product: { include: firstImage } } },
      },
    }),
    prisma.product.groupBy({ by: ["vendor"], where: { vendor: { not: null } }, _count: { _all: true } }),
  ]);
  const countByVendor = new Map(vendorCounts.map((row) => [row.vendor, row._count._all]));

  const rows = await Promise.all(
    collections.map(async (collection) => {
      const cover = collection.ruleVendor
        ? await prisma.product.findFirst({
            where: { vendor: collection.ruleVendor },
            orderBy: { createdAt: "asc" },
            include: firstImage,
          })
        : collection.products[0]?.product ?? null;
      return {
        id: collection.id,
        title: collection.title,
        slug: collection.slug,
        description: collection.description,
        type: collection.ruleVendor ? ("automatic" as const) : ("manual" as const),
        ruleVendor: collection.ruleVendor,
        condition: describeRule(collection.ruleVendor),
        productCount: collection.ruleVendor
          ? countByVendor.get(collection.ruleVendor) ?? 0
          : collection._count.products,
        imageUrl: cover ? formatProduct(cover).imageUrl : null,
        updatedAt: collection.updatedAt,
      };
    }),
  );
  return rows.sort((a, b) => b.productCount - a.productCount || a.title.localeCompare(b.title));
}

function productRow(product: any) {
  const formatted = formatProduct(product);
  return {
    id: product.id as string,
    name: product.name as string,
    vendor: (product.vendor ?? null) as string | null,
    status: product.status as string,
    imageUrl: formatted.imageUrl as string | null,
  };
}

export async function getCollection(id: string) {
  const collection = await prisma.collection.findUnique({
    where: { id },
    include: {
      products: { orderBy: { position: "asc" }, include: { product: { include: firstImage } } },
    },
  });
  if (!collection) throw new CollectionError("Collection not found", 404);

  const products = collection.ruleVendor
    ? (
        await prisma.product.findMany({
          where: { vendor: collection.ruleVendor },
          orderBy: { name: "asc" },
          include: firstImage,
        })
      ).map(productRow)
    : collection.products.map((link) => productRow(link.product));

  return {
    id: collection.id,
    title: collection.title,
    slug: collection.slug,
    description: collection.description,
    type: collection.ruleVendor ? "automatic" : "manual",
    ruleVendor: collection.ruleVendor,
    condition: describeRule(collection.ruleVendor),
    productCount: products.length,
    products,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
  };
}

async function assertProductsExist(productIds: string[]) {
  if (productIds.length === 0) return;
  const found = await prisma.product.count({ where: { id: { in: productIds } } });
  if (found !== productIds.length) throw new CollectionError("Some of those products no longer exist");
}

async function assertVendorExists(vendor: string) {
  const match = await prisma.product.findFirst({ where: { vendor }, select: { id: true } });
  if (!match) throw new CollectionError(`No product has the vendor "${vendor}"`);
}

export async function createCollection(input: CollectionInput) {
  const data = parseCollectionInput(input, false);
  if (data.ruleVendor) await assertVendorExists(data.ruleVendor);
  const productIds = data.ruleVendor ? [] : data.productIds ?? [];
  await assertProductsExist(productIds);

  const collection = await prisma.collection.create({
    data: {
      title: data.title!,
      slug: await uniqueSlug(data.title!),
      description: data.description ?? null,
      ruleVendor: data.ruleVendor ?? null,
      products: { create: productIds.map((productId, position) => ({ productId, position })) },
    },
  });
  return getCollection(collection.id);
}

export async function updateCollection(id: string, input: CollectionInput) {
  const existing = await prisma.collection.findUnique({ where: { id } });
  if (!existing) throw new CollectionError("Collection not found", 404);
  const data = parseCollectionInput(input, true);
  if (data.ruleVendor) await assertVendorExists(data.ruleVendor);
  const ruleVendor = data.ruleVendor !== undefined ? data.ruleVendor : existing.ruleVendor;
  if (data.productIds) await assertProductsExist(data.productIds);

  await prisma.$transaction(async (tx) => {
    await tx.collection.update({
      where: { id },
      data: {
        ...(data.title !== undefined
          ? { title: data.title, slug: data.title === existing.title ? existing.slug : await uniqueSlug(data.title, id) }
          : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.ruleVendor !== undefined ? { ruleVendor: data.ruleVendor } : {}),
      },
    });
    // An automatic collection has no picked products; a manual one takes the list as given.
    if (ruleVendor) {
      await tx.collectionProduct.deleteMany({ where: { collectionId: id } });
    } else if (data.productIds) {
      await tx.collectionProduct.deleteMany({ where: { collectionId: id } });
      await tx.collectionProduct.createMany({
        data: data.productIds.map((productId, position) => ({ collectionId: id, productId, position })),
      });
    }
  });
  return getCollection(id);
}

export async function deleteCollection(id: string) {
  const removed = await prisma.collection.deleteMany({ where: { id } });
  if (removed.count === 0) throw new CollectionError("Collection not found", 404);
}

/** Vendors in use, for the automatic-rule picker. */
export async function listVendors() {
  const rows = await prisma.product.groupBy({
    by: ["vendor"],
    where: { vendor: { not: null } },
    _count: { _all: true },
    orderBy: { vendor: "asc" },
  });
  return rows
    .filter((row): row is typeof row & { vendor: string } => !!row.vendor?.trim())
    .map((row) => ({ vendor: row.vendor, productCount: row._count._all }));
}
