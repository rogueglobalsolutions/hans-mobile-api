import crypto from "crypto";
import bcrypt from "bcryptjs";
import prisma from "../config/prisma";
import { AccountStatus, Role } from "../generated/prisma/enums";
import { validateAndFormatPhone } from "../utils/phone";
import { sendAdminActionCodeEmail, sendAdminInviteEmail } from "./email.service";
import {
  LOGIN_CODE_EXPIRED,
  LOGIN_CODE_LOCKED,
  LOGIN_CODE_TTL_MS,
  consumeLoginChallenge,
  createLoginChallenge,
  dropLoginChallenge,
  maskEmail,
} from "./loginChallenge";

/**
 * Who can use the admin. A new admin is invited by email and sets their own password. Inviting and
 * removing both need a fresh code emailed to the admin doing it, tied to that one action.
 */

export class AdminAccessError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
export const INVITE_INVALID = "This invite link is no longer valid. Ask an admin to send you a new one.";
const MIN_PASSWORD = 8;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AdminAction = { kind: "invite"; fullName: string; email: string } | { kind: "remove"; userId: string };

export function hashInviteToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** ADMIN_INVITE_DOMAINS (comma separated) limits who can be invited; empty allows any address. */
export function isInviteDomainAllowed(email: string, setting = process.env.ADMIN_INVITE_DOMAINS) {
  const domains = (setting || "")
    .split(",")
    .map((value) => value.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  return domains.length === 0 || domains.includes(email.slice(email.lastIndexOf("@") + 1).toLowerCase());
}

export function parseInvite(input: Record<string, unknown>): AdminAction & { kind: "invite" } {
  const fullName = typeof input.fullName === "string" ? input.fullName.trim() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!fullName) throw new AdminAccessError("Enter their full name");
  if (fullName.length > 120) throw new AdminAccessError("Keep the name to 120 characters or fewer");
  if (!EMAIL_PATTERN.test(email) || email.length > 254) throw new AdminAccessError("Enter a valid email address");
  if (!isInviteDomainAllowed(email)) throw new AdminAccessError("Only company email addresses can be invited");
  return { kind: "invite", fullName, email };
}

/** A code works only for the action (and the person) it was requested for. */
function purposeOf(action: AdminAction) {
  return action.kind === "invite" ? `invite:${action.email}` : `remove:${action.userId}`;
}

function inviteUrl(token: string) {
  const base = (process.env.ADMIN_URL || "").replace(/\/+$/, "");
  if (!base) throw new AdminAccessError("Invites are not set up on the server yet (ADMIN_URL is missing).", 503);
  // After the #, so the token never reaches web server logs.
  return `${base}/accept-invite#${token}`;
}

function findByEmail(email: string, db: Pick<typeof prisma, "user"> = prisma) {
  return db.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });
}

type ExistingUser = Awaited<ReturnType<typeof findByEmail>>;

/** Only a brand-new address, or an admin whose access was removed, can be invited. */
function assertInvitable(existing: ExistingUser) {
  if (!existing) return;
  if (existing.role === Role.ADMIN && existing.accountStatus === AccountStatus.SUSPENDED && !existing.deletedAt) return;
  throw new AdminAccessError(
    existing.role === Role.ADMIN
      ? "This person is already an admin"
      : "This email already has a customer or sales rep account. Use a different email for admin access.",
    409,
  );
}

async function assertAllowed(actorId: string, action: AdminAction) {
  if (action.kind === "invite") {
    inviteUrl("check");
    assertInvitable(await findByEmail(action.email));
    return;
  }
  if (action.userId === actorId) throw new AdminAccessError("You cannot remove your own access. Ask another admin.");
  const target = await prisma.user.findUnique({ where: { id: action.userId } });
  if (!target || target.deletedAt || target.role !== Role.ADMIN) throw new AdminAccessError("Admin not found", 404);
  if (target.accountStatus === AccountStatus.SUSPENDED) {
    throw new AdminAccessError("This person's access was already removed", 409);
  }
}

