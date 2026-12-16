import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  LOGIN_CODE_EXPIRED,
  LOGIN_CODE_INVALID,
  LOGIN_CODE_LOCKED,
  LOGIN_CODE_MAX_ATTEMPTS,
  LOGIN_CODE_TTL_MS,
  consumeLoginChallenge,
  createLoginChallenge,
  maskEmail,
  resetLoginChallenges,
} from "./loginChallenge";

beforeEach(() => resetLoginChallenges());

function wrongCode(code: string) {
  return code === "000000" ? "111111" : "000000";
}

test("a 6-digit code unlocks the challenge once", () => {
  const { challengeId, code } = createLoginChallenge("user-1", 1_000);
  assert.match(code, /^\d{6}$/);
  assert.equal(consumeLoginChallenge(challengeId, code, 2_000), "user-1");
  assert.throws(() => consumeLoginChallenge(challengeId, code, 3_000), { message: LOGIN_CODE_EXPIRED });
});

test("spaces in the typed code are ignored", () => {
  const { challengeId, code } = createLoginChallenge("user-1", 1_000);
  assert.equal(consumeLoginChallenge(challengeId, ` ${code.slice(0, 3)} ${code.slice(3)} `, 2_000), "user-1");
});

test("a wrong code keeps the challenge until the attempt limit", () => {
  const { challengeId, code } = createLoginChallenge("user-1", 1_000);
  for (let i = 1; i < LOGIN_CODE_MAX_ATTEMPTS; i++) {
    assert.throws(() => consumeLoginChallenge(challengeId, wrongCode(code), 2_000), { message: LOGIN_CODE_INVALID });
  }
  assert.throws(() => consumeLoginChallenge(challengeId, wrongCode(code), 2_000), { message: LOGIN_CODE_LOCKED });
  // Even the right code no longer works once locked.
  assert.throws(() => consumeLoginChallenge(challengeId, code, 2_000), { message: LOGIN_CODE_EXPIRED });
});

test("the code expires after its lifetime", () => {
  const { challengeId, code } = createLoginChallenge("user-1", 1_000);
  assert.throws(() => consumeLoginChallenge(challengeId, code, 1_000 + LOGIN_CODE_TTL_MS), { message: LOGIN_CODE_EXPIRED });
});

test("a new sign-in replaces the earlier code for the same user only", () => {
  const first = createLoginChallenge("user-1", 1_000);
  const other = createLoginChallenge("user-2", 1_000);
  const second = createLoginChallenge("user-1", 1_500);
  assert.throws(() => consumeLoginChallenge(first.challengeId, first.code, 2_000), { message: LOGIN_CODE_EXPIRED });
  assert.equal(consumeLoginChallenge(second.challengeId, second.code, 2_000), "user-1");
  assert.equal(consumeLoginChallenge(other.challengeId, other.code, 2_000), "user-2");
});

test("unknown challenges and non-numeric codes are refused", () => {
  assert.throws(() => consumeLoginChallenge(crypto.randomBytes(24).toString("base64url"), "123456"), { message: LOGIN_CODE_EXPIRED });
  const { challengeId } = createLoginChallenge("user-1", 1_000);
  assert.throws(() => consumeLoginChallenge(challengeId, "12345a", 2_000), { message: LOGIN_CODE_INVALID });
});

test("maskEmail shows only the start of the name", () => {
  assert.equal(maskEmail("contact.rogueglobalsolutions@gmail.com"), "co***@gmail.com");
  assert.equal(maskEmail("a@b.co"), "a***@b.co");
  assert.equal(maskEmail("broken"), "***");
});
