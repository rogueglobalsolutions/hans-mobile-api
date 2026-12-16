import { randomUUID } from "crypto";
import path from "path";
import prisma from "../config/prisma";
import { removeQuietly } from "../utils/removeQuietly";
import { formatProduct } from "./commerce.service";
import { CollectionError, parseCollectionInput, type CollectionInput } from "./collection.validation";

export { CollectionError, parseCollectionInput };

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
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
        logoUrl: collection.logoUrl,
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
    logoUrl: collection.logoUrl,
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
  const existing = await prisma.collection.findUnique({ where: { id }, select: { logoUrl: true } });
  const removed = await prisma.collection.deleteMany({ where: { id } });
  if (removed.count === 0) throw new CollectionError("Collection not found", 404);
  if (existing?.logoUrl) removeUpload(existing.logoUrl);
}

function removeUpload(relativePath: string) {
  const uploads = path.resolve(process.cwd(), "uploads");
  const target = path.resolve(process.cwd(), relativePath);
  if (target.startsWith(`${uploads}${path.sep}`)) removeQuietly(target);
}

/** Saves a new logo (already written to disk) and deletes the one it replaces. */
export async function setCollectionLogo(id: string, logoUrl: string | null) {
  const existing = await prisma.collection.findUnique({ where: { id }, select: { logoUrl: true } });
  if (!existing) throw new CollectionError("Collection not found", 404);
  await prisma.collection.update({ where: { id }, data: { logoUrl } });
  if (existing.logoUrl && existing.logoUrl !== logoUrl) removeUpload(existing.logoUrl);
  return getCollection(id);
}

/** Logos of automatic (vendor) collections, keyed by lower-case vendor, for the store's brand tiles. */
export async function brandLogos(): Promise<Map<string, string>> {
  const rows = await prisma.collection.findMany({
    where: { ruleVendor: { not: null }, logoUrl: { not: null } },
    select: { ruleVendor: true, logoUrl: true },
    orderBy: { updatedAt: "desc" },
  });
  const map = new Map<string, string>();
  for (const row of rows) {
    const key = row.ruleVendor!.trim().toLowerCase();
    if (!map.has(key)) map.set(key, row.logoUrl!);
  }
  return map;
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
