import fs from "fs";
import path from "path";
import { Request, Response } from "express";
import sharp from "sharp";
import * as banners from "../services/banner.service";
import { planBannerCrop } from "../services/banner.validation";
import { sanitizeError } from "../utils/errors";
import { removeQuietly } from "../utils/removeQuietly";

function fail(res: Response, err: unknown, operation: string) {
  if (err instanceof banners.BannerError) {
    res.status(err.status).json({ success: false, message: err.message });
    return;
  }
  res.status(500).json({ success: false, message: sanitizeError(err, operation) });
}

function handle(operation: string, run: (req: Request) => Promise<unknown>, status = 200) {
  return async (req: Request, res: Response) => {
    try {
      const data = await run(req);
      res.status(status).json({ success: true, data: data ?? null });
    } catch (err) {
      fail(res, err, operation);
    }
  };
}

const bodyOf = (req: Request) => (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

/** Public: the banners live now. `?placement=store` (default) or `?placement=app`. */
export const listLive = handle("listLiveBanners", (req) =>
  banners.getLiveBanners(req.query.placement === "app" ? "app" : "store"),
);

export const list = handle("listBanners", () => banners.listBanners());
export const create = handle("createBanner", (req) => banners.createBanner(bodyOf(req)), 201);
export const update = handle("updateBanner", (req) => banners.updateBanner(String(req.params.id), bodyOf(req)));
export const remove = handle("deleteBanner", (req) => banners.deleteBanner(String(req.params.id)));
export const reorder = handle("reorderBanners", (req) => banners.reorderBanners(bodyOf(req).ids));

/**
 * Takes one image, turns it upright, crops it to the banner shape (2:1, keeping the busiest part
 * of the photo), caps it at 2400px wide, and saves it as a JPEG next to the other ad images.
 * Returns the path to store on the banner, the saved size, and whether it was cropped or is on
 * the small side, so the admin can tell the person.
 */
export async function uploadImage(req: Request, res: Response) {
  const file = req.file;
  if (!file) {
    res.status(400).json({ success: false, message: "Choose an image to upload" });
    return;
  }
  const name = `banner_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
  const target = path.join(path.dirname(file.path), name);
  try {
    // Read the upload into memory: on Windows sharp keeps a file it opened by path locked, and the
    // temporary upload could then not be deleted.
    const input = fs.readFileSync(file.path);
    const meta = await sharp(input).metadata();
    // EXIF orientations 5–8 are rotated a quarter turn, so their upright width is the height.
    const turned = (meta.orientation ?? 1) >= 5;
    const width = (turned ? meta.height : meta.width) ?? 0;
    const height = (turned ? meta.width : meta.height) ?? 0;
    const plan = planBannerCrop(width, height);
    const saved = await sharp(input)
      .rotate()
      .resize({ width: plan.width, height: plan.height, fit: "cover", position: sharp.strategy.attention })
      .jpeg({ quality: 82, progressive: true, mozjpeg: true })
      .toFile(target);
    res.status(201).json({
      success: true,
      data: {
        imageUrl: `uploads/ads/${name}`,
        width: saved.width,
        height: saved.height,
        originalWidth: width,
        originalHeight: height,
        cropped: plan.cropped,
        soft: plan.soft,
      },
    });
  } catch (err) {
    removeQuietly(target);
    if (err instanceof banners.BannerError) {
      res.status(err.status).json({ success: false, message: err.message });
      return;
    }
    res.status(400).json({ success: false, message: sanitizeError(err, "uploadBannerImage") });
  } finally {
    removeQuietly(file.path);
  }
}
