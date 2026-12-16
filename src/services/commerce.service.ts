import fs from "fs";
import path from "path";
import prisma from "../config/prisma";
import { stripe } from "../config/stripe";
import { syncProductToJson } from "./productJsonSync.service";
import { UPS_DEFAULT_PACKAGE_WEIGHT_LBS } from "../config/ups";
import * as upsService from "./ups.service";
import { sendToUsers } from "./push.service";
import * as emailService from "./email.service";
import { shippingFeeCents as calculateShippingFeeCents } from "./shippingPolicy";
import { listShippingAddresses } from "./shippingAddress.service";
import {
  assertUsableForProducts,
  DISCOUNT_CODE_EXCLUDED_ITEMS,
  normalizeDiscountCode,
  productDiscountCents,
} from "./productDiscount";
import {
  assertPerOrderLimits,
  discountableSubtotalCents,
  parseMaxPerOrder,
  type RuledLine,
} from "./productOrderRules";
import {
  getSpendableCreditBalance,
  getUserCreditSummary,
  releaseCreditReservation,
  reserveCredits,
  restoreOrderCredits,
} from "./credit.service";
import type Stripe from "stripe";
import {
  AccountStatus,
  CommerceOrderStatus,
  CommercePaymentStatus,
  DeliveryStatus,
  FulfillmentStatus,
  OrderRefundStatus,
  OrderVerificationStatus,
  PaymentStatus,
  ProductStatus,
  Role,
  ShippingLabelStatus,
  ShippingMethod,
  CreditReservationStatus,
  CreditTransactionType,
} from "../generated/prisma/enums";

type DateFilterType = "today" | "this_week";
type FilterType = "weekly" | "monthly" | "custom";

interface PaginationInput {
  page?: number;
  limit?: number;
}

interface ProductFilters extends PaginationInput {
  search?: string;
  status?: "all" | "active" | "hidden" | "out_of_stock";
  sortBy?: "name" | "price" | "stockQty" | "createdAt";
  publicOnly?: boolean;
  vendor?: string;
  category?: string;
}

interface OrderFilters extends PaginationInput {
  search?: string;
  status?: string;
  dateFilterType?: DateFilterType;
  startDate?: string;
  endDate?: string;
  includeArchived?: boolean;
}

interface DateRangeInput {
  filterType?: FilterType;
  startDate?: string;
  endDate?: string;
  /** IANA zone the day and week labels are counted in (the viewer's); see reportTimeZone. */
  timeZone?: string;
}

// Day labels in reports must not follow the server clock: a VPS on UTC would move a US evening
// sale to the next day. Use the caller's zone when it is valid, else REPORT_TIME_ZONE, else the
// business zone (New Jersey, as the contest weeks use).
const DEFAULT_REPORT_TIME_ZONE = "America/New_York";

function isTimeZone(value?: string | null): value is string {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function reportTimeZone(requested?: string) {
  if (isTimeZone(requested)) return requested;
  const configured = process.env.REPORT_TIME_ZONE;
  return isTimeZone(configured) ? configured : DEFAULT_REPORT_TIME_ZONE;
}

/** Day of the month (1-31) of `date` in `timeZone`. */
function dayOfMonthIn(date: Date, timeZone: string) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone, day: "numeric" }).format(date));
}

interface OrderItemInput {
  productId: string;
  variantId?: string;
  quantity?: number;
}

interface CreateOrderIntentInput {
  items?: OrderItemInput[];
  productId?: string;
  variantId?: string;
  quantity?: number;
  shippingAddress1?: string;
  shippingAddress2?: string;
  shippingCity?: string;
  shippingState?: string;
  shippingZipCode?: string;
  shippingCountry?: string;
  shippingMethod?: ShippingMethod;
  notes?: string;
  expectedTotalAmountCents?: number;
  applyCredits?: boolean;
  /** Code typed at checkout; checked again when the payment intent is created. */
  discountCode?: string;
}

const ORDER_NUMBER_PREFIX = "ORD";

function toDollars(cents: number | null | undefined) {
  return (cents ?? 0) / 100;
}

function fromDollars(amount: number | null | undefined) {
  if (amount == null || Number.isNaN(amount)) return null;
  return Math.round(amount * 100);
}

function normalizePage(page?: number, limit?: number) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  return { page: safePage, limit: safeLimit, skip: (safePage - 1) * safeLimit };
}

function startOfToday() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
}

function startOfThisWeek() {
  const date = startOfToday();
  const day = date.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + diff);
  return date;
}

function dateRangeFromFilter(input: DateRangeInput = {}) {
  const now = new Date();

  if (input.filterType === "custom" && input.startDate && input.endDate) {
    return {
      startDate: new Date(input.startDate),
      endDate: new Date(input.endDate),
    };
  }

  if (input.filterType === "monthly") {
    return {
      startDate: new Date(now.getFullYear(), now.getMonth(), 1),
      endDate: now,
    };
  }

  return {
    startDate: startOfThisWeek(),
    endDate: now,
  };
}

function dateWhere(filters: OrderFilters) {
  if (filters.dateFilterType === "today") {
    return { gte: startOfToday() };
  }

  if (filters.dateFilterType === "this_week") {
    return { gte: startOfThisWeek() };
  }

  if (filters.startDate || filters.endDate) {
    return {
      ...(filters.startDate ? { gte: new Date(filters.startDate) } : {}),
      ...(filters.endDate ? { lte: new Date(filters.endDate) } : {}),
    };
  }

  return undefined;
}

function normalizeOrderStatus(status?: string): CommerceOrderStatus | null {
  if (!status || status === "all") return null;
  const normalized = status.toUpperCase();
  if (normalized === "COMPLETED") return CommerceOrderStatus.DELIVERED;
  if (normalized in CommerceOrderStatus) {
    return CommerceOrderStatus[normalized as keyof typeof CommerceOrderStatus];
  }
  return null;
}

function productDisplayStatus(product: { status: ProductStatus; stockQty: number }) {
  if (product.stockQty === 0) return "out_of_stock";
  return product.status === ProductStatus.ACTIVE ? "active" : "hidden";
}

function orderDisplayStatus(order: { status: CommerceOrderStatus; paymentStatus: CommercePaymentStatus }) {
  if (order.status === CommerceOrderStatus.DELIVERED) return "delivered";
  return order.status.toLowerCase();
}

function dashboardOrderStatus(order: { status: CommerceOrderStatus }) {
  if (order.status === CommerceOrderStatus.DELIVERED) return "COMPLETED";
  return order.status;
}

function medOrderStatus(order: {
  status: CommerceOrderStatus;
  paymentStatus: CommercePaymentStatus;
  cancellationRequested?: boolean;
}) {
  if (order.cancellationRequested) return "Cancellation Requested";
  if (order.paymentStatus === CommercePaymentStatus.PENDING) return "Pending Payment";
  if (order.status === CommerceOrderStatus.DELIVERED) return "Completed";
  return order.status.charAt(0) + order.status.slice(1).toLowerCase();
}

function roleToCustomerRole(role: Role) {
  const map: Record<Role, string> = {
    USER: "normal_user",
    MED: "medical_professional",
    SALES_REP: "sales_rep",
    ADMIN: "admin",
  };
  return map[role];
}

function accountStatusToDisplay(status: AccountStatus) {
  return status === AccountStatus.SUSPENDED ? "suspended" : "active";
}

const ASSETS_ROOT = path.join(__dirname, "..", "..", "public");
const PRIMARY_IMAGE_CANDIDATES = ["1.png", "1.jpg", "1.jpeg", "1.webp"];

function assetPathToImageUrl(assetPath: string | null): string | null {
  if (!assetPath) return null;

  const dirOnDisk = path.join(ASSETS_ROOT, assetPath);
  const filename =
    PRIMARY_IMAGE_CANDIDATES.find((name) => {
      try {
        return fs.existsSync(path.join(dirOnDisk, name));
      } catch {
        return false;
      }
    }) ?? null;
  if (!filename) return null;

  const encoded = assetPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `/${encoded}/${filename}`;
}

