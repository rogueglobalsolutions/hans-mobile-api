import fs from "fs";
import path from "path";
import prisma from "../config/prisma";
import { clearStorefrontCache, getStorefront } from "./storefront.service";
import { brandSlot, HERO_SLOTS, STORE_HOME_IMAGE_PREFIX, StoreHomeError, type ParsedSlot } from "./storeHome.validation";

export { StoreHomeError };

/** The photos the admin picked, by slot. Used by the public storefront. */
export async function getStoreHomeImages(): Promise<Map<string, string>> {
  const rows = await prisma.storeHomeImage.findMany();
  return new Map(rows.map((row) => [row.slot, row.imageUrl]));
}

/**
 * For the admin page: each hero spot and each brand, with the picked photo (or null = the store's
 * built-in one). Brands also carry the photo the store uses when none is picked.
 */
export async function getStoreHomeSettings() {
  const [images, storefront] = await Promise.all([getStoreHomeImages(), getStorefront()]);
  return {
    hero: HERO_SLOTS.map((h) => ({ slot: h.slot, label: h.label, ratio: h.ratio, imageUrl: images.get(h.slot) ?? null })),
    brands: storefront.brands.map((brand) => {
      const slot = brandSlot(brand.name);
      return {
        slot,
        name: brand.name,
        productCount: brand.productCount,
        imageUrl: images.get(slot) ?? null,
        defaultImageUrl: brand.defaultImageUrl,
      };
    }),
  };
}

/** Points a slot at a newly uploaded photo; the photo it replaces is deleted. */
export async function setSlotImage(slot: ParsedSlot, imageUrl: string) {
  if (slot.kind === "brand") {
    const storefront = await getStorefront();
    if (!storefront.brands.some((brand) => brand.name === slot.brand)) {
      throw new StoreHomeError("That brand has no products in the store", 404);
    }
  }
  const previous = await prisma.storeHomeImage.findUnique({ where: { slot: slot.slot } });
  await prisma.storeHomeImage.upsert({
    where: { slot: slot.slot },
    create: { slot: slot.slot, imageUrl },
    update: { imageUrl },
  });
  clearStorefrontCache();
  if (previous && previous.imageUrl !== imageUrl) await removeStoreHomeImageIfUnused(previous.imageUrl);
  return getStoreHomeSettings();
}

/** Goes back to the store's built-in photo for a slot. */
export async function clearSlot(slot: ParsedSlot) {
  const previous = await prisma.storeHomeImage.findUnique({ where: { slot: slot.slot } });
  if (previous) {
    await prisma.storeHomeImage.delete({ where: { slot: slot.slot } });
    clearStorefrontCache();
    await removeStoreHomeImageIfUnused(previous.imageUrl);
  }
  return getStoreHomeSettings();
}

/** Deletes an uploaded store home photo once no slot points at it. */
export async function removeStoreHomeImageIfUnused(imageUrl: string) {
  if (!imageUrl.startsWith(STORE_HOME_IMAGE_PREFIX) || imageUrl.includes("..")) return;
  if ((await prisma.storeHomeImage.count({ where: { imageUrl } })) > 0) return;
  try {
    const filePath = path.join(process.cwd(), imageUrl);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (err) {
    console.error("Failed to delete store home image:", err);
  }
}
