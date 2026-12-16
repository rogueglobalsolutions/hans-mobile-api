import test from "node:test";
import assert from "node:assert/strict";
import {
  REVIEW_BODY_TOO_LONG,
  REVIEW_IMAGE_TOO_LARGE,
  REVIEW_RATING_REQUIRED,
  REVIEW_TOO_MANY_FILES,
  REVIEW_TOO_MANY_VIDEOS,
  REVIEW_VIDEO_TOO_LARGE,
  checkReviewInput,
  reviewerDisplayName,
} from "./productReviewRules";

const MB = 1024 * 1024;

test("a rating from 1 to 5 is required; text is optional and trimmed", () => {
  assert.deepEqual(checkReviewInput({ rating: "5", body: "  Great kit \r\n", media: [] }), { rating: 5, body: "Great kit" });
  assert.deepEqual(checkReviewInput({ rating: 1, body: undefined, media: [] }), { rating: 1, body: "" });
  for (const rating of [0, 6, 4.5, "", "abc", undefined]) {
    assert.throws(() => checkReviewInput({ rating, body: "", media: [] }), { message: REVIEW_RATING_REQUIRED });
  }
});

test("text over 2000 characters is refused", () => {
  assert.throws(() => checkReviewInput({ rating: 4, body: "x".repeat(2001), media: [] }), { message: REVIEW_BODY_TOO_LONG });
});

test("up to 6 files, of which up to 2 videos", () => {
  const img = { kind: "IMAGE" as const, sizeBytes: MB };
  const vid = { kind: "VIDEO" as const, sizeBytes: 20 * MB };
  assert.doesNotThrow(() => checkReviewInput({ rating: 5, body: "", media: [img, img, img, img, vid, vid] }));
  assert.throws(() => checkReviewInput({ rating: 5, body: "", media: Array(7).fill(img) }), { message: REVIEW_TOO_MANY_FILES });
  assert.throws(() => checkReviewInput({ rating: 5, body: "", media: [vid, vid, vid] }), { message: REVIEW_TOO_MANY_VIDEOS });
});

test("photos up to 10 MB, videos up to 50 MB", () => {
  assert.throws(() => checkReviewInput({ rating: 5, body: "", media: [{ kind: "IMAGE", sizeBytes: 10 * MB + 1 }] }), { message: REVIEW_IMAGE_TOO_LARGE });
  assert.throws(() => checkReviewInput({ rating: 5, body: "", media: [{ kind: "VIDEO", sizeBytes: 50 * MB + 1 }] }), { message: REVIEW_VIDEO_TOO_LARGE });
  assert.doesNotThrow(() => checkReviewInput({ rating: 5, body: "", media: [{ kind: "VIDEO", sizeBytes: 50 * MB }] }));
});

test("reviewer names show the first name and last initial only", () => {
  assert.equal(reviewerDisplayName("Maria Clara Santos"), "Maria S.");
  assert.equal(reviewerDisplayName("Cher"), "Cher");
  assert.equal(reviewerDisplayName("  "), "Verified buyer");
  assert.equal(reviewerDisplayName(null), "Verified buyer");
});
