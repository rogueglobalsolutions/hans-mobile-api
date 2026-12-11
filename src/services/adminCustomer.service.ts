import { randomBytes, randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import prisma from "../config/prisma";
import { AccountStatus, CreditTransactionType, Role } from "../generated/prisma/enums";
import { getSpendableCreditBalance, getUserCreditSummary } from "./credit.service";

/** Admin tools for customer accounts (USER and MED). Staff accounts are managed elsewhere. */

export class CustomerAdminError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const CUSTOMER_ROLES: Role[] = [Role.USER, Role.MED];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_CREDIT_ADJUSTMENT = 100_000;

const TEXT_FIELDS = {
  fullName: 120,
  email: 254,
  phoneNumber: 30,
  address: 200,
  city: 100,
  stateProvince: 100,
  zipCode: 20,
  country: 100,
  practiceName: 160,
  medicalLicenseNumber: 60,
} as const;

type TextField = keyof typeof TEXT_FIELDS;
type CustomerFields = Partial<Record<TextField, string | null>>;

function cleanText(field: TextField, value: unknown) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new CustomerAdminError(`${field} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > TEXT_FIELDS[field]) {
    throw new CustomerAdminError(`${field} must be ${TEXT_FIELDS[field]} characters or fewer`);
  }
  return trimmed || null;
}

export function parseCustomerFields(input: Record<string, unknown>, requireIdentity: boolean): CustomerFields {
  const out: CustomerFields = {};
  for (const field of Object.keys(TEXT_FIELDS) as TextField[]) {
    const value = cleanText(field, input[field]);
    if (value !== undefined) out[field] = value;
  }
  if (out.email !== undefined && out.email !== null) out.email = out.email.toLowerCase();

  for (const field of ["fullName", "email", "phoneNumber"] as const) {
    if ((requireIdentity && !out[field]) || (field in out && !out[field])) {
      const label = { fullName: "Full name", email: "Email", phoneNumber: "Phone number" }[field];
      throw new CustomerAdminError(`${label} is required`);
    }
  }
  if (out.email && !EMAIL_PATTERN.test(out.email)) throw new CustomerAdminError("Enter a valid email address");
  return out;
}

function parseRole(value: unknown) {
  if (value === Role.USER || value === Role.MED) return value;
  throw new CustomerAdminError("Role must be USER or MED");
}

async function assertUnique(fields: CustomerFields, ignoreId?: string) {
  const checks = [
    fields.email ? { email: { equals: fields.email, mode: "insensitive" as const } } : null,
    fields.phoneNumber ? { phoneNumber: fields.phoneNumber } : null,
  ].filter((check): check is NonNullable<typeof check> => check !== null);
  if (checks.length === 0) return;
  const clash = await prisma.user.findFirst({
    where: { OR: checks, ...(ignoreId ? { id: { not: ignoreId } } : {}) },
    select: { email: true, phoneNumber: true },
  });
  if (!clash) return;
  if (fields.email && clash.email.toLowerCase() === fields.email) {
    throw new CustomerAdminError("Another account already uses that email", 409);
  }
  throw new CustomerAdminError("Another account already uses that phone number", 409);
}

async function loadCustomer(id: string) {
  const user = await prisma.user.findFirst({ where: { id, deletedAt: null } });
  if (!user) throw new CustomerAdminError("Customer not found", 404);
  if (!CUSTOMER_ROLES.includes(user.role)) {
    throw new CustomerAdminError("Staff accounts are managed in Settings", 403);
  }
  return user;
}

/** The account details the admin edit form shows. */
export async function getCustomerAccount(id: string) {
  const user = await loadCustomer(id);
  const credits = await getUserCreditSummary(id);
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phoneNumber: user.phoneNumber,
    role: user.role,
    accountStatus: user.accountStatus,
    address: user.address,
    city: user.city,
    stateProvince: user.stateProvince,
    zipCode: user.zipCode,
    country: user.country,
    practiceName: user.practiceName,
    medicalLicenseNumber: user.medicalLicenseNumber,
    credits: {
      balance: credits.currentBalance,
      nextExpirationAt: credits.nextExpirationAt,
      transactions: credits.transactions.slice(0, 50),
    },
  };
}

/**
 * Creates a customer the way the app's sign-up does, without a usable password: the
 * customer sets one with "Forgot password". A MED account starts pending verification,
 * so it goes through the same review as an app sign-up.
 */
export async function createCustomer(input: Record<string, unknown>) {
  const fields = parseCustomerFields(input, true);
  const role = parseRole(input.role ?? Role.USER);
  await assertUnique(fields);

  const unusablePassword = await bcrypt.hash(randomBytes(32).toString("hex"), 10);
  const user = await prisma.user.create({
    data: {
      fullName: fields.fullName!,
      email: fields.email!,
      phoneNumber: fields.phoneNumber!,
      password: unusablePassword,
      role,
      accountStatus: role === Role.MED ? AccountStatus.PENDING_VERIFICATION : AccountStatus.ACTIVE,
      address: fields.address ?? null,
      city: fields.city ?? null,
      stateProvince: fields.stateProvince ?? null,
      zipCode: fields.zipCode ?? null,
      country: fields.country ?? null,
      practiceName: fields.practiceName ?? null,
      medicalLicenseNumber: fields.medicalLicenseNumber ?? null,
    },
    select: { id: true },
  });
  return getCustomerAccount(user.id);
}

export async function updateCustomer(id: string, input: Record<string, unknown>) {
  await loadCustomer(id);
  const fields = parseCustomerFields(input, false);
  await assertUnique(fields, id);
  await prisma.user.update({ where: { id }, data: fields as any });
  return getCustomerAccount(id);
}

/**
 * Moves a customer between USER and MED. Becoming MED needs verification, so the account
 * goes to pending review unless it was already approved before; becoming USER is active.
 */
export async function changeCustomerRole(id: string, value: unknown) {
  const user = await loadCustomer(id);
  const role = parseRole(value);
  if (role === user.role) return getCustomerAccount(id);

  const nextStatus =
    role === Role.USER
      ? AccountStatus.ACTIVE
      : user.verifiedAt && user.accountStatus !== AccountStatus.REJECTED
        ? AccountStatus.ACTIVE
        : AccountStatus.PENDING_VERIFICATION;
  const suspended = user.accountStatus === AccountStatus.SUSPENDED;
  await prisma.user.update({
    where: { id },
    data: suspended ? { role, suspendedFromStatus: nextStatus } : { role, accountStatus: nextStatus },
  });
  return getCustomerAccount(id);
}

/** Suspending signs the customer out everywhere (auth checks status on every request). */
export async function suspendCustomer(id: string) {
  const user = await loadCustomer(id);
  if (user.accountStatus === AccountStatus.SUSPENDED) return getCustomerAccount(id);
  await prisma.user.update({
    where: { id },
    data: { accountStatus: AccountStatus.SUSPENDED, suspendedFromStatus: user.accountStatus },
  });
  return getCustomerAccount(id);
}

export async function reactivateCustomer(id: string) {
  const user = await loadCustomer(id);
  if (user.accountStatus !== AccountStatus.SUSPENDED) return getCustomerAccount(id);
  const fallback =
    user.role === Role.MED && !user.verifiedAt ? AccountStatus.PENDING_VERIFICATION : AccountStatus.ACTIVE;
  const restored =
    user.suspendedFromStatus && user.suspendedFromStatus !== AccountStatus.SUSPENDED
      ? user.suspendedFromStatus
      : fallback;
  await prisma.user.update({
    where: { id },
    data: { accountStatus: restored, suspendedFromStatus: null },
  });
  return getCustomerAccount(id);
}

export function parseCreditAdjustment(input: Record<string, unknown>, now = new Date()) {
  const amount = typeof input.amount === "string" ? Number(input.amount) : input.amount;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount === 0) {
    throw new CustomerAdminError("Enter a whole-dollar amount other than zero");
  }
  if (Math.abs(amount) > MAX_CREDIT_ADJUSTMENT) {
    throw new CustomerAdminError(`Adjust by at most $${MAX_CREDIT_ADJUSTMENT.toLocaleString("en-US")} at a time`);
  }
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) throw new CustomerAdminError("Give a reason; it is saved in their credit history");
  if (reason.length > 200) throw new CustomerAdminError("Keep the reason under 200 characters");

  let expiresAt: Date | null = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== "") {
    if (amount < 0) throw new CustomerAdminError("Only added credit can have an expiry date");
    if (typeof input.expiresAt !== "string") throw new CustomerAdminError("Expiry must be a date");
    // A date-only value means "usable through that whole day".
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(input.expiresAt)
      ? new Date(`${input.expiresAt}T23:59:59.999`)
      : new Date(input.expiresAt);
    if (Number.isNaN(parsed.getTime())) throw new CustomerAdminError("Expiry must be a date");
    if (parsed <= now) throw new CustomerAdminError("Expiry must be in the future");
    expiresAt = parsed;
  }
  return { amount, reason, expiresAt };
}

/**
 * Adds or removes store credit by hand. Added credit becomes its own grant (optionally
 * expiring); removed credit comes out of the soonest-expiring grants first, the same
 * order checkout spends them. Both are logged in the customer's credit history.
 */
export async function adjustCustomerCredits(id: string, adminId: string, input: Record<string, unknown>) {
  await loadCustomer(id);
  const { amount, reason, expiresAt } = parseCreditAdjustment(input);
  // Expire what is due and turn any pre-grant balance into a grant before touching grants.
  await getSpendableCreditBalance(id);

  await prisma.$transaction(async (tx) => {
    if (amount > 0) {
      const grant = await tx.creditGrant.create({
        data: {
          userId: id,
          sourceKey: `admin:${randomUUID()}`,
          amount,
          remainingAmount: amount,
          expiresAt,
        },
      });
      await tx.creditTransaction.create({
        data: {
          userId: id,
          type: CreditTransactionType.ADMIN_ADDED,
          amount,
          description: reason,
          referenceId: `admin:${adminId}:${grant.id}`,
        },
      });
      await tx.user.update({ where: { id }, data: { creditBalance: { increment: amount } } });
      return;
    }

    const removing = -amount;
    const now = new Date();
    const grants = await tx.creditGrant.findMany({
      where: {
        userId: id,
        remainingAmount: { gt: 0 },
        expiredAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: [{ expiresAt: "asc" }, { createdAt: "asc" }],
    });
    const available = grants.reduce((sum, grant) => sum + grant.remainingAmount, 0);
    if (available < removing) {
      throw new CustomerAdminError(`They only have $${available.toLocaleString("en-US")} of credit to remove`);
    }
    let remaining = removing;
    for (const grant of grants) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, grant.remainingAmount);
      const claimed = await tx.creditGrant.updateMany({
        where: { id: grant.id, remainingAmount: { gte: take } },
        data: { remainingAmount: { decrement: take } },
      });
      if (claimed.count !== 1) throw new CustomerAdminError("Their balance just changed. Try again.", 409);
      remaining -= take;
    }
    await tx.creditTransaction.create({
      data: {
        userId: id,
        type: CreditTransactionType.ADMIN_REMOVED,
        amount: removing,
        description: reason,
        referenceId: `admin:${adminId}`,
      },
    });
    await tx.user.update({ where: { id }, data: { creditBalance: { decrement: removing } } });
  });

  // Expire anything due and resync the cached balance before reporting back.
  await getSpendableCreditBalance(id);
  return getCustomerAccount(id);
}
