import assert from "node:assert/strict";
import { AddressInfo } from "node:net";
import express from "express";
import test from "node:test";
import { limitByEmail, resetRateLimits } from "../middleware/rateLimit";
import { setUploadCacheHeaders } from "../middleware/secureUploads";

async function serverFor(limiter: express.RequestHandler, statusFor: (password: string) => number) {
  const app = express();
  app.use(express.json());
  app.post("/login", limiter, (req, res) => {
    res.status(statusFor(req.body.password)).json({ ok: true });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/login`;
  return {
    post: (body: unknown) => fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

const failuresLimiter = limitByEmail({ name: "t-fail", windowMs: 60_000, max: 3, count: "failures", message: "slow down" });
const allLimiter = limitByEmail({ name: "t-all", windowMs: 60_000, max: 2, count: "all", message: "slow down" });

test("failure limiter blocks an email after max failed attempts, per email and case-insensitively", async () => {
  resetRateLimits();
  const server = await serverFor(failuresLimiter, (password) => password === "right" ? 200 : 401);
  try {
    for (let i = 0; i < 3; i++) {
      assert.equal((await server.post({ email: "A@x.com", password: "wrong" })).status, 401);
    }
    const blocked = await server.post({ email: "a@x.com ", password: "right" });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.deepEqual(await blocked.json(), { success: false, message: "slow down" });
    // Another account is unaffected.
    assert.equal((await server.post({ email: "b@x.com", password: "right" })).status, 200);
  } finally { await server.close(); }
});

test("successful requests never count toward the failure limit", async () => {
  resetRateLimits();
  const server = await serverFor(failuresLimiter, () => 200);
  try {
    for (let i = 0; i < 6; i++) {
      assert.equal((await server.post({ email: "c@x.com", password: "right" })).status, 200);
    }
  } finally { await server.close(); }
});

test("server errors do not lock users out", async () => {
  resetRateLimits();
  const server = await serverFor(failuresLimiter, () => 500);
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await server.post({ email: "d@x.com", password: "x" })).status, 500);
    }
  } finally { await server.close(); }
});

test("all-requests limiter counts every request and skips bodies without an email", async () => {
  resetRateLimits();
  const server = await serverFor(allLimiter, () => 200);
  try {
    assert.equal((await server.post({ email: "e@x.com" })).status, 200);
    assert.equal((await server.post({ email: "e@x.com" })).status, 200);
    assert.equal((await server.post({ email: "e@x.com" })).status, 429);
    for (let i = 0; i < 4; i++) assert.equal((await server.post({})).status, 200);
  } finally { await server.close(); }
});

test("public uploads are cacheable; private uploads stay out of shared caches", () => {
  const headers: Record<string, string> = {};
  const res = { setHeader: (name: string, value: string) => { headers[name] = value; } } as unknown as express.Response;

  setUploadCacheHeaders(res, "/srv/app/uploads/product-images/123_a.jpg");
  assert.equal(headers["Cache-Control"], "public, max-age=604800");

  setUploadCacheHeaders(res, "/srv/app/uploads/verifications/123_id.jpg");
  assert.equal(headers["Cache-Control"], "private, no-cache");
});
