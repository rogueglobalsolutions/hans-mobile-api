import { Request, Response, NextFunction } from "express";

/**
 * In-memory, per-email rate limiter for credential endpoints (login, OTP).
 *
 * Keyed on the submitted email rather than the client IP: behind a reverse proxy every
 * request can share one IP, which would lock out all users at once. Per-email keys stop
 * brute-forcing a single account regardless of where the attempts come from.
 *
 * State lives in this process only — fine for the single API instance; move to Redis if
 * the API is ever scaled horizontally.
 */

interface Bucket {
  count: number;
  resetAt: number;
}

interface LimitOptions {
  /** Bucket namespace; endpoints sharing a name share one budget per email. */
  name: string;
  windowMs: number;
  max: number;
  /** "failures" counts only 4xx responses, so successful logins never lock anyone out. */
  count: "all" | "failures";
  message: string;
}

const MAX_BUCKETS = 50_000;
const buckets = new Map<string, Bucket>();

function purgeExpired(now: number) {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

const cleanupTimer = setInterval(() => purgeExpired(Date.now()), 10 * 60 * 1000);
cleanupTimer.unref();

function hit(key: string, windowMs: number) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (bucket && bucket.resetAt > now) {
    bucket.count += 1;
    return;
  }
  if (buckets.size >= MAX_BUCKETS) {
    purgeExpired(now);
    // Still full (flooded with distinct emails): drop the oldest entries.
    for (const oldest of buckets.keys()) {
      if (buckets.size < MAX_BUCKETS) break;
      buckets.delete(oldest);
    }
  }
  buckets.set(key, { count: 1, resetAt: now + windowMs });
}

export function limitByEmail(options: LimitOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    const email = req.body?.email;
    // Nothing to key on — let the controller reject the request with its validation error.
    if (typeof email !== "string" || !email.trim()) return next();

    const key = `${options.name}:${email.toLowerCase().trim()}`;
    const now = Date.now();
    const bucket = buckets.get(key);

    if (bucket && bucket.resetAt > now && bucket.count >= options.max) {
      res.setHeader("Retry-After", Math.ceil((bucket.resetAt - now) / 1000).toString());
      res.status(429).json({ success: false, message: options.message });
      return;
    }

    if (options.count === "all") {
      hit(key, options.windowMs);
    } else {
      res.on("finish", () => {
        if (res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 429) {
          hit(key, options.windowMs);
        }
      });
    }

    next();
  };
}

const FIFTEEN_MINUTES = 15 * 60 * 1000;

export const loginLimiter = limitByEmail({
  name: "login",
  windowMs: FIFTEEN_MINUTES,
  max: 10,
  count: "failures",
  message: "Too many failed login attempts. Please try again in 15 minutes.",
});

export const forgotPasswordLimiter = limitByEmail({
  name: "forgot-password",
  windowMs: FIFTEEN_MINUTES,
  max: 5,
  count: "all",
  message: "Too many reset requests. Please try again in 15 minutes.",
});

export const verifyOtpLimiter = limitByEmail({
  name: "verify-otp",
  windowMs: FIFTEEN_MINUTES,
  max: 10,
  count: "failures",
  message: "Too many attempts. Please try again in 15 minutes.",
});

/** Test hook: clears all counters. */
export function resetRateLimits() {
  buckets.clear();
}