export function formatProduct(product: any) {
  const primaryAsset = product.assetPath || product.images?.[0]?.assetPath || null;
  const primaryImage = product.imageUrl || product.images?.[0]?.url || assetPathToImageUrl(primaryAsset);

  return {
    id: product.id,
    name: product.name,
    product_name: product.name,
    description: product.description,
    product_description: product.description,
    price: product.priceCents == null ? null : toDollars(product.priceCents),
    compareAtPrice: product.compareAtPriceCents == null ? null : toDollars(product.compareAtPriceCents),
    currency: product.currency,
    stockQty: product.stockQty,
    lowStockThreshold: product.lowStockThreshold,
    status: productDisplayStatus(product),
    visibilityStatus: product.status === ProductStatus.ACTIVE ? "active" : "hidden",
    category: product.category,
    vendor: product.vendor,
    sku: product.sku,
    imageUrl: primaryImage,
    assetPath: primaryAsset,
    img_path: product.assetPath,
    shipping: product.shippingInfo,
    return_and_exchange: product.returnAndExchange,
    shelf_life: product.shelfLife,
    disclaimer: product.disclaimer,
    used_with: product.usedWith,
    fda_cleared: product.fdaCleared,
    secure_packaging: product.securePackaging,
    ground_shipping_only: product.groundShippingOnly,
    maxPerOrder: product.maxPerOrder ?? null,
    excludeFromDiscounts: product.excludeFromDiscounts ?? false,
    stripeProductId: product.stripeProductId,
    stripeDefaultPriceId: product.stripeDefaultPriceId,
    creditEligible: product.creditEligible,
    variants: (product.variants ?? []).map((variant: any) => ({
      id: variant.id,
      variant: variant.label,
      label: variant.label,
      price: variant.priceCents == null ? null : toDollars(variant.priceCents),
      stockQty: variant.stockQty,
      sku: variant.sku,
      stripePriceId: variant.stripePriceId,
    })),
    images: product.images ?? [],
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}

function formatOrderSummary(order: any) {
  const itemCount = order.items?.reduce((sum: number, item: any) => sum + item.quantity, 0) ?? 0;
  const firstItem = order.items?.[0];

  return {
    id: order.id,
    orderNumber: order.orderNumber,
    customer: {
      name: order.customerName,
      email: order.customerEmail,
    },
    productName: firstItem?.productName ?? "Order",
    productId: firstItem?.productId ?? null,
    quantity: itemCount,
    items: itemCount,
    itemCount,
    totalAmount: toDollars(order.totalAmountCents),
    totalAmountCents: order.totalAmountCents,
    creditAppliedCents: order.creditAppliedCents ?? 0,
    creditRefundedCents: order.creditRefundedCents ?? 0,
    cardAmountCents: order.cardAmountCents ?? order.totalAmountCents,
    currency: order.currency,
    status: orderDisplayStatus(order),
    dashboardStatus: dashboardOrderStatus(order),
    medStatus: medOrderStatus(order),
    paymentStatus: order.paymentStatus.toLowerCase(),
    verificationStatus: order.verificationStatus.toLowerCase(),
    fulfillmentStatus: order.fulfillmentStatus.toLowerCase(),
    deliveryStatus: order.deliveryStatus.toLowerCase(),
    trackingNumber: order.trackingNumber,
    trackingUrl: order.trackingUrl,
    createdAt: order.createdAt,
    paidAt: order.paidAt,
    archivedAt: order.archivedAt ?? null,
    cancellationRequested: order.cancellationRequested,
    cancellationRequestedAt: order.cancellationRequestedAt,
    cancellationRequestReason: order.cancellationRequestReason,
  };
}

function formatOrderDetail(order: any) {
  return {
    ...formatOrderSummary(order),
    customerPhone: order.customerPhone,
    shippingAddress: {
      address1: order.shippingAddress1,
      address2: order.shippingAddress2,
      city: order.shippingCity,
      state: order.shippingState,
      zipCode: order.shippingZipCode,
      country: order.shippingCountry,
    },
    subtotal: toDollars(order.subtotalCents),
    discountCode: order.discountCode ?? null,
    discount: toDollars(order.discountCents),
    shippingFee: toDollars(order.shippingFeeCents),
    tax: toDollars(order.taxCents),
    creditApplied: toDollars(order.creditAppliedCents),
    creditRefunded: toDollars(order.creditRefundedCents),
    cardAmount: toDollars(order.cardAmountCents ?? order.totalAmountCents),
    notes: order.notes,
    cancellationReason: order.cancellationReason,
    cancellationNote: order.cancellationNote,
    shippingMethod: order.shippingMethod,
    courierName: order.courierName,
    items: (order.items ?? []).map((item: any) => ({
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      productName: item.productName,
      variantLabel: item.variantLabel,
      sku: item.sku,
      quantity: item.quantity,
      unitPrice: toDollars(item.unitPriceCents),
      lineTotal: toDollars(item.lineTotalCents),
      imageUrl: item.product ? formatProduct(item.product).imageUrl : null,
    })),
    refunds: order.refunds ?? [],
    shippingLabels: order.shippingLabels ?? [],
    statusHistory: order.statusHistory ?? [],
    tracking: formatTracking(order),
  };
}

/** The parcel's trip for the customer: every carrier scan, newest first, like a courier app. */
function formatTracking(order: any) {
  if (!order.trackingNumber) return null;
  const number = String(order.trackingNumber).trim().toUpperCase();
  const events = ((order.shipmentEvents ?? []) as any[])
    .filter((event) => event.trackingNumber === number)
    .map((event) => ({
      at: event.occurredAt,
      milestone: event.milestone,
      description: event.description,
      location: event.location,
    }));
  return {
    carrier: order.courierName || "UPS",
    trackingNumber: order.trackingNumber,
    trackingUrl: order.trackingUrl,
    estimatedDelivery: order.status === "DELIVERED" ? null : order.estimatedDeliveryAt ?? null,
    shippedAt: order.shippedAt ?? null,
    deliveredAt: order.deliveredAt ?? null,
    events,
  };
}

function buildOrderWhere(filters: OrderFilters = {}, userId?: string) {
  const isCancellationRequestedFilter = filters.status?.toLowerCase() === "cancellation_requested";
  const status = isCancellationRequestedFilter ? null : normalizeOrderStatus(filters.status);
  const createdAt = dateWhere(filters);
  const search = filters.search?.trim();
  const isRefundedFilter = filters.status?.toLowerCase() === "refunded";

  return {
    ...(userId ? { userId } : {}),
    ...(filters.includeArchived ? {} : { archivedAt: null }),
    ...(status ? { status } : {}),
    ...(isCancellationRequestedFilter ? { cancellationRequested: true } : {}),
    ...(isRefundedFilter
      ? { paymentStatus: { in: [CommercePaymentStatus.REFUNDED, CommercePaymentStatus.PARTIALLY_REFUNDED] } }
      : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(search
      ? {
          OR: [
            { orderNumber: { contains: search, mode: "insensitive" as const } },
            { customerName: { contains: search, mode: "insensitive" as const } },
            { customerEmail: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };
}

async function getNextOrderNumber() {
  const date = new Date();
  const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
  const lastOrder = await prisma.order.findFirst({
    where: { orderNumber: { startsWith: `${ORDER_NUMBER_PREFIX}-${stamp}-` } },
    orderBy: { orderNumber: "desc" },
    select: { orderNumber: true },
  });
  const lastSequence = Number(lastOrder?.orderNumber.split("-").at(-1)) || 0;
  return `${ORDER_NUMBER_PREFIX}-${stamp}-${String(lastSequence + 1).padStart(4, "0")}`;
}

async function createStatusHistory(orderId: string, updatedById: string | null, action: string, data: any = {}) {
  return prisma.orderStatusHistory.create({
    data: {
      orderId,
      updatedById,
      action,
      note: data.note ?? null,
      status: data.status,
      paymentStatus: data.paymentStatus,
      fulfillmentStatus: data.fulfillmentStatus,
      deliveryStatus: data.deliveryStatus,
      verificationStatus: data.verificationStatus,
    },
  });
}

export async function getAdminDashboard() {
  const [ordersToday, ordersThisWeek, revenueAggregate, lowStockProducts, recentOrders] = await Promise.all([
    prisma.order.count({ where: { archivedAt: null, createdAt: { gte: startOfToday() } } }),
    prisma.order.count({ where: { archivedAt: null, createdAt: { gte: startOfThisWeek() } } }),
    prisma.order.aggregate({
      where: { archivedAt: null, paymentStatus: CommercePaymentStatus.PAID },
      _sum: { totalAmountCents: true },
      _count: { id: true },
    }),
    prisma.product.findMany({
      where: { stockQty: { lte: 5 } },
      orderBy: [{ stockQty: "asc" }, { name: "asc" }],
      take: 5,
      include: { images: { orderBy: { sortOrder: "asc" }, take: 1 } },
    }),
    prisma.order.findMany({
      where: { archivedAt: null },
      orderBy: { createdAt: "desc" },
      take: 5,
      include: { items: true },
    }),
  ]);

  return {
    ordersToday,
    ordersThisWeek,
    revenue: {
      totalRevenue: toDollars(revenueAggregate._sum.totalAmountCents),
      currency: "USD",
      paidOrderCount: revenueAggregate._count.id,
    },
    lowStockProducts: lowStockProducts.map((product) => ({
      id: product.id,
      name: product.name,
      stockQty: product.stockQty,
      imageUrl: formatProduct(product).imageUrl ?? undefined,
    })),
    recentOrders: recentOrders.map((order) => ({
      ...formatOrderSummary(order),
      status: dashboardOrderStatus(order),
    })),
  };
}

export async function getProducts(filters: ProductFilters = {}) {
  const { page, limit, skip } = normalizePage(filters.page, filters.limit);
  const search = filters.search?.trim();

  const baseWhere: any = {
    ...(filters.publicOnly ? { status: ProductStatus.ACTIVE } : {}),
    ...(filters.vendor ? { vendor: { equals: filters.vendor, mode: "insensitive" } } : {}),
    ...(filters.category ? { category: { equals: filters.category, mode: "insensitive" } } : {}),
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: "insensitive" } },
            { vendor: { contains: search, mode: "insensitive" } },
            { category: { contains: search, mode: "insensitive" } },
            { sku: { contains: search, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const statusWhere =
    filters.status === "active"
      ? { status: ProductStatus.ACTIVE, stockQty: { gt: 0 } }
      : filters.status === "hidden"
      ? { status: ProductStatus.HIDDEN }
      : filters.status === "out_of_stock"
      ? { stockQty: 0 }
      : {};

  const where = { ...baseWhere, ...statusWhere };
  const orderBy =
    filters.sortBy === "name"
      ? { name: "asc" as const }
      : filters.sortBy === "price"
      ? { priceCents: "desc" as const }
      : filters.sortBy === "stockQty"
      ? { stockQty: "asc" as const }
      : { createdAt: "desc" as const };

  const [items, total, all, active, hidden, outOfStock] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy,
      skip,
      take: limit,
      include: {
        variants: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
        images: { orderBy: { sortOrder: "asc" } },
      },
    }),
    prisma.product.count({ where }),
    prisma.product.count({ where: baseWhere }),
    prisma.product.count({ where: { ...baseWhere, status: ProductStatus.ACTIVE, stockQty: { gt: 0 } } }),
    prisma.product.count({ where: { ...baseWhere, status: ProductStatus.HIDDEN, stockQty: { gt: 0 } } }),
    prisma.product.count({ where: { ...baseWhere, stockQty: 0 } }),
  ]);

  return {
    items: items.map(formatProduct),
    total,
    page,
    limit,
    hasMore: skip + items.length < total,
    counts: {
      all,
      active,
      hidden,
      out_of_stock: outOfStock,
    },
  };
}

export async function getProductById(productId: string, publicOnly = false) {
  const product = await prisma.product.findFirst({
    where: {
      id: productId,
      ...(publicOnly ? { status: ProductStatus.ACTIVE } : {}),
    },
    include: {
      variants: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      images: { orderBy: { sortOrder: "asc" } },
      stockAuditLogs: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });

  if (!product) throw new Error("Product not found");
  const formatted = formatProduct(product);
  const latestStock = product.stockAuditLogs[0];
  return {
    ...formatted,
    previousStockQty: latestStock?.previousStockQty ?? product.stockQty,
  };
}

interface CreateProductVariantInput {
  label: string;
  price?: number | null;
  sku?: string | null;
  stripePriceId?: string | null;
}

interface CreateProductInput {
  name: string;
  description: string;
  category?: string | null;
  vendor: string;
  price?: number | null;
  compareAtPrice?: number | null;
  stockQty?: number;
  lowStockThreshold?: number;
  status?: string;
  sku?: string | null;
  imageUrl?: string | null;
  stripeProductId?: string | null;
  stripeDefaultPriceId?: string | null;
  shippingInfo?: string | null;
  returnAndExchange?: string | null;
  shelfLife?: string | null;
  disclaimer?: string | null;
  usedWith?: string | null;
  fdaCleared?: boolean;
  securePackaging?: boolean;
  creditEligible?: boolean;
  maxPerOrder?: number | null;
  excludeFromDiscounts?: boolean;
  variants?: CreateProductVariantInput[];
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

async function generateUniqueSlug(name: string) {
  const base = slugify(name) || "product";
  let slug = base;
  let suffix = 2;
  while (await prisma.product.findUnique({ where: { slug } })) {
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
  return slug;
}

async function ensureUniqueSku(sku: string) {
  let candidate = sku;
  let suffix = 2;
  while (await prisma.product.findUnique({ where: { sku: candidate } })) {
    candidate = `${sku}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export async function createProduct(input: CreateProductInput) {
  if (!input.name?.trim()) throw new Error("Product name is required");
  if (!input.description?.trim()) throw new Error("Product description is required");
  if (!input.vendor?.trim()) throw new Error("Vendor is required");

  const slug = await generateUniqueSlug(input.name.trim());
  const sku = input.sku?.trim() ? await ensureUniqueSku(input.sku.trim()) : null;
  const validVariants = (input.variants ?? []).filter((v) => v.label?.trim());

  const product = await prisma.product.create({
    data: {
      name: input.name.trim(),
      slug,
      sku,
      description: input.description.trim(),
      category: input.category?.trim() || null,
      vendor: input.vendor.trim(),
      priceCents: fromDollars(input.price ?? null),
      compareAtPriceCents: fromDollars(input.compareAtPrice ?? null),
      currency: "USD",
      stockQty: input.stockQty ?? 0,
      lowStockThreshold: input.lowStockThreshold ?? 5,
      status: input.status?.toLowerCase() === "active" ? ProductStatus.ACTIVE : ProductStatus.HIDDEN,
      imageUrl: input.imageUrl || null,
      stripeProductId: input.stripeProductId?.trim() || null,
      stripeDefaultPriceId: input.stripeDefaultPriceId?.trim() || null,
      shippingInfo: input.shippingInfo?.trim() || null,
      returnAndExchange: input.returnAndExchange?.trim() || null,
      shelfLife: input.shelfLife?.trim() || null,
      disclaimer: input.disclaimer?.trim() || null,
      usedWith: input.usedWith?.trim() || null,
      fdaCleared: input.fdaCleared ?? false,
      securePackaging: input.securePackaging ?? false,
      groundShippingOnly: false,
      creditEligible: input.creditEligible ?? false,
      maxPerOrder: parseMaxPerOrder(input.maxPerOrder),
      excludeFromDiscounts: input.excludeFromDiscounts ?? false,
      variants: validVariants.length
        ? {
            create: validVariants.map((v) => ({
              label: v.label.trim(),
              priceCents: fromDollars(v.price ?? null),
              sku: v.sku?.trim() || null,
              stripePriceId: v.stripePriceId?.trim() || null,
            })),
          }
        : undefined,
    },
    include: {
      variants: true,
      images: true,
    },
  });

  return formatProduct(product);
}

function validateProductPrice(value: unknown): number {
  const amount = Number(value);
  const cents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || cents <= 0 || Math.abs(amount * 100 - cents) > 0.000001) {
    throw new Error("Enter a positive price in USD with no more than two decimals");
  }
  return cents;
}

async function createReplacementStripePrice(
  productId: string,
  stripeProductId: string | null,
  oldPriceId: string | null,
  amountCents: number,
  variantId?: string,
) {
  if (!stripeProductId || !oldPriceId) {
    throw new Error("Configure the Stripe product and price before changing its price");
  }

  try {
    const oldPrice = await stripe.prices.retrieve(oldPriceId);
    const priceProductId = typeof oldPrice.product === "string" ? oldPrice.product : oldPrice.product.id;
    if (!oldPrice.active || oldPrice.type !== "one_time" || oldPrice.currency !== "usd" ||
        priceProductId !== stripeProductId || oldPrice.unit_amount == null) {
      throw new Error("The linked Stripe price does not match this product");
    }
    if (oldPrice.unit_amount === amountCents) return oldPriceId;

    const replacement = await stripe.prices.create(
      {
        product: stripeProductId,
        currency: "usd",
        unit_amount: amountCents,
        metadata: { hansProductId: productId, ...(variantId ? { hansVariantId: variantId } : {}) },
      },
      { idempotencyKey: `hans-price-${productId}-${variantId || "default"}-${oldPriceId}-${amountCents}` },
    );
    return replacement.id;
  } catch (error) {
    if (error instanceof Error && error.message === "The linked Stripe price does not match this product") throw error;
    console.error("[updateProductPrice] Stripe sync failed:", error);
    throw new Error("Unable to sync price with Stripe. No changes were saved");
  }
}

function stripeDefaultPriceId(product: Stripe.Product) {
  return typeof product.default_price === "string"
    ? product.default_price
    : product.default_price?.id ?? null;
}

async function setStripeDefaultPrice(stripeProductId: string, priceId: string) {
  try {
    const current = await stripe.products.retrieve(stripeProductId);
    await stripe.products.update(stripeProductId, { default_price: priceId });
    return stripeDefaultPriceId(current);
  } catch (error) {
    console.error("[updateProductPrice] Stripe default price update failed:", error);
    throw new Error("Unable to sync price with Stripe. No changes were saved");
  }
}

async function reconcileStripeDefaultPrice(
  productId: string,
  stripeProductId: string,
  attemptedPriceId: string,
  previousDatabasePriceId: string | null,
  previousStripeDefaultPriceId: string | null,
) {
  const [databaseProduct, stripeProduct] = await Promise.all([
    prisma.product.findUnique({ where: { id: productId }, select: { stripeDefaultPriceId: true } }),
    stripe.products.retrieve(stripeProductId),
  ]);
  if (stripeDefaultPriceId(stripeProduct) !== attemptedPriceId ||
      databaseProduct?.stripeDefaultPriceId === attemptedPriceId) return;

  const targetPriceId = databaseProduct?.stripeDefaultPriceId !== previousDatabasePriceId
    ? databaseProduct?.stripeDefaultPriceId
    : previousStripeDefaultPriceId;
  await stripe.products.update(stripeProductId, { default_price: targetPriceId || "" });
}

export async function updateProduct(productId: string, adminId: string, input: any) {
  const existing = await prisma.product.findUnique({
    where: { id: productId },
    include: { variants: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });
  if (!existing) throw new Error("Product not found");

  const nextStockQty = input.stockQty != null ? Number(input.stockQty) : existing.stockQty;
  const stockChanged = nextStockQty !== existing.stockQty;
  const primaryVariant = existing.variants[0];
  const nextPriceCents = input.price != null ? validateProductPrice(input.price) : null;
  const priceChanged = nextPriceCents != null &&
    (nextPriceCents !== existing.priceCents || (primaryVariant && nextPriceCents !== primaryVariant.priceCents));
  if (priceChanged && (input.stripeProductId !== undefined || input.stripeDefaultPriceId !== undefined)) {
    throw new Error("Change Stripe mapping and product pricing separately");
  }
  if (priceChanged && !existing.stripeDefaultPriceId) {
    throw new Error("Configure the Stripe product and price before changing its price");
  }
  const oldPriceId = primaryVariant?.stripePriceId || existing.stripeDefaultPriceId;
  const replacementPriceId = priceChanged
    ? await createReplacementStripePrice(productId, existing.stripeProductId, oldPriceId, nextPriceCents!, primaryVariant?.id)
    : null;

  const previousStripeDefaultPriceId = priceChanged && replacementPriceId && existing.stripeProductId
    ? await setStripeDefaultPrice(existing.stripeProductId, replacementPriceId)
    : null;

  let product;
  try {
    product = await prisma.$transaction(async (tx) => {
      const data = {
        ...(input.name != null ? { name: String(input.name).trim() } : {}),
        ...(input.description != null ? { description: String(input.description).trim() } : {}),
        ...(input.category !== undefined ? { category: input.category || null } : {}),
        ...(nextPriceCents != null ? { priceCents: nextPriceCents } : {}),
        ...(input.compareAtPrice !== undefined ? { compareAtPriceCents: fromDollars(input.compareAtPrice === null || input.compareAtPrice === "" ? null : Number(input.compareAtPrice)) } : {}),
        ...(input.stockQty != null ? { stockQty: nextStockQty } : {}),
        ...(input.lowStockThreshold != null ? { lowStockThreshold: Number(input.lowStockThreshold) } : {}),
        ...(input.status != null
          ? { status: String(input.status).toLowerCase() === "hidden" ? ProductStatus.HIDDEN : ProductStatus.ACTIVE }
          : {}),
        ...(input.stripeProductId !== undefined ? { stripeProductId: input.stripeProductId || null } : {}),
        ...(replacementPriceId ? { stripeDefaultPriceId: replacementPriceId }
          : input.stripeDefaultPriceId !== undefined ? { stripeDefaultPriceId: input.stripeDefaultPriceId || null } : {}),
        ...(input.creditEligible !== undefined
          ? { creditEligible: input.creditEligible === true || input.creditEligible === "true" }
          : {}),
        ...(input.maxPerOrder !== undefined ? { maxPerOrder: parseMaxPerOrder(input.maxPerOrder) } : {}),
        ...(input.excludeFromDiscounts !== undefined
          ? { excludeFromDiscounts: input.excludeFromDiscounts === true || input.excludeFromDiscounts === "true" }
          : {}),
      };

      if (priceChanged) {
        const result = await tx.product.updateMany({
          where: {
            id: productId,
            priceCents: existing.priceCents,
            stripeDefaultPriceId: existing.stripeDefaultPriceId,
          },
          data,
        });
        if (result.count !== 1) throw new Error("Product price changed. Refresh and try again");
      } else {
        await tx.product.update({ where: { id: productId }, data });
      }

      if (priceChanged && primaryVariant) {
        const result = await tx.productVariant.updateMany({
          where: { id: primaryVariant.id, productId, stripePriceId: primaryVariant.stripePriceId },
          data: { priceCents: nextPriceCents, stripePriceId: replacementPriceId },
        });
        if (result.count !== 1) throw new Error("Product price changed. Refresh and try again");
      }

      if (stockChanged) {
        await tx.stockAuditLog.create({
          data: {
            productId,
            previousStockQty: existing.stockQty,
            newStockQty: nextStockQty,
            delta: nextStockQty - existing.stockQty,
            note: input.adjustmentNote || input.note || null,
            adjustedById: adminId,
          },
        });
      }

      return tx.product.findUniqueOrThrow({ where: { id: productId } });
    });
  } catch (error) {
    if (priceChanged && replacementPriceId && existing.stripeProductId) {
      await reconcileStripeDefaultPrice(
        productId, existing.stripeProductId, replacementPriceId,
        existing.stripeDefaultPriceId, previousStripeDefaultPriceId,
      ).catch((reconcileError) => console.error("[updateProductPrice] Stripe default reconciliation failed:", reconcileError));
    }
    throw error;
  }

  if (input.name != null || input.description != null) {
    syncProductToJson({
      vendor: existing.vendor,
      oldName: existing.name,
      newName: input.name != null ? product.name : undefined,
      newDescription: input.description != null ? product.description : undefined,
    });
  }

  return getProductById(product.id);
}

export async function updateProductVariantPrice(productId: string, variantId: string, price: unknown) {
  const amountCents = validateProductPrice(price);
  const product = await prisma.product.findUnique({
    where: { id: productId },
    include: { variants: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });
  if (!product) throw new Error("Product not found");
  const variant = product.variants.find((item) => item.id === variantId);
  if (!variant) throw new Error("Variant not found");
  if (variant.priceCents === amountCents) return getProductById(productId);
  const isPrimary = product.variants[0]?.id === variantId;
  if (isPrimary && !product.stripeDefaultPriceId) {
    throw new Error("Configure the Stripe product and price before changing its price");
  }

  const replacementPriceId = await createReplacementStripePrice(
    productId, product.stripeProductId, variant.stripePriceId, amountCents, variantId,
  );
  const previousStripeDefaultPriceId = isPrimary && product.stripeProductId
    ? await setStripeDefaultPrice(product.stripeProductId, replacementPriceId)
    : null;

  try {
    await prisma.$transaction(async (tx) => {
      const result = await tx.productVariant.updateMany({
        where: { id: variantId, productId, stripePriceId: variant.stripePriceId },
        data: { priceCents: amountCents, stripePriceId: replacementPriceId },
      });
      if (result.count !== 1) throw new Error("Product price changed. Refresh and try again");
      if (isPrimary) {
        const productUpdate = await tx.product.updateMany({
          where: {
            id: productId,
            priceCents: product.priceCents,
            stripeDefaultPriceId: product.stripeDefaultPriceId,
          },
          data: { priceCents: amountCents, stripeDefaultPriceId: replacementPriceId },
        });
        if (productUpdate.count !== 1) throw new Error("Product price changed. Refresh and try again");
      }
    });
  } catch (error) {
    if (isPrimary && product.stripeProductId) {
      await reconcileStripeDefaultPrice(
        productId, product.stripeProductId, replacementPriceId,
        product.stripeDefaultPriceId, previousStripeDefaultPriceId,
      ).catch((reconcileError) => console.error("[updateProductPrice] Stripe default reconciliation failed:", reconcileError));
    }
    throw error;
  }

  return getProductById(productId);
}

export async function updateProductVariantStock(
  productId: string,
  variantId: string,
  adminId: string,
  stockQty: number,
  note?: string,
) {
  const variant = await prisma.productVariant.findUnique({ where: { id: variantId } });
  if (!variant || variant.productId !== productId) throw new Error("Variant not found");

  const previousStockQty = variant.stockQty ?? 0;
  const nextStockQty = Number(stockQty);
  const stockChanged = nextStockQty !== previousStockQty;

  await prisma.$transaction(async (tx) => {
    await tx.productVariant.update({
      where: { id: variantId },
      data: { stockQty: nextStockQty },
    });

    if (stockChanged) {
      await tx.stockAuditLog.create({
        data: {
          productId,
          variantId,
          previousStockQty,
          newStockQty: nextStockQty,
          delta: nextStockQty - previousStockQty,
          note: note || null,
          adjustedById: adminId,
        },
      });
    }
  });

  return getProductById(productId);
}

export async function updateProductStatus(productId: string, status: string) {
  const product = await prisma.product.update({
    where: { id: productId },
    data: { status: status.toLowerCase() === "hidden" ? ProductStatus.HIDDEN : ProductStatus.ACTIVE },
    include: { variants: true, images: { orderBy: { sortOrder: "asc" } } },
  });
  return formatProduct(product);
}

export async function updateProductStock(productId: string, adminId: string, stockQty: number, note?: string) {
  return updateProduct(productId, adminId, { stockQty, adjustmentNote: note });
}

export async function getLowStockProducts(threshold = 5) {
  const safeThreshold = Math.max(0, Number(threshold) || 5);
  const products = await prisma.product.findMany({
    where: { stockQty: { lte: safeThreshold } },
    orderBy: [{ stockQty: "asc" }, { name: "asc" }],
    include: { images: { orderBy: { sortOrder: "asc" }, take: 1 } },
  });
  return products.map(formatProduct);
}

// Collections live in collection.service.ts (stored, admin-editable).

// Product.stockQty is available-to-sell stock and is deducted when payment clears.
// Committed units remain physically on hand until fulfillment, so on-hand stock is
// available plus paid, unfulfilled units rather than subtracting them a second time.
export async function getInventory() {
  const [products, committedRows] = await Promise.all([
    prisma.product.findMany({
      orderBy: { name: "asc" },
      include: { images: { orderBy: { sortOrder: "asc" }, take: 1 } },
    }),
    prisma.orderItem.groupBy({
      by: ["productId"],
      where: {
        productId: { not: null },
        order: {
          status: { not: CommerceOrderStatus.CANCELLED },
          paidAt: { not: null },
          fulfillmentStatus: { not: FulfillmentStatus.FULFILLED },
        },
      },
      _sum: { quantity: true },
    }),
  ]);

  const committedByProduct = new Map(committedRows.map((row) => [row.productId as string, row._sum.quantity ?? 0]));

  return products.map((product) => {
    const available = product.stockQty;
    const committed = committedByProduct.get(product.id) ?? 0;
    const onHand = available + committed;
    return {
      id: product.id,
      name: product.name,
      sku: product.sku,
      imageUrl: formatProduct(product).imageUrl,
      unavailable: 0,
      committed,
      available,
      onHand,
      incoming: 0,
      lowStockThreshold: product.lowStockThreshold,
    };
  });
}

async function restoreCancelledOrderStock(tx: any, order: { paidAt: Date | null; items: any[] }) {
  if (!order.paidAt) return;

  const productQuantities = new Map<string, number>();
  const variantQuantities = new Map<string, number>();
  for (const item of order.items) {
    if (item.productId) {
      productQuantities.set(item.productId, (productQuantities.get(item.productId) ?? 0) + item.quantity);
    }
    if (item.variantId) {
      variantQuantities.set(item.variantId, (variantQuantities.get(item.variantId) ?? 0) + item.quantity);
    }
  }

  for (const [productId, quantity] of productQuantities) {
    await tx.product.updateMany({ where: { id: productId }, data: { stockQty: { increment: quantity } } });
  }
  for (const [variantId, quantity] of variantQuantities) {
    const variant = await tx.productVariant.findUnique({ where: { id: variantId } });
    if (variant?.stockQty != null) {
      await tx.productVariant.update({ where: { id: variantId }, data: { stockQty: { increment: quantity } } });
    }
  }
}

async function releaseReservedOrderCredits(tx: any, orderId: string) {
  return releaseCreditReservation(tx, orderId);
}

export async function getOrders(filters: OrderFilters = {}) {
  const { page, limit, skip } = normalizePage(filters.page, filters.limit);
  const where = buildOrderWhere(filters);
  const [items, total] = await Promise.all([
    prisma.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
      include: { items: true },
    }),
    prisma.order.count({ where }),
  ]);

  return {
    items: items.map(formatOrderSummary),
    total,
    page,
    limit,
    hasMore: skip + items.length < total,
  };
}

export async function getRecentOrders(limit = 10) {
  const orders = await prisma.order.findMany({
    where: { archivedAt: null },
    orderBy: { createdAt: "desc" },
    take: Math.min(50, Math.max(1, Number(limit) || 10)),
    include: { items: true },
  });
  return orders.map(formatOrderSummary);
}

export async function getOrderCounts(dateFilterType?: DateFilterType) {
  if (dateFilterType) {
    return prisma.order.count({ where: buildOrderWhere({ dateFilterType }) });
  }

  const [ordersToday, ordersThisWeek] = await Promise.all([
    prisma.order.count({ where: buildOrderWhere({ dateFilterType: "today" }) }),
    prisma.order.count({ where: buildOrderWhere({ dateFilterType: "this_week" }) }),
  ]);
  return { ordersToday, ordersThisWeek };
}

export async function getOrderById(orderId: string, userId?: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, ...(userId ? { userId } : {}) },
    include: {
      // The product (and its first photo) so each line can show a picture. A deleted product
      // leaves productId null, and that line simply has no photo.
      items: { include: { product: { include: { images: { orderBy: { sortOrder: "asc" }, take: 1 } } } } },
      refunds: { orderBy: { createdAt: "desc" } },
      shippingLabels: { orderBy: { createdAt: "desc" } },
      statusHistory: { orderBy: { createdAt: "desc" } },
      shipmentEvents: { orderBy: { occurredAt: "desc" } },
    },
  });
  if (!order) throw new Error("Order not found");
  return formatOrderDetail(order);
}

/** Admin view of an order: the detail plus staff-only notes. Never use this on a customer route. */
export async function getAdminOrderById(orderId: string) {
  const [detail, notes] = await Promise.all([
    getOrderById(orderId),
    prisma.orderNote.findMany({
      where: { orderId },
      orderBy: { createdAt: "desc" },
      include: { author: { select: { fullName: true } } },
    }),
  ]);
  return { ...detail, adminNotes: notes.map(formatOrderNote) };
}

function formatOrderNote(note: { id: string; body: string; createdAt: Date; authorId: string | null; author: { fullName: string } | null }) {
  return {
    id: note.id,
    body: note.body,
    createdAt: note.createdAt,
    authorId: note.authorId,
    authorName: note.author?.fullName ?? "Former staff",
  };
}

const ORDER_NOTE_MAX_LENGTH = 2000;

export async function addOrderNote(orderId: string, authorId: string, body: unknown) {
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) throw new Error("Note can't be empty");
  if (text.length > ORDER_NOTE_MAX_LENGTH) throw new Error(`Note must be ${ORDER_NOTE_MAX_LENGTH} characters or fewer`);
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
  if (!order) throw new Error("Order not found");
  const note = await prisma.orderNote.create({
    data: { orderId, authorId, body: text },
    include: { author: { select: { fullName: true } } },
  });
  return formatOrderNote(note);
}

/** Only the note's author can delete it, matching the apps, which show Delete on your own notes only. */
export async function deleteOrderNote(orderId: string, noteId: string, userId: string) {
  const note = await prisma.orderNote.findFirst({ where: { id: noteId, orderId } });
  if (!note) throw new Error("Note not found");
  if (note.authorId !== userId) throw new Error("You can only delete your own notes");
  await prisma.orderNote.delete({ where: { id: noteId } });
}

export async function updateOrderStatus(orderId: string, adminId: string, input: any) {
  const current = await prisma.order.findUnique({ where: { id: orderId } });
  if (!current) throw new Error("Order not found");
  const status = input.status ? normalizeOrderStatus(input.status) : undefined;
  if (input.status && !status) throw new Error("Invalid order status");
  if (!status) throw new Error("Order status is required");
  if (input.verificationStatus) throw new Error("Use the verification route to verify an order");
  if (status !== CommerceOrderStatus.SHIPPED && status !== CommerceOrderStatus.DELIVERED &&
      (input.fulfillmentStatus || input.deliveryStatus)) {
    throw new Error("Fulfillment and delivery statuses are managed by the order status");
  }
  if (status === CommerceOrderStatus.SHIPPED &&
      ((input.fulfillmentStatus && input.fulfillmentStatus !== FulfillmentStatus.FULFILLED) ||
       (input.deliveryStatus && input.deliveryStatus !== DeliveryStatus.IN_TRANSIT))) {
    throw new Error("Invalid fulfillment or delivery status for a shipped order");
  }
  if (status === CommerceOrderStatus.DELIVERED &&
      ((input.fulfillmentStatus && input.fulfillmentStatus !== FulfillmentStatus.FULFILLED) ||
       (input.deliveryStatus && input.deliveryStatus !== DeliveryStatus.DELIVERED))) {
    throw new Error("Invalid fulfillment or delivery status for a delivered order");
  }
  if (status === CommerceOrderStatus.CANCELLED) {
    throw new Error("Use the cancellation route to cancel and refund an order");
  }

  if (current.status === CommerceOrderStatus.CANCELLED && status) {
    throw new Error("Cancelled order status cannot be changed");
  }
  if (current.status === CommerceOrderStatus.DELIVERED && status && status !== CommerceOrderStatus.DELIVERED) {
    throw new Error("Delivered order status cannot be changed");
  }
  if (status && current.paymentStatus !== CommercePaymentStatus.PAID) {
    throw new Error("Only paid orders can advance through fulfillment");
  }
  if (status === CommerceOrderStatus.PENDING && current.status !== CommerceOrderStatus.PENDING) {
    throw new Error("Order cannot return to pending from its current status");
  }
  if (status === CommerceOrderStatus.PROCESSING && current.paymentStatus !== CommercePaymentStatus.PAID) {
    throw new Error("Order must be paid before processing");
  }
  if (status === CommerceOrderStatus.PROCESSING &&
      current.status !== CommerceOrderStatus.PENDING && current.status !== CommerceOrderStatus.PROCESSING) {
    throw new Error("Order cannot return to processing from its current status");
  }
  if (status === CommerceOrderStatus.SHIPPED) {
    if (current.paymentStatus !== CommercePaymentStatus.PAID) {
      throw new Error("Order must be paid before shipping");
    }
    if (current.verificationStatus !== OrderVerificationStatus.VERIFIED) {
      throw new Error("Order must be verified before shipping");
    }
    if (!current.trackingNumber) throw new Error("Tracking is required before shipping");
    if (current.status !== CommerceOrderStatus.PROCESSING && current.status !== CommerceOrderStatus.SHIPPED) {
      throw new Error("Order cannot be marked as shipped from its current status");
    }
  }
  if (
    status === CommerceOrderStatus.DELIVERED &&
    current.status !== CommerceOrderStatus.SHIPPED &&
    current.status !== CommerceOrderStatus.DELIVERED
  ) {
    throw new Error("Only a shipped order can be marked delivered");
  }
  const data: any = {
    status,
  };

  if (status === CommerceOrderStatus.SHIPPED) {
    data.fulfillmentStatus = FulfillmentStatus.FULFILLED;
    data.deliveryStatus = DeliveryStatus.IN_TRANSIT;
  }
  if (status === CommerceOrderStatus.DELIVERED) {
    data.fulfillmentStatus = FulfillmentStatus.FULFILLED;
    data.deliveryStatus = DeliveryStatus.DELIVERED;
  }

  if (data.status === CommerceOrderStatus.SHIPPED) data.shippedAt = new Date();
  if (data.status === CommerceOrderStatus.DELIVERED) data.deliveredAt = new Date();

  const order = await prisma.$transaction(async (tx) => {
    const updated = await tx.order.update({
      where: { id: orderId },
      data,
      include: { items: true },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: adminId,
        action: "status_update",
        note: input.note || null,
        status: data.status,
        fulfillmentStatus: data.fulfillmentStatus,
        deliveryStatus: data.deliveryStatus,
        verificationStatus: data.verificationStatus,
      },
    });
    return updated;
  });

  if (order.userId && status !== current.status) {
    const label = status.charAt(0) + status.slice(1).toLowerCase();
    void sendToUsers([order.userId], {
      title: `Order ${order.orderNumber} ${label}`,
      body: `Your order is now ${label.toLowerCase()}. Tap to view the details.`,
      data: { type: "order", orderId: order.id },
    });
  }

  return formatOrderSummary(order);
}

export async function updateOrderTracking(orderId: string, adminId: string, input: any) {
  const current = await prisma.order.findUnique({ where: { id: orderId } });
  if (!current) throw new Error("Order not found");
  if (current.paymentStatus !== CommercePaymentStatus.PAID) {
    throw new Error("Order must be paid before adding tracking");
  }
  if (current.verificationStatus !== OrderVerificationStatus.VERIFIED) {
    throw new Error("Order must be verified before adding tracking");
  }
  if (current.status === CommerceOrderStatus.CANCELLED || current.status === CommerceOrderStatus.DELIVERED) {
    throw new Error("Tracking cannot be changed for this order");
  }
  if (input.deliveryStatus && input.deliveryStatus !== DeliveryStatus.IN_TRANSIT) {
    throw new Error("Delivery status cannot be set through tracking");
  }
  if (!String(input.trackingNumber || "").trim()) {
    throw new Error("Tracking number is required");
  }

  const order = await prisma.$transaction(async (tx) => {
    const updated = await tx.order.update({
      where: { id: orderId },
      data: {
        trackingNumber: input.trackingNumber || null,
        courierName: input.courierName || input.carrier || null,
        trackingUrl: input.trackingUrl || null,
        ...(input.shippingMethod ? { shippingMethod: input.shippingMethod as ShippingMethod } : {}),
        deliveryStatus: DeliveryStatus.IN_TRANSIT,
      },
      include: { items: true },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: adminId,
        action: "tracking_update",
        note: input.note || null,
        deliveryStatus: updated.deliveryStatus,
      },
    });
    return updated;
  });
  return formatOrderSummary(order);
}

export async function verifyOrder(orderId: string, adminId: string, note?: string) {
  const current = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!current) throw new Error("Order not found");
  if (current.verificationStatus === OrderVerificationStatus.VERIFIED) return formatOrderSummary(current);
  if (current.paymentStatus !== CommercePaymentStatus.PAID) {
    throw new Error("Order must be paid before verification");
  }
  if (current.status === CommerceOrderStatus.CANCELLED || current.status === CommerceOrderStatus.DELIVERED) {
    throw new Error("Order cannot be verified in its current status");
  }

  const order = await prisma.$transaction(async (tx) => {
    const updated = await tx.order.update({
      where: { id: orderId },
      data: {
        verificationStatus: OrderVerificationStatus.VERIFIED,
        status: CommerceOrderStatus.PROCESSING,
        verifiedAt: new Date(),
        verifiedById: adminId,
      },
      include: { items: true },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: adminId,
        action: "verify",
        note: note || null,
        status: CommerceOrderStatus.PROCESSING,
        verificationStatus: OrderVerificationStatus.VERIFIED,
      },
    });
    return updated;
  });
  return formatOrderSummary(order);
}

export async function cancelOrder(orderId: string, adminId: string, input: any = {}) {
  const current = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true, shippingLabels: true },
  });
  if (!current) throw new Error("Order not found");
  if (current.status === CommerceOrderStatus.CANCELLED) return getAdminOrderById(orderId);
  if (current.status === CommerceOrderStatus.SHIPPED || current.status === CommerceOrderStatus.DELIVERED) {
    throw new Error("Shipped or delivered orders cannot be cancelled");
  }
  const hasActiveLabel = current.shippingLabels.some(
    (label) => label.status === ShippingLabelStatus.CREATED || label.status === ShippingLabelStatus.PRINTED,
  );
  if (hasActiveLabel) throw new Error("Void the shipping label before cancelling this order");

  const order = await prisma.$transaction(async (tx) => {
    const claimed = await tx.order.updateMany({
      where: {
        id: orderId,
        status: { notIn: [CommerceOrderStatus.CANCELLED, CommerceOrderStatus.SHIPPED, CommerceOrderStatus.DELIVERED] },
      },
      data: {
        status: CommerceOrderStatus.CANCELLED,
        cancelledAt: new Date(),
        cancellationReason: input.reason || null,
        cancellationNote: input.note || null,
      },
    });
    if (claimed.count === 0) return null;

    await restoreCancelledOrderStock(tx, current);
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: adminId,
        action: "cancel",
        note: input.note || input.reason || null,
        status: CommerceOrderStatus.CANCELLED,
      },
    });
    return tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
  });
  if (!order) return getAdminOrderById(orderId);
  return formatOrderSummary(order);
}

export async function refundOrder(orderId: string, adminId: string, input: any = {}) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { refunds: true, items: true },
  });
  if (!order) throw new Error("Order not found");
  if (
    order.paymentStatus !== CommercePaymentStatus.PAID &&
    order.paymentStatus !== CommercePaymentStatus.PARTIALLY_REFUNDED
  ) {
    throw new Error("Order is not refundable");
  }

  const successfulRefunds = order.refunds
    .filter((refund) => refund.status === OrderRefundStatus.SUCCEEDED);
  const previousRefundedCents = successfulRefunds
    .reduce((sum, refund) => sum + refund.amountCents, 0);
  const previousForfeitedCents = successfulRefunds
    .reduce((sum, refund) => sum + refund.forfeitedCreditCents, 0);
  const previousProcessedCents = previousRefundedCents + previousForfeitedCents;
  const remainingCents = order.totalAmountCents - previousProcessedCents;
  const requestedCents = input.amount != null ? fromDollars(Number(input.amount)) : remainingCents;
  const amountCents = Math.min(remainingCents, requestedCents ?? remainingCents);
  if (amountCents <= 0) throw new Error("Refund amount must be greater than zero");

  const fullRefund = amountCents >= remainingCents;
  const remainingCreditCents = Math.max(0,
    order.creditAppliedCents - order.creditRefundedCents - previousForfeitedCents,
  );
  const creditRefundCents = fullRefund
    ? remainingCreditCents
    : Math.min(remainingCreditCents, Math.floor(amountCents / 100) * 100);
  const cardRemainingCents = Math.max(0,
    (order.cardAmountCents ?? order.totalAmountCents - order.creditAppliedCents) -
    (previousRefundedCents - order.creditRefundedCents),
  );
  const stripeRefundCents = fullRefund ? cardRemainingCents : amountCents - creditRefundCents;
  if (stripeRefundCents < 0 || stripeRefundCents > cardRemainingCents ||
      stripeRefundCents + creditRefundCents !== amountCents) {
    throw new Error("Refund accounting is inconsistent for this order");
  }
  if (stripeRefundCents > 0 && !order.stripePaymentIntentId) {
    throw new Error("No card payment found for this order");
  }
  const stripeRefund = stripeRefundCents > 0
    ? await stripe.refunds.create(
        { payment_intent: order.stripePaymentIntentId!, amount: stripeRefundCents, reason: input.stripeReason },
        { idempotencyKey: `refund-order-${order.id}-${previousProcessedCents}-${amountCents}` },
      )
    : null;

  const nextPaymentStatus = fullRefund
    ? CommercePaymentStatus.REFUNDED : CommercePaymentStatus.PARTIALLY_REFUNDED;

  await prisma.$transaction(async (tx) => {
    let restoredCreditCents = 0;
    if (creditRefundCents > 0 && order.userId) {
      const restoredAmount = await restoreOrderCredits(tx, order.id, creditRefundCents / 100);
      restoredCreditCents = Math.round(restoredAmount * 100);
      if (restoredAmount > 0) {
        await tx.creditTransaction.create({
          data: {
            userId: order.userId,
            type: CreditTransactionType.RESTORED,
            amount: restoredAmount,
            description: `Credit restored from refund for order ${order.orderNumber}`,
            referenceId: order.id,
          },
        });
      }
    }
    await tx.orderRefund.create({
      data: {
        orderId,
        amountCents: stripeRefundCents + restoredCreditCents,
        forfeitedCreditCents: creditRefundCents - restoredCreditCents,
        reason: input.reason || null,
        status: OrderRefundStatus.SUCCEEDED,
        stripeRefundId: stripeRefund?.id ?? null,
        requestedById: adminId,
      },
    });
    await tx.order.update({
      where: { id: orderId },
      data: {
        paymentStatus: nextPaymentStatus,
        creditRefundedCents: { increment: restoredCreditCents },
        refundedAt: nextPaymentStatus === CommercePaymentStatus.REFUNDED ? new Date() : order.refundedAt,
      },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: adminId,
        action: "refund",
        note: input.reason || null,
        paymentStatus: nextPaymentStatus,
      },
    });
  });

  return getAdminOrderById(orderId);
}

export async function requestOrderCancellation(orderId: string, userId: string, reason?: string) {
  const order = await prisma.order.findFirst({ where: { id: orderId, userId } });
  if (!order) throw new Error("Order not found");
  if (order.status !== CommerceOrderStatus.PENDING && order.status !== CommerceOrderStatus.PROCESSING) {
    throw new Error("This order can no longer be cancelled — it has already shipped, been delivered, or was cancelled.");
  }
  if (order.cancellationRequested) throw new Error("A cancellation request is already pending for this order.");

  await prisma.$transaction(async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: {
        cancellationRequested: true,
        cancellationRequestedAt: new Date(),
        cancellationRequestReason: reason || null,
      },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: userId,
        action: "cancellation_requested",
        note: reason || null,
      },
    });
  });

  return getOrderById(orderId, userId);
}

export async function approveCancellationRequest(orderId: string, adminId: string, note?: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true, shippingLabels: true },
  });
  if (!order) throw new Error("Order not found");
  if (!order.cancellationRequested) throw new Error("No pending cancellation request for this order.");
  const hasActiveLabel = order.shippingLabels.some(
    (label) => label.status === ShippingLabelStatus.CREATED || label.status === ShippingLabelStatus.PRINTED,
  );
  if (hasActiveLabel) throw new Error("Void the shipping label before cancelling this order");

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.order.updateMany({
      where: {
        id: orderId,
        cancellationRequested: true,
        status: { notIn: [CommerceOrderStatus.CANCELLED, CommerceOrderStatus.SHIPPED, CommerceOrderStatus.DELIVERED] },
      },
      data: {
        status: CommerceOrderStatus.CANCELLED,
        cancelledAt: new Date(),
        cancellationReason: "Cancellation request approved",
        cancellationNote: note || null,
        cancellationRequested: false,
      },
    });
    if (claimed.count === 0) throw new Error("Order cancellation could not be approved");

    await restoreCancelledOrderStock(tx, order);
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: adminId,
        action: "cancellation_approved",
        note: note || null,
        status: CommerceOrderStatus.CANCELLED,
      },
    });
  });

  const isRefundable =
    (order.paymentStatus === CommercePaymentStatus.PAID ||
      order.paymentStatus === CommercePaymentStatus.PARTIALLY_REFUNDED);
  if (isRefundable) {
    return refundOrder(orderId, adminId, { reason: "Refund for approved cancellation" });
  }

  return getAdminOrderById(orderId);
}

export async function declineCancellationRequest(orderId: string, adminId: string, note?: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("Order not found");
  if (!order.cancellationRequested) throw new Error("No pending cancellation request for this order.");

  await prisma.$transaction(async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: { cancellationRequested: false },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: adminId,
        action: "cancellation_declined",
        note: note || null,
      },
    });
  });

  return getAdminOrderById(orderId);
}

export async function archiveOrder(orderId: string, adminId: string, note?: string) {
  const order = await prisma.$transaction(async (tx) => {
    const updated = await tx.order.update({
      where: { id: orderId },
      data: { archivedAt: new Date() },
      include: { items: true },
    });
    await tx.orderStatusHistory.create({
      data: { orderId, updatedById: adminId, action: "archive", note: note || null },
    });
    return updated;
  });
  return formatOrderSummary(order);
}

export async function unarchiveOrder(orderId: string, adminId: string, note?: string) {
  const order = await prisma.$transaction(async (tx) => {
    const existing = await tx.order.findUnique({ where: { id: orderId }, select: { archivedAt: true } });
    if (!existing) throw new Error("Order not found");
    if (!existing.archivedAt) throw new Error("Order is not archived");
    const updated = await tx.order.update({
      where: { id: orderId },
      data: { archivedAt: null },
      include: { items: true },
    });
    await tx.orderStatusHistory.create({
      data: { orderId, updatedById: adminId, action: "unarchive", note: note || null },
    });
    return updated;
  });
  return formatOrderSummary(order);
}

export async function getDuplicateOrderPayload(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true },
  });
  if (!order) throw new Error("Order not found");
  return {
    customer: {
      name: order.customerName,
      email: order.customerEmail,
      phone: order.customerPhone,
    },
    shippingAddress: {
      address1: order.shippingAddress1,
      address2: order.shippingAddress2,
      city: order.shippingCity,
      state: order.shippingState,
      zipCode: order.shippingZipCode,
      country: order.shippingCountry,
    },
    items: order.items.map((item) => ({
      productId: item.productId,
      variantId: item.variantId,
      quantity: item.quantity,
    })),
  };
}

export async function getCustomers(input: PaginationInput & { search?: string; role?: string } = {}) {
  const { page, limit, skip } = normalizePage(input.page, input.limit);
  const search = input.search?.trim();
  const roleMap: Record<string, Role> = {
    normal_user: Role.USER,
    medical_professional: Role.MED,
    sales_rep: Role.SALES_REP,
    admin: Role.ADMIN,
  };
  // "customers" is additive to roleMap: paying customers only (USER + MED), excluding
  // internal staff (SALES_REP, ADMIN) that "all"/undefined would otherwise include.
  const roleFilter =
    input.role === "customers"
      ? { in: [Role.USER, Role.MED] }
      : input.role && input.role !== "all"
        ? roleMap[input.role]
        : undefined;

  const where: any = {
    ...(roleFilter ? { role: roleFilter } : {}),
    ...(search
      ? {
          OR: [
            { fullName: { contains: search, mode: "insensitive" } },
            { email: { contains: search, mode: "insensitive" } },
            { phoneNumber: { contains: search, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const [items, total, orderSums, trainingSums] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
      include: { _count: { select: { commerceOrders: true } } },
    }),
    prisma.user.count({ where }),
    // Product purchases — Order.totalAmountCents is in cents.
    prisma.order.groupBy({
      by: ["userId"],
      where: { userId: { not: null }, paymentStatus: CommercePaymentStatus.PAID },
      _sum: { totalAmountCents: true },
    }),
    // Training program registrations — Enrollment.paidAmount is already in dollars.
    prisma.enrollment.groupBy({
      by: ["userId"],
      where: { paymentStatus: PaymentStatus.COMPLETED },
      _sum: { paidAmount: true },
    }),
  ]);

  const orderSpendByUser = new Map(orderSums.map((row) => [row.userId as string, row._sum.totalAmountCents ?? 0]));
  const trainingSpendByUser = new Map(trainingSums.map((row) => [row.userId, row._sum.paidAmount ?? 0]));

  return {
    items: items.map((user) => {
      const orderSpend = toDollars(orderSpendByUser.get(user.id) ?? 0);
      const trainingSpend = trainingSpendByUser.get(user.id) ?? 0;
      const location = [user.city, user.stateProvince, user.country].filter(Boolean).join(", ");
      return {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phoneNumber,
        role: roleToCustomerRole(user.role),
        createdAt: user.createdAt,
        accountStatus: accountStatusToDisplay(user.accountStatus),
        profilePicturePath: user.profilePicturePath ?? null,
        orderCount: user._count.commerceOrders,
        amountSpent: orderSpend + trainingSpend,
        location: location || null,
      };
    }),
    total,
    page,
    limit,
    hasMore: skip + items.length < total,
  };
}

export async function getCustomerById(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      commerceOrders: {
        orderBy: { createdAt: "desc" },
        include: { items: true },
      },
    },
  });
  if (!user) throw new Error("User not found");

  const paidOrders = user.commerceOrders.filter((order) => order.paymentStatus === CommercePaymentStatus.PAID);
  const totalSpent = paidOrders.reduce((sum, order) => sum + order.totalAmountCents, 0);

  return {
    customer: {
      id: user.id,
      name: user.fullName,
      email: user.email,
      phone: user.phoneNumber,
      role: roleToCustomerRole(user.role),
      accountStatus: accountStatusToDisplay(user.accountStatus),
      createdAt: user.createdAt,
      profilePicturePath: user.profilePicturePath ?? null,
    },
    totalOrders: user.commerceOrders.length,
    totalSpent: toDollars(totalSpent),
    orderHistory: user.commerceOrders.map(formatOrderSummary),
  };
}

export async function getRevenueSummary(input: DateRangeInput = {}) {
  const range = dateRangeFromFilter(input);
  const orders = await prisma.order.findMany({
    where: {
      paymentStatus: CommercePaymentStatus.PAID,
      createdAt: { gte: range.startDate, lte: range.endDate },
    },
  });

  const buckets = new Map<string, { amount: number; orderCount: number }>();
  const weekly = input.filterType !== "monthly";
  const timeZone = reportTimeZone(input.timeZone);
  for (const order of orders) {
    const date = new Date(order.createdAt);
    const label = weekly
      ? date.toLocaleDateString("en-US", { weekday: "short", timeZone })
      : `Wk ${Math.ceil(dayOfMonthIn(date, timeZone) / 7)}`;
    const current = buckets.get(label) ?? { amount: 0, orderCount: 0 };
    current.amount += order.totalAmountCents;
    current.orderCount += 1;
    buckets.set(label, current);
  }

  return {
    totalRevenue: toDollars(orders.reduce((sum, order) => sum + order.totalAmountCents, 0)),
    currency: "USD",
    dateRange: range,
    filterType: input.filterType ?? "weekly",
    paidOrderCount: orders.length,
    breakdown: Array.from(buckets.entries()).map(([label, data]) => ({
      label,
      amount: toDollars(data.amount),
      orderCount: data.orderCount,
    })),
  };
}

async function getFinancialTotals(startDate: Date, endDate: Date) {
  const [orders, refunds] = await Promise.all([
    prisma.order.findMany({
      where: {
        paidAt: { gte: startDate, lte: endDate },
        paymentStatus: {
          in: [
            CommercePaymentStatus.PAID,
            CommercePaymentStatus.PARTIALLY_REFUNDED,
            CommercePaymentStatus.REFUNDED,
          ],
        },
      },
      select: {
        totalAmountCents: true,
        cardAmountCents: true,
        creditAppliedCents: true,
      },
    }),
    prisma.orderRefund.aggregate({
      where: {
        status: OrderRefundStatus.SUCCEEDED,
        createdAt: { gte: startDate, lte: endDate },
      },
      _sum: { amountCents: true, forfeitedCreditCents: true },
    }),
  ]);

  const grossSalesCents = orders.reduce((sum, order) => sum + order.totalAmountCents, 0);
  const cardCollectedCents = orders.reduce(
    (sum, order) => sum + (order.cardAmountCents ?? order.totalAmountCents - order.creditAppliedCents),
    0,
  );
  const creditsRedeemedCents = orders.reduce((sum, order) => sum + order.creditAppliedCents, 0);
  const refundsCents = refunds._sum.amountCents ?? 0;
  const forfeitedCreditsCents = refunds._sum.forfeitedCreditCents ?? 0;
  const paidOrders = orders.length;

  return {
    grossSales: toDollars(grossSalesCents),
    cardCollected: toDollars(cardCollectedCents),
    creditsRedeemed: toDollars(creditsRedeemedCents),
    refunds: toDollars(refundsCents),
    forfeitedCredits: toDollars(forfeitedCreditsCents),
    netSales: toDollars(grossSalesCents - refundsCents - forfeitedCreditsCents),
    paidOrders,
    averageOrderValue: paidOrders ? toDollars(Math.round(grossSalesCents / paidOrders)) : 0,
  };
}

export async function getFinancialSummary(input: DateRangeInput = {}) {
  const range = dateRangeFromFilter(input);
  const duration = range.endDate.getTime() - range.startDate.getTime();
  const previousEnd = new Date(range.startDate.getTime() - 1);
  const previousStart = new Date(previousEnd.getTime() - duration);

  const [current, previous] = await Promise.all([
    getFinancialTotals(range.startDate, range.endDate),
    getFinancialTotals(previousStart, previousEnd),
  ]);

  return {
    currency: "USD",
    dateRange: {
      startDate: range.startDate.toISOString(),
      endDate: range.endDate.toISOString(),
    },
    filterType: input.filterType ?? "weekly",
    ...current,
    previousPeriod: {
      grossSales: previous.grossSales,
      netSales: previous.netSales,
      paidOrders: previous.paidOrders,
    },
  };
}

export async function getSalesReport(input: DateRangeInput = {}) {
  const range = dateRangeFromFilter(input);
  const previousStart = new Date(range.startDate);
  const previousEnd = new Date(range.endDate);
  const duration = range.endDate.getTime() - range.startDate.getTime();
  previousStart.setTime(previousStart.getTime() - duration);
  previousEnd.setTime(previousEnd.getTime() - duration);

  const [currentOrders, previousOrders] = await Promise.all([
    prisma.order.findMany({
      where: { paymentStatus: CommercePaymentStatus.PAID, createdAt: { gte: range.startDate, lte: range.endDate } },
    }),
    prisma.order.findMany({
      where: { paymentStatus: CommercePaymentStatus.PAID, createdAt: { gte: previousStart, lte: previousEnd } },
    }),
  ]);

  const buckets = new Map<string, { revenue: number; orderCount: number }>();
  const timeZone = reportTimeZone(input.timeZone);
  for (const order of currentOrders) {
    const label = new Date(order.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone });
    const current = buckets.get(label) ?? { revenue: 0, orderCount: 0 };
    current.revenue += order.totalAmountCents;
    current.orderCount += 1;
    buckets.set(label, current);
  }

  const totalRevenueCents = currentOrders.reduce((sum, order) => sum + order.totalAmountCents, 0);
  const previousRevenueCents = previousOrders.reduce((sum, order) => sum + order.totalAmountCents, 0);

  return {
    startDate: range.startDate.toISOString(),
    endDate: range.endDate.toISOString(),
    filterType: input.filterType ?? "weekly",
    totalRevenue: toDollars(totalRevenueCents),
    totalOrders: currentOrders.length,
    averageOrderValue: currentOrders.length ? toDollars(Math.round(totalRevenueCents / currentOrders.length)) : 0,
    salesByDay: Array.from(buckets.entries()).map(([date, data]) => ({
      date,
      revenue: toDollars(data.revenue),
      orderCount: data.orderCount,
    })),
    previousRevenue: toDollars(previousRevenueCents),
    previousOrders: previousOrders.length,
    timeZone,
  };
}

export async function getOrdersBreakdown(input: { startDate?: string; endDate?: string } = {}) {
  const createdAt = dateWhere(input);
  const orders = await prisma.order.findMany({
    where: { ...(createdAt ? { createdAt } : {}) },
    select: { status: true, paymentStatus: true },
  });

  const statusCounts = {
    pending: 0,
    processing: 0,
    shipped: 0,
    delivered: 0,
    cancelled: 0,
    refunded: 0,
  };

  for (const order of orders) {
    if (
      order.paymentStatus === CommercePaymentStatus.REFUNDED ||
      order.paymentStatus === CommercePaymentStatus.PARTIALLY_REFUNDED
    ) {
      statusCounts.refunded += 1;
      continue;
    }
    const key = order.status.toLowerCase() as keyof typeof statusCounts;
    statusCounts[key] += 1;
  }

  return {
    statusCounts,
    totalOrders: orders.length,
    dateRange: input.startDate && input.endDate ? { startDate: input.startDate, endDate: input.endDate } : null,
  };
}

export async function getTopProducts(input: { sortBy?: "quantity" | "revenue"; limit?: number; startDate?: string; endDate?: string } = {}) {
  const createdAt = dateWhere(input);
  const items = await prisma.orderItem.findMany({
    where: {
      order: {
        paymentStatus: {
          in: [CommercePaymentStatus.PAID, CommercePaymentStatus.PARTIALLY_REFUNDED],
        },
        ...(createdAt ? { createdAt } : {}),
      },
    },
    include: {
      product: { include: { images: { orderBy: { sortOrder: "asc" }, take: 1 } } },
    },
  });

  const grouped = new Map<string, any>();
  for (const item of items) {
    const key = item.productId ?? item.productName;
    const current = grouped.get(key) ?? {
      productId: item.productId,
      productName: item.productName,
      // Same photo lookup as the product list (covers photos stored as an asset folder).
      imageUrl: item.product ? formatProduct(item.product).imageUrl ?? undefined : undefined,
      quantitySold: 0,
      totalRevenue: 0,
      category: item.product?.category ?? "",
    };
    current.quantitySold += item.quantity;
    current.totalRevenue += item.lineTotalCents;
    grouped.set(key, current);
  }

  const sortBy = input.sortBy ?? "quantity";
  return Array.from(grouped.values())
    .sort((a, b) => (sortBy === "revenue" ? b.totalRevenue - a.totalRevenue : b.quantitySold - a.quantitySold))
    .slice(0, Math.min(50, Math.max(1, Number(input.limit) || 10)))
    .map((product) => ({ ...product, totalRevenue: toDollars(product.totalRevenue) }));
}

export async function getShippingLabels(input: PaginationInput & { status?: string; carrier?: string; startDate?: string; endDate?: string } = {}) {
  const { page, limit, skip } = normalizePage(input.page, input.limit);
  const createdAt = dateWhere(input);
  const where: any = {
    ...(input.status && input.status !== "all" ? { status: input.status as ShippingLabelStatus } : {}),
    ...(input.carrier ? { carrier: { equals: input.carrier, mode: "insensitive" } } : {}),
    ...(createdAt ? { createdAt } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.shippingLabel.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
      include: { order: { include: { items: true } } },
    }),
    prisma.shippingLabel.count({ where }),
  ]);

  return {
    items: items.map((label) => ({
      id: label.id,
      orderId: label.orderId,
      orderNumber: label.order.orderNumber,
      customerName: label.order.customerName,
      items: label.order.items.reduce((sum, item) => sum + item.quantity, 0),
      cost: label.costCents == null ? null : toDollars(label.costCents),
      currency: label.currency,
      status: label.status.toLowerCase(),
      shippingMethod: label.shippingMethod,
      carrier: label.carrier,
      trackingNumber: label.trackingNumber,
      trackingUrl: label.trackingUrl,
      labelUrl: label.labelUrl,
      deliveryStatus: label.order.deliveryStatus.toLowerCase(),
      printedAt: label.printedAt,
      createdAt: label.createdAt,
    })),
    total,
    page,
    limit,
    hasMore: skip + items.length < total,
  };
}

export async function getShippingLabelById(labelId: string) {
  const label = await prisma.shippingLabel.findUnique({
    where: { id: labelId },
    include: { order: { include: { items: true } } },
  });
  if (!label) throw new Error("Shipping label not found");
  return {
    id: label.id,
    orderId: label.orderId,
    orderNumber: label.order.orderNumber,
    customerName: label.order.customerName,
    items: label.order.items.reduce((sum, item) => sum + item.quantity, 0),
    cost: label.costCents == null ? null : toDollars(label.costCents),
    currency: label.currency,
    status: label.status.toLowerCase(),
    shippingMethod: label.shippingMethod,
    carrier: label.carrier,
    serviceCode: label.serviceCode,
    trackingNumber: label.trackingNumber,
    trackingUrl: label.trackingUrl,
    labelUrl: label.labelUrl,
    labelFormat: label.labelFormat,
    shipmentId: label.shipmentId,
    rateId: label.rateId,
    deliveryStatus: label.order.deliveryStatus.toLowerCase(),
    printedAt: label.printedAt,
    voidedAt: label.voidedAt,
    createdAt: label.createdAt,
  };
}

export async function createShippingLabel(orderId: string, adminId: string, input: any) {
  const label = await prisma.$transaction(async (tx) => {
    const created = await tx.shippingLabel.create({
      data: {
        orderId,
        status: input.status ? (input.status as ShippingLabelStatus) : ShippingLabelStatus.CREATED,
        shippingMethod: input.shippingMethod as ShippingMethod | undefined,
        carrier: input.carrier || "UPS",
        serviceCode: input.serviceCode || null,
        trackingNumber: input.trackingNumber || null,
        trackingUrl: input.trackingUrl || null,
        labelUrl: input.labelUrl || null,
        labelFormat: input.labelFormat || null,
        shipmentId: input.shipmentId || null,
        rateId: input.rateId || null,
        costCents: input.cost != null ? fromDollars(Number(input.cost)) : null,
        requestedById: adminId,
      },
    });
    await tx.order.update({
      where: { id: orderId },
      data: {
        deliveryStatus: DeliveryStatus.LABEL_CREATED,
        trackingNumber: input.trackingNumber || undefined,
        trackingUrl: input.trackingUrl || undefined,
        courierName: input.carrier || "UPS",
        shippingMethod: input.shippingMethod as ShippingMethod | undefined,
      },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        updatedById: adminId,
        action: "shipping_label_create",
        deliveryStatus: DeliveryStatus.LABEL_CREATED,
      },
    });
    return created;
  });
  return label;
}

const SHIPPING_LABELS_DIR = path.join(process.cwd(), "uploads", "shipping-labels");

// Calls the UPS Shipping API to actually book the shipment and generate a
// label + tracking number, then records it the same way createShippingLabel
// does (manual entry). Unlike the manual path, everything here comes from UPS.
export async function generateUpsShippingLabel(orderId: string, adminId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      items: { include: { product: true } },
      shippingLabels: { orderBy: { createdAt: "desc" } },
    },
  });
  if (!order) throw new Error("Order not found");

  const reusableLabel = order.shippingLabels.find(
    (label) => label.carrier === "UPS" &&
      (label.status === ShippingLabelStatus.CREATED || label.status === ShippingLabelStatus.PRINTED),
  );
  if (reusableLabel) return reusableLabel;

  if (order.paymentStatus !== CommercePaymentStatus.PAID) {
    throw new Error("Order must be paid before creating a shipping label");
  }
  if (order.verificationStatus !== OrderVerificationStatus.VERIFIED) {
    throw new Error("Order must be verified before creating a shipping label");
  }
  if (order.status !== CommerceOrderStatus.PROCESSING) {
    throw new Error("Shipping label cannot be created for this order");
  }

  if (
    !order.shippingAddress1 ||
    !order.shippingCity ||
    !order.shippingState ||
    !order.shippingZipCode ||
    !order.shippingCountry
  ) {
    throw new Error("Shipping address is incomplete");
  }

  if (order.shippingMethod
    && order.shippingMethod !== ShippingMethod.GROUND
    && order.shippingMethod !== ShippingMethod.FREE_GROUND
    && order.shippingMethod !== ShippingMethod.SECOND_DAY_AIR) {
    throw new Error("Unsupported UPS shipping method");
  }
  const shippingMethod = order.shippingMethod === ShippingMethod.SECOND_DAY_AIR
    ? ShippingMethod.SECOND_DAY_AIR
    : ShippingMethod.GROUND;
  const activeKey = `UPS:${order.id}`;
  let pendingLabel;
  try {
    pendingLabel = await prisma.shippingLabel.create({
      data: {
        orderId,
        activeKey,
        status: ShippingLabelStatus.PENDING,
        shippingMethod,
        carrier: "UPS",
        requestedById: adminId,
      },
    });
  } catch (error) {
    const existing = await prisma.shippingLabel.findUnique({ where: { activeKey } });
    if (existing) {
      if (existing.status === ShippingLabelStatus.PENDING) {
        throw new Error("UPS label generation is already in progress");
      }
      return existing;
    }
    throw error;
  }

  try {
    const totalWeightLbs = order.items.reduce(
      (sum, item) => sum + (item.product?.weightLbs ?? UPS_DEFAULT_PACKAGE_WEIGHT_LBS) * item.quantity,
      0,
    );

    const shipment = await upsService.createShipment(
      {
        name: order.customerName,
        phone: order.customerPhone || undefined,
        address1: order.shippingAddress1,
        address2: order.shippingAddress2,
        city: order.shippingCity,
        state: order.shippingState,
        zipCode: order.shippingZipCode,
        country: order.shippingCountry,
      },
      totalWeightLbs,
      shippingMethod,
    );

    fs.mkdirSync(SHIPPING_LABELS_DIR, { recursive: true });
    const labelFilename = `${order.orderNumber}-${Date.now()}.gif`;
    fs.writeFileSync(path.join(SHIPPING_LABELS_DIR, labelFilename), Buffer.from(shipment.labelBase64, "base64"));
    const labelUrl = `uploads/shipping-labels/${labelFilename}`;

    const label = await prisma.$transaction(async (tx) => {
      const updatedLabel = await tx.shippingLabel.update({
        where: { id: pendingLabel.id },
        data: {
          status: ShippingLabelStatus.CREATED,
          serviceCode: shipment.serviceCode,
          trackingNumber: shipment.trackingNumber,
          trackingUrl: shipment.trackingUrl,
          labelUrl,
          labelFormat: shipment.labelFormat,
          shipmentId: shipment.shipmentId,
          costCents: shipment.amountUsd != null ? fromDollars(shipment.amountUsd) : null,
          errorMessage: null,
        },
      });
      await tx.order.update({
        where: { id: orderId },
        data: {
          deliveryStatus: DeliveryStatus.LABEL_CREATED,
          trackingNumber: shipment.trackingNumber,
          trackingUrl: shipment.trackingUrl,
          courierName: "UPS",
          shippingMethod,
        },
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          updatedById: adminId,
          action: "ups_shipping_label_create",
          deliveryStatus: DeliveryStatus.LABEL_CREATED,
          note: `UPS tracking ${shipment.trackingNumber}`,
        },
      });
      return updatedLabel;
    });

    return label;
  } catch (error) {
    await prisma.shippingLabel.update({
      where: { id: pendingLabel.id },
      data: {
        status: ShippingLabelStatus.FAILED,
        activeKey: null,
        errorMessage: error instanceof Error ? error.message : "UPS label generation failed",
      },
    }).catch(() => undefined);
    throw error;
  }
}

export async function markShippingLabelPrinted(labelId: string, adminId: string) {
  const label = await prisma.shippingLabel.update({
    where: { id: labelId },
    data: { status: ShippingLabelStatus.PRINTED, printedAt: new Date() },
  });
  await createStatusHistory(label.orderId, adminId, "shipping_label_printed");
  return label;
}

export async function voidShippingLabel(labelId: string, adminId: string) {
  const current = await prisma.shippingLabel.findUnique({ where: { id: labelId } });
  if (!current) throw new Error("Shipping label not found");
  if (current.status === ShippingLabelStatus.VOIDED) return current;
  if (
    current.status !== ShippingLabelStatus.CREATED &&
    current.status !== ShippingLabelStatus.PRINTED
  ) {
    throw new Error("Shipping label cannot be voided");
  }

  if (current.carrier.toUpperCase() === "UPS") {
    await upsService.voidShipment(current.shipmentId || "", current.trackingNumber);
  }

  return prisma.$transaction(async (tx) => {
    const label = await tx.shippingLabel.update({
      where: { id: labelId },
      data: { status: ShippingLabelStatus.VOIDED, voidedAt: new Date(), activeKey: null },
    });

    if (current.trackingNumber) {
      await tx.order.updateMany({
        where: { id: current.orderId, trackingNumber: current.trackingNumber },
        data: {
          deliveryStatus: DeliveryStatus.NOT_APPLICABLE,
          trackingNumber: null,
          trackingUrl: null,
          courierName: null,
        },
      });
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: current.orderId,
        updatedById: adminId,
        action: "shipping_label_voided",
        deliveryStatus: DeliveryStatus.NOT_APPLICABLE,
        note: current.trackingNumber ? `Voided ${current.carrier} label ${current.trackingNumber}` : undefined,
      },
    });
    return label;
  });
}

async function prepareProductOrder(userId: string, input: CreateOrderIntentInput) {
  const shippingMethod = input.shippingMethod ?? ShippingMethod.GROUND;
  if (shippingMethod !== ShippingMethod.GROUND && shippingMethod !== ShippingMethod.SECOND_DAY_AIR) {
    throw new Error("Unsupported shipping method");
  }
  const spendableCreditBalance = await getSpendableCreditBalance(userId);
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Error("User not found");

  const requestedItems = input.items?.length
    ? input.items
    : input.productId
    ? [{ productId: input.productId, variantId: input.variantId, quantity: input.quantity }]
    : [];

  if (requestedItems.length === 0) throw new Error("At least one product is required");

  const orderItems = [];
  const ruledLines: RuledLine[] = [];
  let subtotalCents = 0;
  let creditEligibleSubtotalCents = 0;
  let totalWeightLbs = 0;

  for (const requested of requestedItems) {
    const quantity = Math.max(1, Number(requested.quantity) || 1);
    const product = await prisma.product.findFirst({
      where: { id: requested.productId, status: ProductStatus.ACTIVE },
      include: { variants: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
    });
    if (!product) throw new Error("Product not found");
    if (product.stockQty < quantity) throw new Error(`Only ${product.stockQty} available for ${product.name}`);

    const variant = requested.variantId
      ? product.variants.find((item) => item.id === requested.variantId)
      : product.variants[0] ?? null;
    if (requested.variantId && !variant) throw new Error("Product variant not found");
    if (variant?.stockQty != null && variant.stockQty < quantity) {
      throw new Error(`Only ${variant.stockQty} available for ${product.name} (${variant.label || "selected variant"})`);
    }
    const stripePriceId = variant?.stripePriceId || product.stripeDefaultPriceId;
    if (!stripePriceId) throw new Error("Product checkout is not configured");

    const stripePrice = await stripe.prices.retrieve(stripePriceId);
    if (!stripePrice.active) throw new Error("Product checkout is not configured");
    if (stripePrice.type !== "one_time") throw new Error("Product checkout is not configured");
    if (stripePrice.currency.toLowerCase() !== "usd") throw new Error("Product checkout is not configured");
    if (stripePrice.unit_amount == null) throw new Error("Product checkout is not configured");

    const unitPriceCents = stripePrice.unit_amount;
    const lineTotalCents = unitPriceCents * quantity;
    subtotalCents += lineTotalCents;
    if (product.creditEligible) creditEligibleSubtotalCents += lineTotalCents;
    totalWeightLbs += (product.weightLbs ?? UPS_DEFAULT_PACKAGE_WEIGHT_LBS) * quantity;
    ruledLines.push({
      productId: product.id,
      productName: product.name,
      maxPerOrder: product.maxPerOrder,
      excludeFromDiscounts: product.excludeFromDiscounts,
      quantity,
      lineTotalCents,
    });
    orderItems.push({
      productId: product.id,
      variantId: variant?.id ?? null,
      productName: product.name,
      variantLabel: variant?.label ?? null,
      sku: variant?.sku ?? product.sku,
      quantity,
      unitPriceCents,
      lineTotalCents,
    });
  }
  // "Limit 2 kits per order": checked on the whole order, so several lines cannot get around it.
  assertPerOrderLimits(ruledLines);

  const shippingAddress1 = input.shippingAddress1 ?? user.practiceAddressLine1 ?? user.address ?? null;
  const shippingAddress2 = input.shippingAddress2 ?? user.practiceAddressLine2 ?? null;
  const shippingCity = input.shippingCity ?? user.practiceCity ?? user.city ?? null;
  const shippingState = input.shippingState ?? user.practiceState ?? user.stateProvince ?? null;
  const shippingZipCode = input.shippingZipCode ?? user.practiceZipCode ?? user.zipCode ?? null;
  const shippingCountry = input.shippingCountry ?? user.practiceCountry ?? user.country ?? null;

  if (!shippingAddress1 || !shippingCity || !shippingState || !shippingZipCode || !shippingCountry) {
    throw new Error("Shipping address is incomplete");
  }

  const rate = await upsService.getRate(
    {
      address1: shippingAddress1,
      address2: shippingAddress2,
      city: shippingCity,
      state: shippingState,
      zipCode: shippingZipCode,
      country: shippingCountry,
    },
    totalWeightLbs,
    shippingMethod,
  );
  // A discount code comes off the merchandise first; credits then cover what is left of it.
  const discountCode = normalizeDiscountCode(input.discountCode);
  let discountCents = 0;
  if (discountCode) {
    const rule = await prisma.discountCode.findUnique({ where: { code: discountCode } });
    assertUsableForProducts(rule);
    // Products "excluded from all promotions" are left out of what the code comes off.
    const discountableCents = discountableSubtotalCents(ruledLines);
    if (discountableCents <= 0) throw new Error(DISCOUNT_CODE_EXCLUDED_ITEMS);
    discountCents = productDiscountCents(rule, discountableCents);
  }
  const merchandiseCents = subtotalCents - discountCents;

  let creditAppliedCents = input.applyCredits
    ? Math.min(spendableCreditBalance * 100, creditEligibleSubtotalCents, merchandiseCents)
    : 0;
  const shippingFeeCents = calculateShippingFeeCents(rate.amountUsd, merchandiseCents - creditAppliedCents);
  const totalAmountCents = merchandiseCents + shippingFeeCents;
  if (totalAmountCents - creditAppliedCents > 0 && totalAmountCents - creditAppliedCents < 50) {
    creditAppliedCents = Math.max(0, totalAmountCents - 50);
    creditAppliedCents = Math.floor(creditAppliedCents / 100) * 100;
  }
  const cardAmountCents = totalAmountCents - creditAppliedCents;

  return {
    user,
    creditBalance: spendableCreditBalance,
    orderItems,
    subtotalCents,
    discountCode: discountCents > 0 ? discountCode : null,
    discountCents,
    shippingFeeCents,
    totalAmountCents,
    creditEligibleSubtotalCents,
    creditAppliedCents,
    cardAmountCents,
    shippingAddress1,
    shippingAddress2,
    shippingCity,
    shippingState,
    shippingZipCode,
    shippingCountry,
    shippingMethod,
    notes: input.notes ?? null,
    rate,
    totalWeightLbs,
  };
}

/** "Did you mean…?" for a ship-to address. Never fails on UPS: status "unavailable" when UPS cannot answer. */
export async function checkShippingAddress(input: {
  address1?: string;
  address2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
}) {
  const address1 = String(input.address1 ?? "").trim().slice(0, 200);
  const city = String(input.city ?? "").trim().slice(0, 100);
  const state = String(input.state ?? "").trim().slice(0, 100);
  const zipCode = String(input.zipCode ?? "").trim().slice(0, 20);
  if (!address1 || !city || !state || !zipCode) throw new Error("Shipping address is incomplete");
  return upsService.validateAddress({
    address1,
    address2: String(input.address2 ?? "").trim().slice(0, 200),
    city,
    state,
    zipCode,
    country: String(input.country ?? "US").trim().slice(0, 60) || "US",
  });
}

export async function getProductCheckoutProfile(userId: string) {
  const [creditSummary, user, savedAddresses] = await Promise.all([
    getUserCreditSummary(userId),
    prisma.user.findUnique({ where: { id: userId } }),
    listShippingAddresses(userId),
  ]);
  if (!user) throw new Error("User not found");

  return {
    customerName: user.fullName,
    customerPhone: user.phoneNumber,
    creditBalance: creditSummary.currentBalance,
    nextCreditExpirationAt: creditSummary.nextExpirationAt,
    // Extra addresses the customer saved; shippingAddress below (sign-up address) stays the default.
    savedAddresses,
    shippingAddress: {
      address1: user.practiceAddressLine1 ?? user.address ?? "",
      address2: user.practiceAddressLine2 ?? "",
      city: user.practiceCity ?? user.city ?? "",
      state: user.practiceState ?? user.stateProvince ?? "",
      zipCode: user.practiceZipCode ?? user.zipCode ?? "",
      country: user.practiceCountry ?? user.country ?? "",
    },
  };
}

export async function quoteProductOrder(userId: string, input: CreateOrderIntentInput) {
  const prepared = await prepareProductOrder(userId, input);
  // Estimated delivery per service; null when UPS has no answer (checkout works without it).
  const deliveryEstimates = await upsService.getDeliveryEstimates(
    {
      address1: prepared.shippingAddress1,
      address2: prepared.shippingAddress2,
      city: prepared.shippingCity,
      state: prepared.shippingState,
      zipCode: prepared.shippingZipCode,
      country: prepared.shippingCountry,
    },
    prepared.totalWeightLbs,
  );
  return {
    deliveryEstimates,
    currency: "USD",
    subtotalUsd: toDollars(prepared.subtotalCents),
    discountCode: prepared.discountCode,
    discountUsd: toDollars(prepared.discountCents),
    shippingFeeUsd: toDollars(prepared.shippingFeeCents),
    totalUsd: toDollars(prepared.totalAmountCents),
    amountDueUsd: toDollars(prepared.cardAmountCents),
    creditBalanceUsd: prepared.creditBalance,
    creditEligibleSubtotalUsd: toDollars(prepared.creditEligibleSubtotalCents),
    creditAppliedUsd: toDollars(prepared.creditAppliedCents),
    shippingMethod: prepared.shippingMethod,
    serviceName: prepared.rate.serviceName,
    items: prepared.orderItems.map((item) => ({
      productId: item.productId,
      variantId: item.variantId,
      unitPriceUsd: toDollars(item.unitPriceCents),
      lineTotalUsd: toDollars(item.lineTotalCents),
    })),
    shippingAddress: {
      address1: prepared.shippingAddress1,
      address2: prepared.shippingAddress2,
      city: prepared.shippingCity,
      state: prepared.shippingState,
      zipCode: prepared.shippingZipCode,
      country: prepared.shippingCountry,
    },
  };
}

export async function createProductOrderIntent(userId: string, input: CreateOrderIntentInput) {
  const prepared = await prepareProductOrder(userId, input);
  const {
    user,
    orderItems,
    subtotalCents,
    discountCode,
    discountCents,
    shippingFeeCents,
    totalAmountCents,
    creditAppliedCents,
    cardAmountCents,
    shippingAddress1,
    shippingAddress2,
    shippingCity,
    shippingState,
    shippingZipCode,
    shippingCountry,
    shippingMethod,
    notes,
  } = prepared;

  if (
    input.expectedTotalAmountCents != null &&
    Math.round(Number(input.expectedTotalAmountCents)) !== cardAmountCents
  ) {
    throw new Error("Order total changed");
  }

  let order: any = null;
  for (let attempt = 0; attempt < 3 && !order; attempt += 1) {
    const orderNumber = await getNextOrderNumber();
    try {
      order = await prisma.$transaction(async (tx) => {
        const created = await tx.order.create({
          data: {
            orderNumber, userId, customerName: user.fullName, customerEmail: user.email,
            customerPhone: user.phoneNumber, shippingAddress1, shippingAddress2, shippingCity,
            shippingState, shippingZipCode, shippingCountry, shippingMethod, subtotalCents,
            discountCode, discountCents,
            shippingFeeCents, totalAmountCents, creditAppliedCents, cardAmountCents, notes,
            items: { create: orderItems },
          },
          include: { items: true },
        });
        if (creditAppliedCents > 0) {
          const reservation = await tx.creditReservation.create({
            data: { userId, orderId: created.id, amount: creditAppliedCents / 100 },
          });
          await reserveCredits(tx, userId, reservation.id, creditAppliedCents / 100);
        }
        return created;
      });
    } catch (error: any) {
      if (error?.code !== "P2002" || attempt === 2) throw error;
    }
  }
  if (!order) throw new Error("Unable to create order number");

  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: cardAmountCents,
      currency: "usd",
      metadata: { kind: "product_order", orderId: order.id, orderNumber: order.orderNumber, userId },
      payment_method_types: ["card"],
    });

    await prisma.order.update({
      where: { id: order.id },
      data: { stripePaymentIntentId: paymentIntent.id },
    });

    return {
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      amountUsd: toDollars(cardAmountCents),
      subtotalUsd: toDollars(subtotalCents),
      discountCode,
      discountUsd: toDollars(discountCents),
      shippingFeeUsd: toDollars(shippingFeeCents),
      totalUsd: toDollars(totalAmountCents),
      creditAppliedUsd: toDollars(creditAppliedCents),
    };
  } catch (error) {
    await prisma.$transaction(async (tx) => {
      await releaseReservedOrderCredits(tx, order.id);
      await tx.order.delete({ where: { id: order.id } });
    }).catch(() => undefined);
    throw error;
  }
}

// Stripe caps Checkout Session lifetime at 24 hours; keep a margin.
const INVOICE_CHECKOUT_LIFETIME_SECONDS = 23 * 60 * 60;

function invoiceCheckoutReturnUrl() {
  // Where Stripe sends the customer after paying. Without it in production, customers would
  // land on localhost, so refuse to create links until it is configured.
  if (!process.env.PUBLIC_API_URL && process.env.NODE_ENV === "production") {
    throw new Error("Payment links need PUBLIC_API_URL on the server");
  }
  const base = (process.env.PUBLIC_API_URL || `http://localhost:${process.env.PORT || 5656}`).replace(/\/$/, "");
  return `${base}/api/payments/checkout-complete`;
}

async function createInvoiceCheckoutSession(order: {
  id: string;
  orderNumber: string;
  userId: string | null;
  customerEmail: string;
  shippingFeeCents: number;
  items: { productName: string; variantLabel: string | null; unitPriceCents: number; quantity: number }[];
}, shippingServiceName?: string | null) {
  const metadata = {
    kind: "product_order",
    orderId: order.id,
    orderNumber: order.orderNumber,
    userId: order.userId ?? "",
  };
  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = order.items.map((item) => ({
    quantity: item.quantity,
    price_data: {
      currency: "usd",
      unit_amount: item.unitPriceCents,
      product_data: { name: item.variantLabel ? `${item.productName} (${item.variantLabel})` : item.productName },
    },
  }));
  if (order.shippingFeeCents > 0) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: order.shippingFeeCents,
        product_data: { name: shippingServiceName ? `Shipping (${shippingServiceName})` : "Shipping" },
      },
    });
  }
  return stripe.checkout.sessions.create({
    mode: "payment",
    customer_email: order.customerEmail,
    line_items: lineItems,
    payment_method_types: ["card"],
    metadata,
    payment_intent_data: { metadata },
    client_reference_id: order.id,
    expires_at: Math.floor(Date.now() / 1000) + INVOICE_CHECKOUT_LIFETIME_SECONDS,
    success_url: `${invoiceCheckoutReturnUrl()}?order=${encodeURIComponent(order.orderNumber)}`,
  });
}

/**
 * Creates a pending product order on a customer's behalf and a Stripe Checkout link they pay through.
 * Pricing, shipping and stock checks are the same as the in-app checkout; credits are never applied.
 * Stock is taken when the payment webhook finalizes the order, exactly as for app orders.
 */
export async function createInvoiceOrderForCustomer(
  customerId: string,
  input: CreateOrderIntentInput,
  actorId: string,
  draftNumber: string,
) {
  const prepared = await prepareProductOrder(customerId, { ...input, applyCredits: false });
  const { user } = prepared;

  let order: any = null;
  for (let attempt = 0; attempt < 3 && !order; attempt += 1) {
    const orderNumber = await getNextOrderNumber();
    try {
      order = await prisma.$transaction(async (tx) => {
        const created = await tx.order.create({
          data: {
            orderNumber, userId: customerId, customerName: user.fullName, customerEmail: user.email,
            customerPhone: user.phoneNumber, shippingAddress1: prepared.shippingAddress1,
            shippingAddress2: prepared.shippingAddress2, shippingCity: prepared.shippingCity,
            shippingState: prepared.shippingState, shippingZipCode: prepared.shippingZipCode,
            shippingCountry: prepared.shippingCountry, shippingMethod: prepared.shippingMethod,
            subtotalCents: prepared.subtotalCents, shippingFeeCents: prepared.shippingFeeCents,
            totalAmountCents: prepared.totalAmountCents, creditAppliedCents: 0,
            cardAmountCents: prepared.totalAmountCents, notes: prepared.notes,
            items: { create: prepared.orderItems },
          },
          include: { items: true },
        });
        await tx.orderStatusHistory.create({
          data: {
            orderId: created.id,
            updatedById: actorId,
            action: "invoice_created",
            note: `Created from draft ${draftNumber}`,
            status: CommerceOrderStatus.PENDING,
            paymentStatus: CommercePaymentStatus.PENDING,
          },
        });
        return created;
      });
    } catch (error: any) {
      if (error?.code !== "P2002" || attempt === 2) throw error;
    }
  }
  if (!order) throw new Error("Unable to create order number");

  try {
    const session = await createInvoiceCheckoutSession(order, prepared.rate.serviceName);
    await prisma.order.update({ where: { id: order.id }, data: { stripeCheckoutId: session.id } });
    return {
      order: await getOrderById(order.id),
      checkoutUrl: session.url,
      checkoutExpiresAt: session.expires_at ? new Date(session.expires_at * 1000) : null,
    };
  } catch (error) {
    await prisma.order.delete({ where: { id: order.id } }).catch(() => undefined);
    throw error;
  }
}

/** Issues a fresh Checkout link for an unpaid invoice order, expiring the previous one. */
export async function renewInvoiceCheckout(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order) throw new Error("Order not found");
  if (order.paymentStatus === CommercePaymentStatus.PAID) throw new Error("This order is already paid");
  if (order.status === CommerceOrderStatus.CANCELLED) throw new Error("This order was cancelled");

  if (order.stripeCheckoutId) {
    const previous = await stripe.checkout.sessions.retrieve(order.stripeCheckoutId);
    if (previous.payment_status === "paid") throw new Error("This order is already paid");
    if (previous.status === "open") await stripe.checkout.sessions.expire(previous.id);
  }

  const session = await createInvoiceCheckoutSession(order);
  await prisma.order.update({ where: { id: order.id }, data: { stripeCheckoutId: session.id } });
  return {
    checkoutUrl: session.url,
    checkoutExpiresAt: session.expires_at ? new Date(session.expires_at * 1000) : null,
  };
}

/** Cancels an unpaid invoice order and closes its Checkout link. */
export async function cancelInvoiceOrder(orderId: string, actorId: string, reason: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return;
  if (order.paymentStatus === CommercePaymentStatus.PAID) {
    throw new Error("This order is already paid; cancel or refund it from Orders");
  }
  if (order.stripeCheckoutId) {
    const session = await stripe.checkout.sessions.retrieve(order.stripeCheckoutId);
    if (session.payment_status === "paid") throw new Error("This order is already paid; cancel or refund it from Orders");
    if (session.status === "open") await stripe.checkout.sessions.expire(session.id);
  }
  await prisma.$transaction(async (tx) => {
    const updated = await tx.order.updateMany({
      where: { id: orderId, paymentStatus: { not: CommercePaymentStatus.PAID }, status: { not: CommerceOrderStatus.CANCELLED } },
      data: { status: CommerceOrderStatus.CANCELLED, cancelledAt: new Date(), cancellationReason: reason },
    });
    if (updated.count === 0) return;
    await tx.orderStatusHistory.create({
      data: { orderId, updatedById: actorId, action: "invoice_cancelled", note: reason, status: CommerceOrderStatus.CANCELLED },
    });
  });
}

async function refundUnfulfillableProductOrder(
  order: { id: string; userId: string | null; cardAmountCents: number | null; totalAmountCents: number },
  paymentIntent: Stripe.PaymentIntent,
  reason: string,
) {
  const claimed = await prisma.order.updateMany({
    where: {
      id: order.id,
      paymentStatus: { in: [CommercePaymentStatus.PENDING, CommercePaymentStatus.FAILED] },
    },
    data: {
      status: CommerceOrderStatus.CANCELLED,
      paymentStatus: CommercePaymentStatus.FAILED,
      cancelledAt: new Date(),
      cancellationReason: reason,
    },
  });
  if (claimed.count === 0) {
    const current = await prisma.order.findUnique({ where: { id: order.id }, include: { items: true } });
    if (current?.paymentStatus === CommercePaymentStatus.PAID) {
      return { message: "Already confirmed", alreadyConfirmed: true, order: formatOrderSummary(current) };
    }
    if (current?.paymentStatus === CommercePaymentStatus.REFUNDED) {
      return {
        message: "The order could not be fulfilled. The card payment was refunded.",
        refunded: true,
        order: formatOrderSummary(current),
      };
    }
    throw new Error("Order payment could not be finalized");
  }

  const refund = await stripe.refunds.create(
    { payment_intent: paymentIntent.id },
    { idempotencyKey: `unfulfillable-product-order-${order.id}` },
  );

  await prisma.$transaction(async (tx) => {
    const now = new Date();
    const refunded = await tx.order.updateMany({
      where: {
        id: order.id,
        status: CommerceOrderStatus.CANCELLED,
        paymentStatus: CommercePaymentStatus.FAILED,
      },
      data: {
        paymentStatus: CommercePaymentStatus.REFUNDED,
        refundedAt: now,
      },
    });
    if (refunded.count === 0) return;

    await releaseReservedOrderCredits(tx, order.id);
    await tx.orderRefund.create({
      data: {
        orderId: order.id,
        amountCents: order.cardAmountCents ?? order.totalAmountCents,
        reason,
        status: OrderRefundStatus.SUCCEEDED,
        stripeRefundId: refund.id,
      },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        updatedById: order.userId,
        action: "payment_refunded_unfulfillable",
        note: reason,
        status: CommerceOrderStatus.CANCELLED,
        paymentStatus: CommercePaymentStatus.REFUNDED,
      },
    });
  });

  return {
    message: "The order could not be fulfilled. The card payment was refunded.",
    refunded: true,
    order: await getOrderById(order.id),
  };
}

async function finalizeProductOrderPayment(paymentIntent: Stripe.PaymentIntent, userId?: string) {
  const metadataOrderId = paymentIntent.metadata?.orderId;
  const order = await prisma.order.findFirst({
    where: {
      ...(userId ? { userId } : {}),
      OR: [
        { stripePaymentIntentId: paymentIntent.id },
        // Invoice (draft) orders are paid through Checkout, so the intent id is learned here.
        ...(metadataOrderId ? [{ id: metadataOrderId, stripePaymentIntentId: null, stripeCheckoutId: { not: null } }] : []),
      ],
    },
    include: { items: true },
  });
  if (!order) throw new Error("Order not found");
  if (order.paymentStatus === CommercePaymentStatus.PAID) {
    return { message: "Already confirmed", alreadyConfirmed: true, order: formatOrderSummary(order) };
  }
  if (order.paymentStatus === CommercePaymentStatus.REFUNDED) {
    return {
      message: "The order could not be fulfilled. The card payment was refunded.",
      refunded: true,
      order: formatOrderSummary(order),
    };
  }
  if (paymentIntent.status !== "succeeded") throw new Error("Payment has not succeeded");
  if (
    paymentIntent.currency.toLowerCase() !== order.currency.toLowerCase() ||
    paymentIntent.amount_received !== (order.cardAmountCents ?? order.totalAmountCents)
  ) {
    throw new Error("Payment amount does not match order");
  }
  if (order.status === CommerceOrderStatus.CANCELLED) {
    return refundUnfulfillableProductOrder(order, paymentIntent, "Order was cancelled before payment completed");
  }

  let finalized: boolean;
  try {
    finalized = await prisma.$transaction(async (tx) => {
    const claim = await tx.order.updateMany({
      where: {
        id: order.id,
        paymentStatus: { in: [CommercePaymentStatus.PENDING, CommercePaymentStatus.FAILED] },
        status: { not: CommerceOrderStatus.CANCELLED },
      },
      data: {
        paymentStatus: CommercePaymentStatus.PAID,
        status: CommerceOrderStatus.PROCESSING,
        paidAt: new Date(),
        stripePaymentIntentId: paymentIntent.id,
      },
    });
    if (claim.count === 0) return false;

    const appliedReservation = await tx.creditReservation.updateMany({
      where: { orderId: order.id, status: CreditReservationStatus.RESERVED },
      data: { status: CreditReservationStatus.APPLIED, appliedAt: new Date() },
    });
    if ((order.creditAppliedCents ?? 0) > 0 && appliedReservation.count !== 1) {
      throw new Error("Order credit reservation is missing");
    }
    if (appliedReservation.count === 1) {
      await tx.creditTransaction.create({
        data: {
          userId: order.userId!, type: CreditTransactionType.SPENT,
          amount: order.creditAppliedCents / 100,
          description: `Applied to order ${order.orderNumber}`, referenceId: order.id,
        },
      });
    }

    const productQuantities = new Map<string, number>();
    const variantQuantities = new Map<string, number>();
    for (const item of order.items) {
      if (item.productId) {
        productQuantities.set(item.productId, (productQuantities.get(item.productId) ?? 0) + item.quantity);
      }
      if (item.variantId) {
        variantQuantities.set(item.variantId, (variantQuantities.get(item.variantId) ?? 0) + item.quantity);
      }
    }

    for (const [productId, quantity] of productQuantities) {
      const result = await tx.product.updateMany({
        where: { id: productId, stockQty: { gte: quantity } },
        data: { stockQty: { decrement: quantity } },
      });
      if (result.count === 0) {
        throw new Error("Product is out of stock");
      }
    }

    for (const [variantId, quantity] of variantQuantities) {
      const variant = await tx.productVariant.findUnique({ where: { id: variantId } });
      if (variant?.stockQty == null) continue;
      const result = await tx.productVariant.updateMany({
        where: { id: variantId, stockQty: { gte: quantity } },
        data: { stockQty: { decrement: quantity } },
      });
      if (result.count === 0) {
        throw new Error("Product is out of stock");
      }
    }

    // Counts one use of the code, once, by the request that claimed the payment.
    if (order.discountCode) {
      await tx.discountCode.updateMany({
        where: { code: order.discountCode },
        data: { usedCount: { increment: 1 } },
      });
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        updatedById: userId ?? order.userId,
        action: "payment_confirmed",
        status: CommerceOrderStatus.PROCESSING,
        paymentStatus: CommercePaymentStatus.PAID,
      },
    });
    return true;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Product is out of stock") {
      return refundUnfulfillableProductOrder(order, paymentIntent, "Product went out of stock before payment completed");
    }
    throw error;
  }

  if (!finalized) {
    const current = await prisma.order.findUnique({ where: { id: order.id }, include: { items: true } });
    if (current?.paymentStatus === CommercePaymentStatus.PAID) {
      return { message: "Already confirmed", alreadyConfirmed: true, order: formatOrderSummary(current) };
    }
    if (current?.paymentStatus === CommercePaymentStatus.REFUNDED) {
      return {
        message: "The order could not be fulfilled. The card payment was refunded.",
        refunded: true,
        order: formatOrderSummary(current),
      };
    }
    if (current?.status === CommerceOrderStatus.CANCELLED) {
      return refundUnfulfillableProductOrder(order, paymentIntent, "Order was cancelled before payment completed");
    }
    throw new Error("Order payment could not be finalized");
  }

  // Runs once per order: only the request that claimed the payment above gets here.
  void sendPaidOrderEmails(order.id);

  return { message: "Order payment confirmed", alreadyConfirmed: false, order: await getOrderById(order.id, userId) };
}

