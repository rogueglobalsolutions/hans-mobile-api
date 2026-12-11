/**
 * Size planning for admin photo uploads that are cropped to a fixed shape (banners, store home
 * photos). Pure: no sharp, database or Stripe imports, so unit tests load it in CI.
 */

export interface CropRule {
  /** Width ÷ height of the saved image, e.g. 2 for 2:1. */
  ratio: number;
  /** Saved images are at most this wide. */
  maxWidth: number;
  /** Narrower than this (after cropping) the photo is refused. */
  minWidth: number;
  /** Narrower than this (after cropping) the photo is kept but flagged as soft. */
  sharpWidth: number;
}

export interface CropPlan {
  width: number;
  height: number;
  /** Part of the photo was cut off to fit the shape. */
  cropped: boolean;
  /** Narrower than the rule's sharpWidth: may look soft on large screens. */
  soft: boolean;
}

/**
 * The largest area of the rule's shape an upright `width` × `height` photo holds, capped at
 * maxWidth and never enlarged. Null when that area is narrower than minWidth.
 */
export function planImageCrop(width: number, height: number, rule: CropRule): CropPlan | null {
  const fitWidth = Math.min(width, Math.floor(height * rule.ratio));
  if (!Number.isFinite(fitWidth) || fitWidth < rule.minWidth) return null;
  const outWidth = Math.min(fitWidth, rule.maxWidth);
  return {
    width: outWidth,
    height: Math.round(outWidth / rule.ratio),
    cropped: height > 0 && Math.abs(width / height - rule.ratio) > 0.02 * rule.ratio,
    soft: fitWidth < rule.sharpWidth,
  };
}

/** "600 × 300px", the smallest size a rule accepts. */
export function minimumSize(rule: CropRule): string {
  return `${rule.minWidth} × ${Math.round(rule.minWidth / rule.ratio)}px`;
}
