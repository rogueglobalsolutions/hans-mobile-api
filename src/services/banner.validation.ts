/**
 * Input checks and the "is it live" rule for banners. No database or Stripe imports, so the
 * unit tests load it in CI.
 */

import { minimumSize, planImageCrop, type CropPlan, type CropRule } from "./imageCrop";

export class BannerError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export type BannerPlacement = "store" | "app";

export interface BannerFields {
  title: string;
  subtitle: string | null;
  showTitle: boolean;
  imageUrl: string;
  linkUrl: string | null;
  linkLabel: string | null;
  showInStore: boolean;
  showInApp: boolean;
  isActive: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
}

/** Banner images are uploaded through the banner upload endpoint, which writes here. */
export const BANNER_IMAGE_PREFIX = "uploads/ads/";

/** Saved banners are 2:1, at most this wide. */
export const BANNER_MAX_WIDTH = 2400;
/** Below this width (after cropping to 2:1) a banner looks soft on a wide screen: allowed, with a note. */
export const BANNER_SHARP_WIDTH = 1000;
/** Below this width (after cropping to 2:1) the image is refused: it would look blurry everywhere. */
export const BANNER_MIN_WIDTH = 600;

export const BANNER_CROP: CropRule = {
  ratio: 2,
  maxWidth: BANNER_MAX_WIDTH,
  minWidth: BANNER_MIN_WIDTH,
  sharpWidth: BANNER_SHARP_WIDTH,
};

/**
 * Size to save an upright photo of `width` × `height` at: the largest 2:1 area it holds, capped at
 * BANNER_MAX_WIDTH, never enlarged. Throws a BannerError when that area is too small to use.
 */
export function planBannerCrop(width: number, height: number): CropPlan {
  const plan = planImageCrop(width, height, BANNER_CROP);
  if (!plan) {
    throw new BannerError(
      `This image is ${width} × ${height}px, too small for a banner. Use one at least ${minimumSize(BANNER_CROP)} (2400 × 1200 is best).`,
    );
  }
  return plan;
}

function text(value: unknown, field: string, max: number) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new BannerError(`${field} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new BannerError(`${field} must be ${max} characters or fewer`);
  return trimmed || null;
}

function flag(value: unknown, field: string) {
  if (typeof value !== "boolean") throw new BannerError(`${field} must be true or false`);
  return value;
}

function date(value: unknown, field: string) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new BannerError(`${field} must be a date`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new BannerError(`${field} must be a date`);
  return parsed;
}

/** A path inside the store ("/shop?brand=MINT") or a full https:// address. */
export function parseLink(value: unknown) {
  const link = text(value, "Link", 500);
  if (!link) return null;
  if (link.startsWith("/") && !link.startsWith("//")) return link;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new BannerError('Link must start with "/" (a store page) or "https://"');
  }
  if (url.protocol !== "https:") throw new BannerError('Link must start with "/" (a store page) or "https://"');
  return url.toString();
}

const DEFAULTS: Omit<BannerFields, "title" | "imageUrl"> = {
  subtitle: null,
  showTitle: true,
  linkUrl: null,
  linkLabel: null,
  showInStore: true,
  showInApp: true,
  isActive: true,
  startsAt: null,
  endsAt: null,
};

/**
 * Validates a full banner (create) or merges a partial change onto the current one (update),
 * then checks the result as a whole.
 */
export function parseBannerInput(input: Record<string, unknown>, current?: BannerFields): BannerFields {
  const next: BannerFields = current
    ? { ...current }
    : { ...DEFAULTS, title: "", imageUrl: "" };

  if (input.title !== undefined || !current) next.title = text(input.title, "Title", 120) ?? "";
  if (input.subtitle !== undefined) next.subtitle = text(input.subtitle, "Subtitle", 200);
  if (input.showTitle !== undefined) next.showTitle = flag(input.showTitle, "showTitle");
  if (input.imageUrl !== undefined || !current) next.imageUrl = text(input.imageUrl, "Image", 300) ?? "";
  if (input.linkUrl !== undefined) next.linkUrl = parseLink(input.linkUrl);
  if (input.linkLabel !== undefined) next.linkLabel = text(input.linkLabel, "Button text", 40);
  if (input.showInStore !== undefined) next.showInStore = flag(input.showInStore, "showInStore");
  if (input.showInApp !== undefined) next.showInApp = flag(input.showInApp, "showInApp");
  if (input.isActive !== undefined) next.isActive = flag(input.isActive, "isActive");
  if (input.startsAt !== undefined) next.startsAt = date(input.startsAt, "Start");
  if (input.endsAt !== undefined) next.endsAt = date(input.endsAt, "End");

  if (!next.title) throw new BannerError("Give the banner a title");
  if (!next.imageUrl) throw new BannerError("Upload a banner image");
  if (!next.imageUrl.startsWith(BANNER_IMAGE_PREFIX) || next.imageUrl.includes("..")) {
    throw new BannerError("Upload the image with the banner image upload");
  }
  if (!next.showInStore && !next.showInApp) throw new BannerError("Show the banner in the store, the app, or both");
  if (next.startsAt && next.endsAt && next.endsAt <= next.startsAt) {
    throw new BannerError("The end must be after the start");
  }
  if (next.linkLabel && !next.linkUrl) throw new BannerError("Button text needs a link");
  return next;
}

export type BannerState = "live" | "scheduled" | "ended" | "off";

export function bannerState(banner: Pick<BannerFields, "isActive" | "startsAt" | "endsAt">, now = new Date()): BannerState {
  if (!banner.isActive) return "off";
  if (banner.endsAt && banner.endsAt <= now) return "ended";
  if (banner.startsAt && banner.startsAt > now) return "scheduled";
  return "live";
}
