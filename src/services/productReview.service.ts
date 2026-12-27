import fs from "fs";
import path from "path";
import prisma from "../config/prisma";
import { REVIEW_IMAGE_EXTENSIONS, REVIEW_VIDEO_EXTENSIONS } from "../middleware/upload";
import {
  REVIEW_LIMITS,
  checkReviewInput,
  reviewerDisplayName,
  type ReviewStatus,
} from "./productReviewRules";

export { REVIEW_LIMITS, reviewerDisplayName };

export const REVIEW_PRODUCT_NOT_FOUND = "Product not found";
export const REVIEW_NOT_ELIGIBLE = "You can review a product after an order with it has been delivered";
export const REVIEW_ALREADY_EXISTS = "You already reviewed this product";
export const REVIEW_NOT_FOUND = "Review not found";

/** Paid orders that still count: refunded-in-part orders keep their units, cancelled ones do not. */
const SOLD_ORDER_FILTER = {
  paymentStatus: { in: ["PAID", "PARTIALLY_REFUNDED"] as ("PAID" | "PARTIALLY_REFUNDED")[] },
  status: { not: "CANCELLED" as const },
};

/** An order the customer has received: marked delivered by staff or by UPS tracking. */
function deliveredOrderFilter(userId: string, productId: string) {
  return {
    userId,
    status: { not: "CANCELLED" as const },
    OR: [{ status: "DELIVERED" as const }, { deliveryStatus: "DELIVERED" as const }],
    items: { some: { productId } },
  };
}

type ReviewWithRelations = {
  id: string;
  productId: string;
  rating: number;
  body: string;
  status: ReviewStatus;
  createdAt: Date;
  updatedAt: Date;
  moderatedAt?: Date | null;
  user: { fullName: string; practiceCity?: string | null; practiceState?: string | null } | null;
  media: { id: string; kind: string; filePath: string; mimeType: string; sortOrder: number }[];
  product?: { id: string; name: string } | null;
  order?: { orderNumber: string } | null;
};

function formatMedia(media: ReviewWithRelations["media"]) {
  return [...media]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((m) => ({ id: m.id, kind: m.kind === "VIDEO" ? "VIDEO" : "IMAGE", url: `/${m.filePath}`, mimeType: m.mimeType }));
}

function formatReview(review: ReviewWithRelations) {
  return {
    id: review.id,
    productId: review.productId,
    rating: review.rating,
    body: review.body,
    status: review.status,
    reviewerName: reviewerDisplayName(review.user?.fullName),
    createdAt: review.createdAt,
    media: formatMedia(review.media),
  };
}

const reviewInclude = {
  user: { select: { fullName: true } },
  media: { select: { id: true, kind: true, filePath: true, mimeType: true, sortOrder: true } },
} as const;

export async function getProductReviewSummary(productId: string) {
  const [ratings, sold] = await Promise.all([
    prisma.productReview.aggregate({
      where: { productId, status: "APPROVED" },
      _avg: { rating: true },
      _count: { _all: true },
    }),
    prisma.orderItem.aggregate({
      where: { productId, order: SOLD_ORDER_FILTER },
      _sum: { quantity: true },
    }),
  ]);
  const average = ratings._avg.rating;
  return {
    averageRating: average == null ? null : Math.round(average * 10) / 10,
    reviewCount: ratings._count._all,
    totalSold: sold._sum.quantity ?? 0,
  };
}

/** Approved reviews of a product, newest first, plus what the viewer may do. */
export async function getProductReviews(productId: string, viewerId: string, page = 1, limit = 10) {
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
  if (!product) throw new Error(REVIEW_PRODUCT_NOT_FOUND);
  const take = Math.min(Math.max(Math.floor(limit) || 10, 1), 50);
  const skip = (Math.max(Math.floor(page) || 1, 1) - 1) * take;

  const [summary, reviews, mine, deliveredOrder] = await Promise.all([
    getProductReviewSummary(productId),
    prisma.productReview.findMany({
      where: { productId, status: "APPROVED" },
      include: reviewInclude,
      orderBy: { createdAt: "desc" },
      skip,
      take: take + 1,
    }),
    prisma.productReview.findUnique({ where: { userId_productId: { userId: viewerId, productId } }, include: reviewInclude }),
    prisma.order.findFirst({ where: deliveredOrderFilter(viewerId, productId), select: { id: true } }),
  ]);

  return {
    summary,
    reviews: reviews.slice(0, take).map((r) => formatReview(r as ReviewWithRelations)),
    hasMore: reviews.length > take,
    mine: mine ? formatReview(mine as ReviewWithRelations) : null,
    canReview: !mine && !!deliveredOrder,
  };
}

