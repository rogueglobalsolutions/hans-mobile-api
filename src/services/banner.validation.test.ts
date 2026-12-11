import assert from "node:assert/strict";
import test from "node:test";
import { BannerError, bannerState, parseBannerInput, parseLink, planBannerCrop } from "./banner.validation";

const base = { title: " Spring sale ", imageUrl: "uploads/ads/banner_1.jpg" };

test("a new banner needs a title and an uploaded image, and gets defaults", () => {
  assert.throws(() => parseBannerInput({ imageUrl: base.imageUrl }), BannerError);
  assert.throws(() => parseBannerInput({ title: "x" }), BannerError);
  assert.throws(() => parseBannerInput({ title: "x", imageUrl: "https://evil.example/x.jpg" }), BannerError);
  assert.throws(() => parseBannerInput({ title: "x", imageUrl: "uploads/ads/../verifications/id.jpg" }), BannerError);
  const banner = parseBannerInput(base);
  assert.equal(banner.title, "Spring sale");
  assert.equal(banner.showInStore, true);
  assert.equal(banner.showInApp, true);
  assert.equal(banner.isActive, true);
});

test("links are store paths or https only; button text needs a link", () => {
  assert.equal(parseLink("/shop?brand=MINT"), "/shop?brand=MINT");
  assert.equal(parseLink("https://hansbiomed.com/news"), "https://hansbiomed.com/news");
  assert.equal(parseLink(" "), null);
  assert.throws(() => parseLink("//evil.example"), BannerError);
  assert.throws(() => parseLink("http://insecure.example"), BannerError);
  assert.throws(() => parseLink("javascript:alert(1)"), BannerError);
  assert.throws(() => parseBannerInput({ ...base, linkLabel: "Shop now" }), BannerError);
});

test("updates merge onto the current banner and are checked as a whole", () => {
  const current = parseBannerInput(base);
  assert.throws(() => parseBannerInput({ showInStore: false, showInApp: false }, current), BannerError);
  assert.throws(
    () => parseBannerInput({ startsAt: "2027-02-01T00:00:00Z", endsAt: "2027-01-01T00:00:00Z" }, current),
    BannerError,
  );
  const next = parseBannerInput({ showInApp: false, subtitle: "" }, current);
  assert.equal(next.showInApp, false);
  assert.equal(next.subtitle, null);
  assert.equal(next.title, "Spring sale");
});

test("state follows the on switch and the dates", () => {
  const now = new Date("2026-12-11T12:00:00Z");
  const on = { isActive: true, startsAt: null, endsAt: null };
  assert.equal(bannerState(on, now), "live");
  assert.equal(bannerState({ ...on, isActive: false }, now), "off");
  assert.equal(bannerState({ ...on, startsAt: new Date("2026-12-12T00:00:00Z") }, now), "scheduled");
  assert.equal(bannerState({ ...on, endsAt: new Date("2026-12-11T12:00:00Z") }, now), "ended");
});

test("uploads are cropped to 2:1, capped at 2400px, never enlarged; tiny ones are refused", () => {
  assert.deepEqual(planBannerCrop(2400, 1200), { width: 2400, height: 1200, cropped: false, soft: false });
  assert.deepEqual(planBannerCrop(4000, 3000), { width: 2400, height: 1200, cropped: true, soft: false });
  // 858 px wide photo: kept at its own size, cropped to 2:1, flagged as soft.
  assert.deepEqual(planBannerCrop(858, 600), { width: 858, height: 429, cropped: true, soft: true });
  // A very wide strip is limited by its height.
  assert.deepEqual(planBannerCrop(3000, 400), { width: 800, height: 400, cropped: true, soft: true });
  // A portrait phone photo is cropped to its middle band.
  assert.deepEqual(planBannerCrop(1080, 1920), { width: 1080, height: 540, cropped: true, soft: false });
  assert.throws(() => planBannerCrop(500, 400), BannerError);
  assert.throws(() => planBannerCrop(2000, 250), BannerError);
  assert.throws(() => planBannerCrop(0, 0), BannerError);
});