const SHIPPING_METHOD_NAMES: Record<string, string> = {
  GROUND: "UPS Ground",
  FREE_GROUND: "UPS Ground (free)",
  SECOND_DAY_AIR: "UPS 2nd Day Air",
  NEXT_DAY_AIR: "UPS Next Day Air",
  FREE_NEXT_DAY_AIR: "UPS Next Day Air (free)",
  UPS_WORLDWIDE_SAVER: "UPS Worldwide Saver",
};

/** Receipt to the customer and an alert to the shop staff. Failures are logged, never thrown. */
export async function sendPaidOrderEmails(orderId: string) {
  try {
    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) return;
    const data: emailService.OrderEmailData = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      customerName: order.customerName,
      customerEmail: order.customerEmail,
      customerPhone: order.customerPhone,
      items: order.items.map((item) => ({
        name: item.productName,
        variant: item.variantLabel && item.variantLabel !== "Default" ? item.variantLabel : null,
        sku: item.sku,
        quantity: item.quantity,
        lineTotalUsd: item.lineTotalCents / 100,
      })),
      subtotalUsd: order.subtotalCents / 100,
      discountUsd: order.discountCents / 100,
      discountCode: order.discountCode,
      shippingUsd: order.shippingFeeCents / 100,
      taxUsd: order.taxCents / 100,
      creditUsd: order.creditAppliedCents / 100,
      totalUsd: order.totalAmountCents / 100,
      shippingMethod: order.shippingMethod ? SHIPPING_METHOD_NAMES[order.shippingMethod] ?? null : null,
      addressLines: [
        order.shippingAddress1,
        order.shippingAddress2,
        [order.shippingCity, order.shippingState, order.shippingZipCode].filter(Boolean).join(", "),
        order.shippingCountry,
      ].filter((line): line is string => Boolean(line && line.trim())),
      paidAt: order.paidAt ?? new Date(),
    };
    await Promise.all([emailService.sendOrderConfirmationEmail(data), emailService.sendNewOrderAlertEmail(data)]);
  } catch (error) {
    console.error("Failed to send paid order emails:", error);
  }
}

