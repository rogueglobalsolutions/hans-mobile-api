import fs from "fs";
import path from "path";
import { Request, Response } from "express";
import sharp from "sharp";
import * as storeHome from "../services/storeHome.service";
import { parseSlot, planSlotCrop, StoreHomeError } from "../services/storeHome.validation";
import { sanitizeError } from "../utils/errors";
import { removeQuietly } from "../utils/removeQuietly";

function fail(res: Response, err: unknown, operation: string) {
  if (err instanceof StoreHomeError) {
    res.status(err.status).json({ success: false, message: err.message });
    return;
  }
  res.status(500).json({ success: false, message: sanitizeError(err, operation) });
}

/** Admin: the hero spots and brands, with the photos picked for them. */
export async function getSettings(_req: Request, res: Response) {
  try {
    res.json({ success: true, data: await storeHome.getStoreHomeSettings() });
  } catch (err) {
    fail(res, err, "getStoreHomeSettings");
  }
}

/**
 * Admin: replaces the photo in one spot. The photo is turned upright, cropped to the spot's shape
 * (keeping the busiest part), capped in size and saved as a JPEG. The reply says whether it was
 * cropped or is on the small side, so the admin can tell the person.
 */
export async function uploadSlotImage(req: Request, res: Response) {
  const file = req.file;
  let target: string | null = null;
  try {
    const slot = parseSlot(req.params.slot);
    if (!file) throw new StoreHomeError("Choose an image to upload");
    // Read the upload into memory: on Windows sharp keeps a file it opened by path locked, and the
    // temporary upload could then not be deleted.
    const input = fs.readFileSync(file.path);
    const meta = await sharp(input).metadata();
    // EXIF orientations 5–8 are rotated a quarter turn, so their upright width is the height.
    const turned = (meta.orientation ?? 1) >= 5;
    const width = (turned ? meta.height : meta.width) ?? 0;
    const height = (turned ? meta.width : meta.height) ?? 0;
    const plan = planSlotCrop(slot, width, height);
    const name = `home_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
    target = path.join(path.dirname(file.path), name);
    const saved = await sharp(input)
      .rotate()
      .resize({ width: plan.width, height: plan.height, fit: "cover", position: sharp.strategy.attention })
      .jpeg({ quality: 84, progressive: true, mozjpeg: true })
      .toFile(target);
    const settings = await storeHome.setSlotImage(slot, `uploads/ads/${name}`);
    target = null; // saved and in use: keep it
    res.status(201).json({
      success: true,
      data: { settings, upload: { width: saved.width, height: saved.height, cropped: plan.cropped, soft: plan.soft } },
    });
  } catch (err) {
    if (target) removeQuietly(target);
    if (err instanceof StoreHomeError) fail(res, err, "uploadStoreHomeImage");
    else res.status(400).json({ success: false, message: sanitizeError(err, "uploadStoreHomeImage") });
  } finally {
    if (file) removeQuietly(file.path);
  }
}

/** Admin: goes back to the store's built-in photo for one spot. */
export async function resetSlot(req: Request, res: Response) {
  try {
    res.json({ success: true, data: await storeHome.clearSlot(parseSlot(req.params.slot)) });
  } catch (err) {
    fail(res, err, "resetStoreHomeImage");
  }
}
