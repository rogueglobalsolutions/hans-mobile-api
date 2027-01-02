import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { AdminAccessError, hashInviteToken, isInviteDomainAllowed, parseInvite } from "./adminAccess.service";
import {
  LOGIN_CODE_EXPIRED,
  consumeLoginChallenge,
  createLoginChallenge,
  resetLoginChallenges,
} from "./loginChallenge";

beforeEach(() => resetLoginChallenges());

test("an invite needs a name and a valid email, saved lowercased", () => {
  assert.deepEqual(parseInvite({ fullName: " Ana Cruz ", email: " Ana@Example.TEST " }), {
    kind: "invite",
    fullName: "Ana Cruz",
    email: "ana@example.test",
  });
  assert.throws(() => parseInvite({ fullName: " ", email: "ana@example.test" }), AdminAccessError);
  assert.throws(() => parseInvite({ fullName: "Ana", email: "ana" }), AdminAccessError);
  assert.throws(() => parseInvite({ fullName: "Ana", email: { equals: "x" } }), AdminAccessError);
});

test("the domain list limits invites only when it is set", () => {
  assert.equal(isInviteDomainAllowed("a@anything.test", ""), true);
  assert.equal(isInviteDomainAllowed("a@company.test", "company.test, @other.test"), true);
  assert.equal(isInviteDomainAllowed("a@other.test", "company.test, @other.test"), true);
  assert.equal(isInviteDomainAllowed("a@sub.company.test", "company.test"), false);
  assert.equal(isInviteDomainAllowed("a@company.test.evil.test", "company.test"), false);
});

test("only a hash of the invite token is stored", () => {
  assert.match(hashInviteToken("token"), /^[0-9a-f]{64}$/);
  assert.notEqual(hashInviteToken("token"), hashInviteToken("token2"));
});

test("a code works only for the action it was sent for", () => {
  const { challengeId, code } = createLoginChallenge("admin-1", 1_000, "remove:user-2");
  assert.throws(() => consumeLoginChallenge(challengeId, code, 2_000), { message: LOGIN_CODE_EXPIRED });
  assert.throws(() => consumeLoginChallenge(challengeId, code, 2_000, "remove:user-3"), { message: LOGIN_CODE_EXPIRED });
  assert.equal(consumeLoginChallenge(challengeId, code, 2_000, "remove:user-2"), "admin-1");

  const login = createLoginChallenge("admin-1", 1_000);
  assert.throws(() => consumeLoginChallenge(login.challengeId, login.code, 2_000, "invite:a@b.co"), {
    message: LOGIN_CODE_EXPIRED,
  });
});

test("an action code does not cancel a pending sign-in code", () => {
  const login = createLoginChallenge("admin-1", 1_000);
  createLoginChallenge("admin-1", 1_000, "invite:a@b.co");
  assert.equal(consumeLoginChallenge(login.challengeId, login.code, 2_000), "admin-1");
});