export async function confirmProductOrderPayment(userId: string, paymentIntentId: string) {
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
  return finalizeProductOrderPayment(paymentIntent, userId);
}

export async function discardProductOrderIntent(userId: string, paymentIntentId: string) {
  const order = await prisma.order.findFirst({
    where: { userId, stripePaymentIntentId: paymentIntentId },
    include: { items: true },
  });
  if (!order) return { discarded: true };
  if (order.paymentStatus === CommercePaymentStatus.PAID) {
    return { discarded: false, order: formatOrderSummary(order) };
  }

  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (paymentIntent.status === "succeeded") {
    return {
      discarded: false,
      order: (await finalizeProductOrderPayment(paymentIntent, userId)).order,
    };
  }

  if (paymentIntent.status !== "canceled") {
    await stripe.paymentIntents.cancel(paymentIntentId);
  }

  await prisma.$transaction(async (tx) => {
    await releaseReservedOrderCredits(tx, order.id);
    await tx.order.deleteMany({
      where: { id: order.id, paymentStatus: { not: CommercePaymentStatus.PAID } },
    });
  });
  return { discarded: true };
}

export async function confirmProductOrderPaymentFromWebhook(paymentIntent: Stripe.PaymentIntent) {
  return finalizeProductOrderPayment(paymentIntent);
}