export async function listAdmins() {
  const [admins, invites] = await Promise.all([
    prisma.user.findMany({
      where: { role: Role.ADMIN, deletedAt: null },
      select: { id: true, fullName: true, email: true, accountStatus: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.adminInvite.findMany({
      where: { acceptedAt: null, revokedAt: null },
      select: { id: true, fullName: true, email: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const now = new Date();
  return { admins, invites: invites.map((invite) => ({ ...invite, expired: invite.expiresAt <= now })) };
}

/** Emails the acting admin a code for this one action. Problems show up here, before a code is sent. */
export async function requestActionCode(actorId: string, action: AdminAction) {
  await assertAllowed(actorId, action);
  const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId } });
  const label =
    action.kind === "invite"
      ? `give admin access to ${action.email}`
      : `remove the admin access of ${(await prisma.user.findUniqueOrThrow({ where: { id: action.userId } })).email}`;

  const { challengeId, code } = createLoginChallenge(actorId, Date.now(), purposeOf(action));
  if (!(await sendAdminActionCodeEmail(actor.email, code, label))) {
    dropLoginChallenge(challengeId);
    throw new AdminAccessError("We could not send the code. Please try again.", 502);
  }
  return { challengeId, emailHint: maskEmail(actor.email) };
}

function confirmCode(actorId: string, action: AdminAction, challengeId: unknown, code: unknown) {
  if (typeof challengeId !== "string" || typeof code !== "string" || !code.trim()) {
    throw new AdminAccessError("Enter the 6-digit code");
  }
  let userId: string;
  try {
    userId = consumeLoginChallenge(challengeId, code, Date.now(), purposeOf(action));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === LOGIN_CODE_EXPIRED) throw new AdminAccessError("This code has expired. Send a new code.");
    if (message === LOGIN_CODE_LOCKED) throw new AdminAccessError("Too many incorrect codes. Send a new code.");
    throw new AdminAccessError(message);
  }
  if (userId !== actorId) throw new AdminAccessError("This code has expired. Send a new code.");
}

export async function inviteAdmin(
  actorId: string,
  action: AdminAction & { kind: "invite" },
  challengeId: unknown,
  code: unknown,
) {
  await assertAllowed(actorId, action);
  confirmCode(actorId, action, challengeId, code);

  const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId } });
  const token = crypto.randomBytes(32).toString("base64url");
  const invite = await prisma.adminInvite.create({
    data: {
      fullName: action.fullName,
      email: action.email,
      tokenHash: hashInviteToken(token),
      invitedById: actorId,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    },
  });

  const sent = await sendAdminInviteEmail({
    to: action.email,
    fullName: action.fullName,
    invitedBy: actor.fullName,
    url: inviteUrl(token),
    expiresInHours: INVITE_TTL_MS / 3_600_000,
  });
  if (!sent) {
    await prisma.adminInvite.delete({ where: { id: invite.id } });
    throw new AdminAccessError("We could not send the invite email. Please try again.", 502);
  }

  // Only the newest link for an address works.
  await prisma.adminInvite.updateMany({
    where: { email: action.email, id: { not: invite.id }, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return { id: invite.id, email: invite.email, fullName: invite.fullName };
}

export async function cancelInvite(id: string) {
  const { count } = await prisma.adminInvite.updateMany({
    where: { id, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count !== 1) throw new AdminAccessError("This invite was already used or cancelled", 409);
}

/** Suspends the account, which ends their session on the next request and keeps their history. */
export async function removeAdmin(actorId: string, userId: string, challengeId: unknown, code: unknown) {
  const action: AdminAction = { kind: "remove", userId };
  await assertAllowed(actorId, action);
  confirmCode(actorId, action, challengeId, code);

  try {
    // Serializable: two admins removing each other at once cannot both succeed and leave nobody.
    await prisma.$transaction(
      async (tx) => {
        const actor = await tx.user.findUnique({ where: { id: actorId } });
        if (!actor || actor.role !== Role.ADMIN || actor.accountStatus === AccountStatus.SUSPENDED) {
          throw new AdminAccessError("Your own access was removed", 403);
        }
        const target = await tx.user.findUnique({ where: { id: userId } });
        if (!target || target.role !== Role.ADMIN || target.accountStatus === AccountStatus.SUSPENDED) {
          throw new AdminAccessError("This person's access was already removed", 409);
        }
        await tx.user.update({
          where: { id: userId },
          data: { accountStatus: AccountStatus.SUSPENDED, suspendedFromStatus: target.accountStatus },
        });
        // Invites they sent stop working too.
        await tx.adminInvite.updateMany({
          where: { invitedById: userId, acceptedAt: null, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      },
      { isolationLevel: "Serializable" },
    );
  } catch (error) {
    // The pg adapter reports a serialization conflict at commit as its own error, not always as P2034.
    const conflict = error as { code?: string; cause?: { kind?: string } } | null;
    if (conflict?.code === "P2034" || conflict?.cause?.kind === "TransactionWriteConflict") {
      throw new AdminAccessError("Admin access just changed. Refresh and try again.", 409);
    }
    throw error;
  }
}

function liveInvite(token: unknown) {
  if (typeof token !== "string" || !token || token.length > 200) throw new AdminAccessError(INVITE_INVALID, 410);
  return { tokenHash: hashInviteToken(token), acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } };
}

/** What the invite page shows before the person sets a password. */
export async function checkInvite(token: unknown) {
  const invite = await prisma.adminInvite.findFirst({ where: liveInvite(token) });
  if (!invite) throw new AdminAccessError(INVITE_INVALID, 410);
  return { fullName: invite.fullName, email: invite.email };
}

export async function acceptInvite(token: unknown, phoneNumber: unknown, password: unknown) {
  const where = liveInvite(token);
  await checkInvite(token);

  const phone = validateAndFormatPhone(typeof phoneNumber === "string" ? phoneNumber.trim() : "");
  if (!phone.isValid || !phone.formatted) {
    throw new AdminAccessError("Enter a valid phone number with its country code, e.g. +1 for the US");
  }
  if (typeof password !== "string" || password.length < MIN_PASSWORD) {
    throw new AdminAccessError(`The password needs at least ${MIN_PASSWORD} characters`);
  }
  const phoneFormatted = phone.formatted;
  const passwordHash = await bcrypt.hash(password, 10);

  try {
    return await prisma.$transaction(async (tx) => {
      // Claims the link first, so it works once even when submitted twice; any error below undoes this.
      const claimed = await tx.adminInvite.updateMany({ where, data: { acceptedAt: new Date() } });
      if (claimed.count !== 1) throw new AdminAccessError(INVITE_INVALID, 410);
      const invite = await tx.adminInvite.findUniqueOrThrow({ where: { tokenHash: where.tokenHash } });

      const existing = await findByEmail(invite.email, tx);
      assertInvitable(existing);
      const phoneOwner = await tx.user.findUnique({ where: { phoneNumber: phoneFormatted } });
      if (phoneOwner && phoneOwner.id !== existing?.id) {
        throw new AdminAccessError("Another account already uses that phone number", 409);
      }

      const data = {
        fullName: invite.fullName,
        email: invite.email,
        phoneNumber: phoneFormatted,
        password: passwordHash,
        role: Role.ADMIN,
        accountStatus: AccountStatus.ACTIVE,
        suspendedFromStatus: null,
      };
      if (existing) await tx.user.update({ where: { id: existing.id }, data });
      else await tx.user.create({ data });
      return { email: invite.email };
    });
  } catch (error) {
    if ((error as { code?: string })?.code === "P2002") {
      throw new AdminAccessError("Another account already uses that email or phone number", 409);
    }
    throw error;
  }
}
