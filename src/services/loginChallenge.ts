import crypto from "crypto";

/**
 * Second sign-in step for admin accounts: after the password, a 6-digit code is emailed and must be
 * entered before a session token is issued. The same codes confirm sensitive admin actions; `purpose`
 * ties each code to one action, so it cannot be used for anything else.
 *
 * Challenges live in this process only, like the login rate limiter: fine for the single API
 * instance. A restart drops pending codes, and the admin simply signs in again.
 */

export const LOGIN_CODE_TTL_MS = 10 * 60 * 1000;
export const LOGIN_CODE_MAX_ATTEMPTS = 5;
const MAX_CHALLENGES = 10_000;

export const LOGIN_CODE_INVALID = "The code is incorrect. Please try again.";
export const LOGIN_CODE_EXPIRED = "This code has expired. Please sign in again.";
export const LOGIN_CODE_LOCKED = "Too many incorrect codes. Please sign in again.";
export const LOGIN_CODE_SEND_FAILED = "We could not send the sign-in code. Please try again.";

const LOGIN_PURPOSE = "login";

interface Challenge {
  userId: string;
  purpose: string;
  codeHash: Buffer;
  expiresAt: number;
  attempts: number;
}

const challenges = new Map<string, Challenge>();

function hashCode(code: string) {
  return crypto.createHash("sha256").update(code).digest();
}

function purgeExpired(now: number) {
  for (const [id, challenge] of challenges) {
    if (challenge.expiresAt <= now) challenges.delete(id);
  }
}

/** Starts a challenge for the user; their earlier one of the same sort (sign-in or action) stops working. */
export function createLoginChallenge(userId: string, now: number = Date.now(), purpose: string = LOGIN_PURPOSE) {
  for (const [id, challenge] of challenges) {
    const sameSort = (challenge.purpose === LOGIN_PURPOSE) === (purpose === LOGIN_PURPOSE);
    if (challenge.userId === userId && sameSort) challenges.delete(id);
  }
  if (challenges.size >= MAX_CHALLENGES) {
    purgeExpired(now);
    for (const oldest of challenges.keys()) {
      if (challenges.size < MAX_CHALLENGES) break;
      challenges.delete(oldest);
    }
  }

  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  const challengeId = crypto.randomBytes(24).toString("base64url");
  challenges.set(challengeId, { userId, purpose, codeHash: hashCode(code), expiresAt: now + LOGIN_CODE_TTL_MS, attempts: 0 });
  return { challengeId, code };
}

export function dropLoginChallenge(challengeId: string) {
  challenges.delete(challengeId);
}

/** Checks the code. Returns the user id once; throws with a user-facing message otherwise. */
export function consumeLoginChallenge(
  challengeId: string,
  code: string,
  now: number = Date.now(),
  purpose: string = LOGIN_PURPOSE,
): string {
  const challenge = challenges.get(challengeId);
  if (challenge && challenge.purpose !== purpose) throw new Error(LOGIN_CODE_EXPIRED);
  if (!challenge || challenge.expiresAt <= now) {
    challenges.delete(challengeId);
    throw new Error(LOGIN_CODE_EXPIRED);
  }

  const cleaned = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleaned) || !crypto.timingSafeEqual(hashCode(cleaned), challenge.codeHash)) {
    challenge.attempts += 1;
    if (challenge.attempts >= LOGIN_CODE_MAX_ATTEMPTS) {
      challenges.delete(challengeId);
      throw new Error(LOGIN_CODE_LOCKED);
    }
    throw new Error(LOGIN_CODE_INVALID);
  }

  challenges.delete(challengeId);
  return challenge.userId;
}

/** "contact.rogue@gmail.com" -> "co***@gmail.com", so the screen can say where the code went. */
export function maskEmail(email: string) {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  const name = email.slice(0, at);
  return `${name.slice(0, Math.min(2, name.length))}***${email.slice(at)}`;
}

/** Test hook. */
export function resetLoginChallenges() {
  challenges.clear();
}
