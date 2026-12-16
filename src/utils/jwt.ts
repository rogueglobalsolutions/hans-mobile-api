import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET || "supersecretkey";

export interface TokenPayload {
  userId: string;
  email: string;
}

export interface ResetTokenPayload {
  userId: string;
  purpose: "password-reset";
}

export function signToken(payload: TokenPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" });
}

export function signResetToken(payload: ResetTokenPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "15m" });
}

// Links in emails (cart reminder opt-out) use their own secret and a `sub` claim, so such a token
// can never pass authenticateToken, which accepts any token signed with JWT_SECRET that has userId.
const CART_REMINDERS_OFF_SECRET = `${JWT_SECRET}:cart-reminders-off`;

export function signCartRemindersOffToken(userId: string): string {
  return jwt.sign({ sub: userId }, CART_REMINDERS_OFF_SECRET, { expiresIn: "365d" });
}

export function verifyCartRemindersOffToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, CART_REMINDERS_OFF_SECRET);
    return typeof payload === "object" && typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

/**
 * A sign-in token from signToken only: { userId, email } with no `purpose`. Every request and socket
 * check uses this, so a password-reset token (same secret, has userId) can never act as a login.
 */
export function verifySessionToken(token: string): TokenPayload | null {
  const payload = verifyToken<Record<string, unknown>>(token);
  if (!payload || typeof payload !== "object") return null;
  if ("purpose" in payload) return null;
  if (typeof payload.userId !== "string" || !payload.userId) return null;
  if (typeof payload.email !== "string") return null;
  return payload as unknown as TokenPayload;
}

export function verifyToken<T>(token: string): T | null {
  try {
    return jwt.verify(token, JWT_SECRET) as T;
  } catch {
    return null;
  }
}