/** The customer's own reviews (any status), so order pages can show "Reviewed" instead of "Write a review". */
export async function getMyReviews(userId: string) {
  const reviews = await prisma.productReview.findMany({
    where: { userId },
    select: { id: true, productId: true, rating: true, status: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  return reviews;
}

function removeUploadedFiles(files: Express.Multer.File[]) {
  for (const file of files) {
    fs.promises.unlink(file.path).catch(() => undefined);
  }
}

// The saved file's extension comes from the upload allow-list and its content was checked against
// it, so it is trusted over the client's file name and mime type.
const savedExt = (file: Express.Multer.File) => path.extname(file.path || file.originalname).toLowerCase();

function mediaKind(file: Express.Multer.File): "IMAGE" | "VIDEO" {
  const ext = savedExt(file);
  if (REVIEW_VIDEO_EXTENSIONS.includes(ext)) return "VIDEO";
  if (REVIEW_IMAGE_EXTENSIONS.includes(ext)) return "IMAGE";
  return file.mimetype.startsWith("video/") ? "VIDEO" : "IMAGE";
}

function mimeFor(file: Express.Multer.File, kind: "IMAGE" | "VIDEO") {
  const byExt: Record<string, string> = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".heic": "image/heic", ".heif": "image/heif", ".mp4": "video/mp4", ".m4v": "video/mp4",
    ".mov": "video/quicktime", ".webm": "video/webm",
  };
  return byExt[savedExt(file)] ?? (kind === "VIDEO" ? "video/mp4" : "image/jpeg");
}

export async function createProductReview(
  userId: string,
  productId: string,
  input: { rating?: unknown; body?: unknown },
  files: Express.Multer.File[] = [],
) {
  try {
    const media = files.map((file) => ({ file, kind: mediaKind(file) }));
    const checked = checkReviewInput({
      rating: input.rating,
      body: input.body,
      media: media.map(({ file, kind }) => ({ kind, sizeBytes: file.size })),
    });

    const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
    if (!product) throw new Error(REVIEW_PRODUCT_NOT_FOUND);
    const existing = await prisma.productReview.findUnique({
      where: { userId_productId: { userId, productId } },
      select: { id: true },
    });
    if (existing) throw new Error(REVIEW_ALREADY_EXISTS);
    const order = await prisma.order.findFirst({
      where: deliveredOrderFilter(userId, productId),
      orderBy: { deliveredAt: "desc" },
      select: { id: true },
    });
    if (!order) throw new Error(REVIEW_NOT_ELIGIBLE);

    const review = await prisma.productReview.create({
      data: {
        productId,
        userId,
        orderId: order.id,
        rating: checked.rating,
        body: checked.body,
        media: {
          create: media.map(({ file, kind }, index) => ({
            kind,
            filePath: `uploads/review-media/${file.filename}`,
            mimeType: mimeFor(file, kind),
            sizeBytes: file.size,
            sortOrder: index,
          })),
        },
      },
      include: reviewInclude,
    });
    return formatReview(review as ReviewWithRelations);
  } catch (error: any) {
    removeUploadedFiles(files);
    if (error?.code === "P2002") throw new Error(REVIEW_ALREADY_EXISTS);
    throw error;
  }
}

// ─── Admin ────────────────────────────────────────────────────────────────────

export async function getAdminReviews(params: { status?: string; page?: number; limit?: number; search?: string }) {
  const status = ["PENDING", "APPROVED", "HIDDEN"].includes(String(params.status)) ? (params.status as ReviewStatus) : undefined;
  const take = Math.min(Math.max(Math.floor(Number(params.limit)) || 20, 1), 100);
  const page = Math.max(Math.floor(Number(params.page)) || 1, 1);
  const search = String(params.search ?? "").trim().slice(0, 100);
  const where = {
    ...(status ? { status } : {}),
    ...(search
      ? {
          OR: [
            { body: { contains: search, mode: "insensitive" as const } },
            { product: { name: { contains: search, mode: "insensitive" as const } } },
            { user: { fullName: { contains: search, mode: "insensitive" as const } } },
            { user: { email: { contains: search, mode: "insensitive" as const } } },
          ],
        }
      : {}),
  };
  const [items, total, counts] = await Promise.all([
    prisma.productReview.findMany({
      where,
      include: {
        user: { select: { fullName: true, email: true } },
        product: { select: { id: true, name: true } },
        order: { select: { orderNumber: true } },
        media: reviewInclude.media,
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * take,
      take,
    }),
    prisma.productReview.count({ where }),
    prisma.productReview.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const countBy = (s: ReviewStatus) => counts.find((c) => c.status === s)?._count._all ?? 0;
  return {
    items: items.map((r) => ({
      ...formatReview(r as ReviewWithRelations),
      customerName: r.user?.fullName ?? "Deleted account",
      customerEmail: r.user?.email ?? null,
      productName: r.product?.name ?? "Deleted product",
      orderNumber: r.order?.orderNumber ?? null,
      moderatedAt: r.moderatedAt,
    })),
    total,
    page,
    limit: take,
    hasMore: page * take < total,
    counts: { PENDING: countBy("PENDING"), APPROVED: countBy("APPROVED"), HIDDEN: countBy("HIDDEN") },
  };
}

export async function moderateReview(reviewId: string, status: unknown, adminId: string) {
  if (status !== "APPROVED" && status !== "HIDDEN" && status !== "PENDING") {
    throw new Error("Choose Approved, Hidden or Pending");
  }
  const found = await prisma.productReview.findUnique({ where: { id: reviewId }, select: { id: true } });
  if (!found) throw new Error(REVIEW_NOT_FOUND);
  const review = await prisma.productReview.update({
    where: { id: reviewId },
    data: { status, moderatedAt: new Date(), moderatedById: adminId },
    include: reviewInclude,
  });
  return formatReview(review as ReviewWithRelations);
}

/** Deletes a review and its files for good. */
export async function deleteReview(reviewId: string) {
  const review = await prisma.productReview.findUnique({
    where: { id: reviewId },
    select: { id: true, media: { select: { filePath: true } } },
  });
  if (!review) throw new Error(REVIEW_NOT_FOUND);
  await prisma.productReview.delete({ where: { id: reviewId } });
  for (const m of review.media) {
    fs.promises.unlink(path.join(process.cwd(), m.filePath)).catch(() => undefined);
  }
}