export async function failProductOrderPaymentFromWebhook(paymentIntentId: string, cancelled = false) {
  const order = await prisma.order.findUnique({ where: { stripePaymentIntentId: paymentIntentId } });
  if (!order || order.paymentStatus === CommercePaymentStatus.PAID) return;

  await prisma.$transaction(async (tx) => {
    const updated = await tx.order.updateMany({
      where: {
        id: order.id,
        paymentStatus: { in: [CommercePaymentStatus.PENDING, CommercePaymentStatus.FAILED] },
      },
      data: {
        paymentStatus: CommercePaymentStatus.FAILED,
        ...(cancelled ? { status: CommerceOrderStatus.CANCELLED, cancelledAt: new Date() } : {}),
      },
    });
    if (updated.count === 0) return;
    await releaseReservedOrderCredits(tx, order.id);
    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        updatedById: order.userId,
        action: cancelled ? "payment_intent_cancelled" : "payment_failed",
        paymentStatus: CommercePaymentStatus.FAILED,
        ...(cancelled ? { status: CommerceOrderStatus.CANCELLED } : {}),
      },
    });
  });
}

export async function getMyOrders(userId: string, status?: string) {
  const filters: OrderFilters = {};
  if (status) {
    const normalized = status.toLowerCase();
    if (normalized === "pending payment") {
      filters.status = "pending";
    } else if (normalized === "completed") {
      filters.status = "delivered";
    } else {
      filters.status = normalized;
    }
  }

  const orders = await prisma.order.findMany({
    where: buildOrderWhere(filters, userId),
    orderBy: { createdAt: "desc" },
    include: { items: true },
  });

  return orders.map((order) => ({
    ...formatOrderSummary(order),
    status: medOrderStatus(order),
    totalAmount: `$${toDollars(order.totalAmountCents).toFixed(2)}`,
    date: order.createdAt,
  }));
}
