/**
 * Slots for the web store home photos the admin can replace, and the shape each is cropped to.
 * No database or Stripe imports, so unit tests load it in CI.
 */
import { minimumSize, planImageCrop, type CropPlan, type CropRule } from "./imageCrop";

export class StoreHomeError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** Uploaded store home photos are saved here (same folder as banners, served at /uploads/ads). */
export const STORE_HOME_IMAGE_PREFIX = "uploads/ads/home_";

/** The hero's three stacked photos, in the order the store draws them, with their frame shapes. */
export const HERO_SLOTS = [
  { slot: "hero-1", label: "Large photo (left)", ratio: 4 / 3 },
  { slot: "hero-2", label: "Square photo (top right)", ratio: 1 },
  { slot: "hero-3", label: "Small photo (bottom right)", ratio: 4 / 3 },
] as const;

export type HeroSlot = (typeof HERO_SLOTS)[number]["slot"];

const BRAND_PREFIX = "brand:";
const BRAND_NAME_MAX = 80;

const HERO_RULE = { maxWidth: 1600, minWidth: 500, sharpWidth: 900 };
/** Brand photos fill a card half and a round tile, so they are square. */
const BRAND_RULE: CropRule = { ratio: 1, maxWidth: 1200, minWidth: 400, sharpWidth: 700 };

export interface ParsedSlot {
  slot: string;
  kind: "hero" | "brand";
  /** The brand's name for a brand slot. */
  brand: string | null;
  rule: CropRule;
}

export function brandSlot(name: string) {
  return `${BRAND_PREFIX}${name}`;
}

/** Checks a slot name from the URL and returns the shape its photo is cropped to. */
export function parseSlot(raw: unknown): ParsedSlot {
  const slot = typeof raw === "string" ? raw.trim() : "";
  const hero = HERO_SLOTS.find((h) => h.slot === slot);
  if (hero) return { slot, kind: "hero", brand: null, rule: { ratio: hero.ratio, ...HERO_RULE } };
  if (slot.startsWith(BRAND_PREFIX)) {
    const brand = slot.slice(BRAND_PREFIX.length);
    // eslint-disable-next-line no-control-regex
    if (brand && brand.length <= BRAND_NAME_MAX && brand.trim() === brand && !/[\u0000-\u001f]/.test(brand)) {
      return { slot, kind: "brand", brand, rule: BRAND_RULE };
    }
  }
  throw new StoreHomeError("Unknown photo spot", 404);
}

/** Size to save the photo at for this slot. Throws a StoreHomeError when it is too small. */
export function planSlotCrop(slot: ParsedSlot, width: number, height: number): CropPlan {
  const plan = planImageCrop(width, height, slot.rule);
  if (!plan) {
    throw new StoreHomeError(
      `This image is ${width} × ${height}px, too small for this spot. Use one at least ${minimumSize(slot.rule)}.`,
    );
  }
  return plan;
}
