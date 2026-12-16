import assert from "node:assert/strict";
import test from "node:test";
import jwt from "jsonwebtoken";
import {
  signCartRemindersOffToken,
  signResetToken,
  signToken,
  verifyCartRemindersOffToken,
  verifySessionToken,
  verifyToken,
} from "./jwt";

test("a sign-in token is accepted as a session", () => {
  const payload = verifySessionToken(signToken({ userId: "u1", email: "a@example.test" }));
  assert.equal(payload?.userId, "u1");
  assert.equal(payload?.email, "a@example.test");
});

test("a password-reset token is never a session, but still works for the reset", () => {
  const reset = signResetToken({ userId: "u1", purpose: "password-reset" });
  assert.equal(verifySessionToken(reset), null);
  assert.equal(verifyToken<{ purpose: string }>(reset)?.purpose, "password-reset");
});

test("the cart-reminder opt-out token is never a session", () => {
  const off = signCartRemindersOffToken("u1");
  assert.equal(verifySessionToken(off), null);
  assert.equal(verifyCartRemindersOffToken(off), "u1");
});

test("tokens without userId/email, with another purpose, or forged are refused", () => {
  const secret = process.env.JWT_SECRET || "supersecretkey";
  assert.equal(verifySessionToken(jwt.sign({ email: "a@example.test" }, secret)), null);
  assert.equal(verifySessionToken(jwt.sign({ userId: "u1" }, secret)), null);
  assert.equal(verifySessionToken(jwt.sign({ userId: "u1", email: "a@example.test", purpose: "x" }, secret)), null);
  assert.equal(verifySessionToken(jwt.sign({ userId: "u1", email: "a@example.test" }, "wrong-secret")), null);
  assert.equal(verifySessionToken("not-a-token"), null);
});
