import fs from "fs";
import path from "path";
import prisma from "../config/prisma";
import {
  BANNER_IMAGE_PREFIX,
  BannerError,
  bannerState,
  parseBannerInput,
  type BannerFields,
  type BannerPlacement,
} from "./banner.validation";

export { BannerError };

const MAX_BANNERS = 50;

function format(banner: BannerFields & { id: string; sortOrder: number; createdAt: Date; updatedAt: Date }, now = new Date()) {
  return {
    id: banner.id,
    title: banner.title,
    subtitle: banner.subtitle,
    showTitle: banner.showTitle,
    imageUrl: banner.imageUrl,
    linkUrl: banner.linkUrl,
    linkLabel: banner.linkLabel,
    showInStore: banner.showInStore,
    showInApp: banner.showInApp,
    isActive: banner.isActive,
    startsAt: banner.startsAt,
    endsAt: banner.endsAt,
    sortOrder: banner.sortOrder,
    state: bannerState(banner, now),
    createdAt: banner.createdAt,
    updatedAt: banner.updatedAt,
  };
}

/** Every banner, in display order, for the admin. */
export async function listBanners() {
  const banners = await prisma.banner.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
  const now = new Date();
  return banners.map((banner) => format(banner, now));
}

/** What the store or the app shows right now, in display order. Public. */
export async function getLiveBanners(placement: BannerPlacement) {
  const now = new Date();
  const banners = await prisma.banner.findMany({
    where: {
      isActive: true,
      ...(placement === "store" ? { showInStore: true } : { showInApp: true }),
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
      ],
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    take: 10,
  });
  return banners.map((banner) => ({
    id: banner.id,
    title: banner.title,
    subtitle: banner.subtitle,
    showTitle: banner.showTitle,
    imageUrl: banner.imageUrl,
    linkUrl: banner.linkUrl,
    linkLabel: banner.linkLabel,
  }));
}

export async function createBanner(input: Record<string, unknown>) {
  const data = parseBannerInput(input);
  if ((await prisma.banner.count()) >= MAX_BANNERS) {
    throw new BannerError(`Keep it to ${MAX_BANNERS} banners; delete old ones first`);
  }
  const last = await prisma.banner.aggregate({ _max: { sortOrder: true } });
  const banner = await prisma.banner.create({
    data: { ...data, sortOrder: (last._max.sortOrder ?? -1) + 1 },
  });
  return format(banner);
}

export async function updateBanner(id: string, input: Record<string, unknown>) {
  const current = await prisma.banner.findUnique({ where: { id } });
  if (!current) throw new BannerError("Banner not found", 404);
  const data = parseBannerInput(input, current);
  const banner = await prisma.banner.update({ where: { id }, data });
  if (current.imageUrl !== banner.imageUrl) await removeImageIfUnused(current.imageUrl);
  return format(banner);
}

export async function deleteBanner(id: string) {
  const current = await prisma.banner.findUnique({ where: { id } });
  if (!current) throw new BannerError("Banner not found", 404);
  await prisma.banner.delete({ where: { id } });
  await removeImageIfUnused(current.imageUrl);
}

/** Saves the order the admin arranged: ids first to last. Every banner must be listed once. */
export async function reorderBanners(ids: unknown) {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
    throw new BannerError("ids must be a list of banner ids");
  }
  const existing = await prisma.banner.findMany({ select: { id: true } });
  const known = new Set(existing.map((b) => b.id));
  if (new Set(ids).size !== ids.length || ids.length !== known.size || ids.some((id) => !known.has(id))) {
    throw new BannerError("The banner list changed. Reload the page and try again.", 409);
  }
  await prisma.$transaction(
    (ids as string[]).map((id, sortOrder) => prisma.banner.update({ where: { id }, data: { sortOrder } })),
  );
  return listBanners();
}

/** Deletes an uploaded banner image once no banner or pop-up ad slide points at it. */
async function removeImageIfUnused(imageUrl: string) {
  if (!imageUrl.startsWith(BANNER_IMAGE_PREFIX) || imageUrl.includes("..")) return;
  const [banners, slides, homePhotos] = await Promise.all([
    prisma.banner.count({ where: { imageUrl } }),
    prisma.adSlide.count({ where: { imageUrl } }),
    prisma.storeHomeImage.count({ where: { imageUrl } }),
  ]);
  if (banners + slides + homePhotos > 0) return;
  try {
    const filePath = path.join(process.cwd(), imageUrl);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (err) {
    console.error("Failed to delete banner image:", err);
  }
}
