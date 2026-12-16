// Pure checks for product reviews, kept apart from the database code so they can be unit tested.

export type ReviewStatus = "PENDING" | "APPROVED" | "HIDDEN";

export const REVIEW_LIMITS = {
  bodyMax: 2000,
  files: 6,
  videos: 2,
  imageBytes: 10 * 1024 * 1024,
  videoBytes: 50 * 1024 * 1024,
} as const;

export const REVIEW_RATING_REQUIRED = "Choose a rating from 1 to 5 stars";
export const REVIEW_BODY_TOO_LONG = `Keep the review to ${REVIEW_LIMITS.bodyMax} characters or fewer`;
export const REVIEW_TOO_MANY_FILES = `Add up to ${REVIEW_LIMITS.files} photos or videos`;
export const REVIEW_TOO_MANY_VIDEOS = `Add up to ${REVIEW_LIMITS.videos} videos`;
export const REVIEW_IMAGE_TOO_LARGE = "Each photo must be 10 MB or smaller";
export const REVIEW_VIDEO_TOO_LARGE = "Each video must be 50 MB or smaller";

export function checkReviewInput(input: {
  rating: unknown;
  body: unknown;
  media: { kind: "IMAGE" | "VIDEO"; sizeBytes: number }[];
}) {
  const rating = Number(input.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error(REVIEW_RATING_REQUIRED);
  const body = typeof input.body === "string" ? input.body.replace(/\r\n/g, "\n").trim() : "";
  if (body.length > REVIEW_LIMITS.bodyMax) throw new Error(REVIEW_BODY_TOO_LONG);
  if (input.media.length > REVIEW_LIMITS.files) throw new Error(REVIEW_TOO_MANY_FILES);
  if (input.media.filter((m) => m.kind === "VIDEO").length > REVIEW_LIMITS.videos) throw new Error(REVIEW_TOO_MANY_VIDEOS);
  for (const m of input.media) {
    if (m.kind === "IMAGE" && m.sizeBytes > REVIEW_LIMITS.imageBytes) throw new Error(REVIEW_IMAGE_TOO_LARGE);
    if (m.kind === "VIDEO" && m.sizeBytes > REVIEW_LIMITS.videoBytes) throw new Error(REVIEW_VIDEO_TOO_LARGE);
  }
  return { rating, body };
}

/** "Maria Santos" → "Maria S.": enough to feel real without showing a customer's full name. */
export function reviewerDisplayName(fullName: string | null | undefined) {
  const parts = String(fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Verified buyer";
  const first = parts[0];
  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  return last ? `${first} ${last[0].toUpperCase()}.` : first;
}
