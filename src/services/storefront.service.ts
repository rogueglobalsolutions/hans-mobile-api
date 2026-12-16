import prisma from "../config/prisma";
import { formatProduct } from "./commerce.service";
import { CommercePaymentStatus, ProductStatus } from "../generated/prisma/enums";
import { brandSlot, HERO_SLOTS } from "./storeHome.validation";
import { brandLogos } from "./collection.service";

/**
 * Public data for the web store's pages, readable without signing in.
 *
 * Prices are deliberately left out: they show only to signed-in customers, who read them from
 * the authenticated `/api/products` endpoint. "On sale" is a real compare-at price above the
 * price, and best sellers come from paid orders, so nothing here is invented.
 */

const BEST_SELLER_DAYS = 90;
const CACHE_MS = 60 * 1000;

export interface StorefrontProduct {
  id: string;
  name: string;
  description: string | null;
  brand: string | null;
  imageUrl: string | null;
  images: string[];
  fdaCleared: boolean;
  variantCount: number;
  variants: string[];
  inStock: boolean;
  onSale: boolean;
  discountPercent: number | null;
  createdAt: Date;
}

export interface StorefrontBrand {
  name: string;
  productCount: number;
  /** The photo picked in the admin (Store home), else the first product's photo. */
  imageUrl: string | null;
  /** The first product's photo. */
  defaultImageUrl: string | null;
  /** Logo uploaded on the brand's collection (admin, Collections), for the round brand tiles. */
  logoUrl: string | null;
}

export interface Storefront {
  products: StorefrontProduct[];
  brands: StorefrontBrand[];
  bestSellerIds: string[];
  onSaleIds: string[];
  /** The hero's three photos picked in the admin; null = the store's built-in photo. */
  heroImages: (string | null)[];
}

function toStorefrontProduct(product: any): StorefrontProduct {
  const formatted = formatProduct(product);
  const price = product.priceCents as number | null;
  const compareAt = product.compareAtPriceCents as number | null;
  const onSale = price != null && compareAt != null && compareAt > price;
  const images = [
    formatted.imageUrl,
    ...(product.images ?? []).map((image: any) => image.url as string | null),
  ].filter((url, index, all): url is string => !!url && all.indexOf(url) === index);

  return {
    id: formatted.id,
    name: formatted.name,
    description: formatted.description ?? null,
    brand: formatted.vendor ?? formatted.category ?? null,
    imageUrl: formatted.imageUrl ?? null,
    images,
    fdaCleared: !!formatted.fda_cleared,
    variantCount: formatted.variants.length,
    variants: formatted.variants.map((variant: any) => variant.label).filter(Boolean),
    inStock: (product.stockQty ?? 0) > 0,
    onSale,
    discountPercent: onSale ? Math.round((1 - price! / compareAt!) * 100) : null,
    createdAt: product.createdAt,
  };
}

async function loadStorefront(): Promise<Storefront> {
  const rows = await prisma.product.findMany({
    where: { status: ProductStatus.ACTIVE },
    orderBy: [{ createdAt: "desc" }, { name: "asc" }],
    include: {
      variants: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      images: { orderBy: { sortOrder: "asc" } },
    },
  });
  const products = rows.map(toStorefrontProduct);

  const picked = new Map((await prisma.storeHomeImage.findMany()).map((row) => [row.slot, row.imageUrl]));
  const logos = await brandLogos();

  const brandMap = new Map<string, StorefrontBrand>();
  for (const product of products) {
    if (!product.brand) continue;
    const brand = brandMap.get(product.brand) ?? {
      name: product.brand,
      productCount: 0,
      imageUrl: null,
      defaultImageUrl: null,
      logoUrl: logos.get(product.brand.trim().toLowerCase()) ?? null,
    };
    brand.productCount += 1;
    brand.defaultImageUrl ??= product.imageUrl;
    brandMap.set(product.brand, brand);
  }
  for (const brand of brandMap.values()) {
    brand.imageUrl = picked.get(brandSlot(brand.name)) ?? brand.defaultImageUrl;
  }

  const since = new Date(Date.now() - BEST_SELLER_DAYS * 24 * 60 * 60 * 1000);
  const sold = await prisma.orderItem.groupBy({
    by: ["productId"],
    where: {
      productId: { not: null },
      order: {
        paymentStatus: { in: [CommercePaymentStatus.PAID, CommercePaymentStatus.PARTIALLY_REFUNDED] },
        createdAt: { gte: since },
      },
    },
    _sum: { quantity: true },
  });
  const activeIds = new Set(products.map((product) => product.id));
  const bestSellerIds = sold
    .filter((row) => row.productId && activeIds.has(row.productId) && (row._sum.quantity ?? 0) > 0)
    .sort((a, b) => (b._sum.quantity ?? 0) - (a._sum.quantity ?? 0))
    .slice(0, 8)
    .map((row) => row.productId as string);

  return {
    products,
    brands: [...brandMap.values()].sort((a, b) => b.productCount - a.productCount),
    bestSellerIds,
    onSaleIds: products.filter((product) => product.onSale).map((product) => product.id),
    heroImages: HERO_SLOTS.map((hero) => picked.get(hero.slot) ?? null),
  };
}

/** Drops the cached storefront so an admin change shows on the next page load. */
export function clearStorefrontCache() {
  cached = null;
}

let cached: { at: number; data: Promise<Storefront> } | null = null;

/** Cached for a minute: the store home page is public and can be hit often. */
export function getStorefront(): Promise<Storefront> {
  if (!cached || Date.now() - cached.at > CACHE_MS) {
    const data = loadStorefront();
    cached = { at: Date.now(), data };
    data.catch(() => {
      if (cached?.data === data) cached = null;
    });
  }
  return cached.data;
}
