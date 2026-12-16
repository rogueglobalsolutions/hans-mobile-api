import { Request, Response } from "express";
import * as commerceService from "../services/commerce.service";
import { refreshOrderTracking } from "../services/upsTrackingSync.service";
import { sanitizeError } from "../utils/errors";

function num(value: unknown) {
  if (value == null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function str(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function bool(value: unknown) {
  return value === "true" || value === true;
}

function param(value: unknown) {
  const parsed = str(value);
  if (!parsed) throw new Error("Missing route parameter");
  return parsed;
}

function sendError(res: Response, err: unknown, operation: string, status = 500) {
  const message = sanitizeError(err, operation);
  res.status(status).json({ success: false, message });
}

export async function getAdminDashboard(req: Request, res: Response) {
  try {
    const data = await commerceService.getAdminDashboard();
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceDashboard");
  }
}

export async function getAdminProducts(req: Request, res: Response) {
  try {
    const data = await commerceService.getProducts({
      page: num(req.query.page),
      limit: num(req.query.limit),
      search: str(req.query.search),
      status: str(req.query.status) as any,
      sortBy: str(req.query.sortBy) as any,
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceProducts");
  }
}

export async function getPublicProducts(req: Request, res: Response) {
  try {
    const data = await commerceService.getProducts({
      page: num(req.query.page),
      limit: num(req.query.limit),
      search: str(req.query.search),
      vendor: str(req.query.vendor),
      category: str(req.query.category),
      publicOnly: true,
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceProducts");
  }
}

export async function getProductById(req: Request, res: Response) {
  try {
    const data = await commerceService.getProductById(param(req.params.id), false);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceProductById", 404);
  }
}

export async function getPublicProductById(req: Request, res: Response) {
  try {
    const data = await commerceService.getProductById(param(req.params.id), true);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceProductById", 404);
  }
}

export async function createProduct(req: Request, res: Response) {
  try {
    const file = req.file as Express.Multer.File | undefined;
    const imageUrl = file ? `uploads/product-images/${file.filename}` : undefined;

    let variants;
    if (typeof req.body.variants === "string" && req.body.variants.trim()) {
      try {
        variants = JSON.parse(req.body.variants);
      } catch {
        res.status(400).json({ success: false, message: "variants must be valid JSON" });
        return;
      }
    }

    const data = await commerceService.createProduct({
      name: req.body.name,
      description: req.body.description,
      category: str(req.body.category) ?? null,
      vendor: req.body.vendor,
      price: num(req.body.price) ?? null,
      compareAtPrice: num(req.body.compareAtPrice) ?? null,
      stockQty: num(req.body.stockQty),
      lowStockThreshold: num(req.body.lowStockThreshold),
      status: str(req.body.status),
      sku: str(req.body.sku) ?? null,
      imageUrl,
      stripeProductId: str(req.body.stripeProductId) ?? null,
      stripeDefaultPriceId: str(req.body.stripeDefaultPriceId) ?? null,
      shippingInfo: str(req.body.shippingInfo) ?? null,
      returnAndExchange: str(req.body.returnAndExchange) ?? null,
      shelfLife: str(req.body.shelfLife) ?? null,
      disclaimer: str(req.body.disclaimer) ?? null,
      usedWith: str(req.body.usedWith) ?? null,
      fdaCleared: bool(req.body.fdaCleared),
      securePackaging: bool(req.body.securePackaging),
      creditEligible: bool(req.body.creditEligible),
      maxPerOrder: req.body.maxPerOrder ?? null,
      excludeFromDiscounts: bool(req.body.excludeFromDiscounts),
      variants,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    sendError(res, err, "createCommerceProduct", 400);
  }
}

export async function updateProduct(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.updateProduct(param(req.params.id), adminId, req.body);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceProduct", 400);
  }
}

export async function updateProductStatus(req: Request, res: Response) {
  try {
    if (!req.body.status) {
      res.status(400).json({ success: false, message: "status is required" });
      return;
    }
    const data = await commerceService.updateProductStatus(param(req.params.id), req.body.status);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceProduct", 400);
  }
}

export async function updateProductStock(req: Request, res: Response) {
  try {
    const stockQty = num(req.body.stockQty);
    if (stockQty == null) {
      res.status(400).json({ success: false, message: "stockQty is required" });
      return;
    }
    const adminId = (req as any).userId as string;
    const data = await commerceService.updateProductStock(param(req.params.id), adminId, stockQty, req.body.note);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceProduct", 400);
  }
}

export async function updateProductVariantStock(req: Request, res: Response) {
  try {
    const stockQty = num(req.body.stockQty);
    if (stockQty == null) {
      res.status(400).json({ success: false, message: "stockQty is required" });
      return;
    }
    const adminId = (req as any).userId as string;
    const data = await commerceService.updateProductVariantStock(
      param(req.params.id),
      param(req.params.variantId),
      adminId,
      stockQty,
      req.body.note,
    );
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceProductVariantStock", 400);
  }
}

export async function updateProductVariantPrice(req: Request, res: Response) {
  try {
    if (req.body.price === undefined || req.body.price === null || req.body.price === "") {
      res.status(400).json({ success: false, message: "Price is required" });
      return;
    }
    const data = await commerceService.updateProductVariantPrice(
      param(req.params.id),
      param(req.params.variantId),
      req.body.price,
    );
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceProductVariantPrice", 400);
  }
}

export async function getLowStockProducts(req: Request, res: Response) {
  try {
    const data = await commerceService.getLowStockProducts(num(req.query.threshold));
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getLowStockProducts");
  }
}

export async function getInventory(req: Request, res: Response) {
  try {
    const data = await commerceService.getInventory();
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceInventory");
  }
}

export async function getAdminOrders(req: Request, res: Response) {
  try {
    const data = await commerceService.getOrders({
      page: num(req.query.page),
      limit: num(req.query.limit),
      search: str(req.query.search),
      status: str(req.query.status),
      dateFilterType: str(req.query.dateFilterType) as any,
      startDate: str(req.query.startDate),
      endDate: str(req.query.endDate),
      includeArchived: req.query.includeArchived === "true",
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceOrders");
  }
}

export async function getRecentOrders(req: Request, res: Response) {
  try {
    const data = await commerceService.getRecentOrders(num(req.query.limit));
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceOrders");
  }
}

export async function getOrderCounts(req: Request, res: Response) {
  try {
    const data = await commerceService.getOrderCounts(str(req.query.dateFilterType) as any);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceOrders");
  }
}

export async function getAdminOrderById(req: Request, res: Response) {
  try {
    const data = await commerceService.getAdminOrderById(param(req.params.id));
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceOrderById", 404);
  }
}

export async function addOrderNote(req: Request, res: Response) {
  try {
    const authorId = (req as any).userId as string;
    const data = await commerceService.addOrderNote(param(req.params.id), authorId, req.body?.body);
    res.status(201).json({ success: true, data });
  } catch (err) {
    sendError(res, err, "addOrderNote", 400);
  }
}

export async function deleteOrderNote(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    await commerceService.deleteOrderNote(param(req.params.id), param(req.params.noteId), userId);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "deleteOrderNote", 400);
  }
}

export async function updateOrderStatus(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.updateOrderStatus(param(req.params.id), adminId, req.body);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceOrder", 400);
  }
}

export async function updateOrderTracking(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.updateOrderTracking(param(req.params.id), adminId, req.body);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceOrder", 400);
  }
}

export async function refreshUpsTracking(req: Request, res: Response) {
  try {
    const outcome = await refreshOrderTracking(param(req.params.id));
    const data = await commerceService.getAdminOrderById(param(req.params.id));
    res.json({ success: true, data, tracking: { state: outcome.ups.state, description: outcome.ups.description, changed: outcome.changed } });
  } catch (err) {
    sendError(res, err, "refreshUpsTracking", 400);
  }
}

export async function verifyOrder(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.verifyOrder(param(req.params.id), adminId, req.body.note);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceOrder", 400);
  }
}

export async function cancelOrder(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.cancelOrder(param(req.params.id), adminId, req.body);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceOrder", 400);
  }
}

export async function refundOrder(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.refundOrder(param(req.params.id), adminId, req.body);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "refundCommerceOrder", 400);
  }
}

export async function approveCancellationRequest(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.approveCancellationRequest(param(req.params.id), adminId, req.body?.note);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "approveCancellationRequest", 400);
  }
}

export async function declineCancellationRequest(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.declineCancellationRequest(param(req.params.id), adminId, req.body?.note);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "declineCancellationRequest", 400);
  }
}

export async function archiveOrder(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.archiveOrder(param(req.params.id), adminId, req.body.note);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceOrder", 400);
  }
}

export async function unarchiveOrder(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.unarchiveOrder(param(req.params.id), adminId, req.body?.note);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateCommerceOrder", 400);
  }
}

export async function duplicateOrder(req: Request, res: Response) {
  try {
    const data = await commerceService.getDuplicateOrderPayload(param(req.params.id));
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceOrderById", 404);
  }
}

export async function getCustomers(req: Request, res: Response) {
  try {
    const data = await commerceService.getCustomers({
      page: num(req.query.page),
      limit: num(req.query.limit),
      search: str(req.query.search),
      role: str(req.query.role),
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceCustomers");
  }
}

export async function getCustomerById(req: Request, res: Response) {
  try {
    const data = await commerceService.getCustomerById(param(req.params.id));
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceCustomerById", 404);
  }
}

export async function getRevenueSummary(req: Request, res: Response) {
  try {
    const data = await commerceService.getRevenueSummary({
      filterType: str(req.query.filterType) as any,
      startDate: str(req.query.startDate),
      endDate: str(req.query.endDate),
      timeZone: str(req.query.timeZone),
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceReports");
  }
}

export async function getFinancialSummary(req: Request, res: Response) {
  try {
    const data = await commerceService.getFinancialSummary({
      filterType: str(req.query.filterType) as any,
      startDate: str(req.query.startDate),
      endDate: str(req.query.endDate),
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceReports");
  }
}

export async function getSalesReport(req: Request, res: Response) {
  try {
    const data = await commerceService.getSalesReport({
      filterType: str(req.query.filterType) as any,
      startDate: str(req.query.startDate),
      endDate: str(req.query.endDate),
      timeZone: str(req.query.timeZone),
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceReports");
  }
}

export async function getOrdersBreakdown(req: Request, res: Response) {
  try {
    const data = await commerceService.getOrdersBreakdown({
      startDate: str(req.query.startDate),
      endDate: str(req.query.endDate),
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceReports");
  }
}

export async function getTopProducts(req: Request, res: Response) {
  try {
    const data = await commerceService.getTopProducts({
      sortBy: str(req.query.sortBy) as any,
      limit: num(req.query.limit),
      startDate: str(req.query.startDate),
      endDate: str(req.query.endDate),
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceReports");
  }
}

export async function getShippingLabels(req: Request, res: Response) {
  try {
    const data = await commerceService.getShippingLabels({
      page: num(req.query.page),
      limit: num(req.query.limit),
      status: str(req.query.status),
      carrier: str(req.query.carrier),
      startDate: str(req.query.startDate),
      endDate: str(req.query.endDate),
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getShippingLabels");
  }
}

export async function getShippingLabelById(req: Request, res: Response) {
  try {
    const data = await commerceService.getShippingLabelById(param(req.params.id));
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getShippingLabelById", 404);
  }
}

export async function createShippingLabel(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.createShippingLabel(param(req.params.id), adminId, req.body);
    res.status(201).json({ success: true, data });
  } catch (err) {
    sendError(res, err, "createShippingLabel", 400);
  }
}

export async function generateUpsShippingLabel(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.generateUpsShippingLabel(param(req.params.id), adminId);
    res.status(201).json({ success: true, data });
  } catch (err) {
    sendError(res, err, "generateUpsShippingLabel", 400);
  }
}

export async function markShippingLabelPrinted(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.markShippingLabelPrinted(param(req.params.id), adminId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateShippingLabel", 400);
  }
}

export async function voidShippingLabel(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await commerceService.voidShippingLabel(param(req.params.id), adminId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "updateShippingLabel", 400);
  }
}

export async function createProductOrderIntent(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    const data = await commerceService.createProductOrderIntent(userId, req.body);
    res.status(201).json({ success: true, data });
  } catch (err) {
    sendError(res, err, "createProductOrderIntent", 400);
  }
}

export async function getProductCheckoutProfile(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    const data = await commerceService.getProductCheckoutProfile(userId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getProductCheckoutProfile", 400);
  }
}

export async function quoteProductOrder(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    const data = await commerceService.quoteProductOrder(userId, req.body);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "quoteProductOrder", 400);
  }
}

export async function checkShippingAddress(req: Request, res: Response) {
  try {
    const data = await commerceService.checkShippingAddress(req.body ?? {});
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "checkShippingAddress", 400);
  }
}

export async function confirmProductOrderPayment(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    if (!req.body.paymentIntentId) {
      res.status(400).json({ success: false, message: "paymentIntentId is required" });
      return;
    }
    const data = await commerceService.confirmProductOrderPayment(userId, req.body.paymentIntentId);
    if ("refunded" in data && data.refunded) {
      res.status(409).json({ success: false, message: data.message, data });
      return;
    }
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "confirmProductOrderPayment", 400);
  }
}

export async function discardProductOrderIntent(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    if (!req.body.paymentIntentId) {
      res.status(400).json({ success: false, message: "paymentIntentId is required" });
      return;
    }
    const data = await commerceService.discardProductOrderIntent(userId, req.body.paymentIntentId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "discardProductOrderIntent", 400);
  }
}

export async function getMyOrders(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    const data = await commerceService.getMyOrders(userId, str(req.query.status));
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getMyCommerceOrders");
  }
}

export async function getMyOrderById(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    const data = await commerceService.getOrderById(param(req.params.id), userId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCommerceOrderById", 404);
  }
}

export async function requestOrderCancellation(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    const data = await commerceService.requestOrderCancellation(param(req.params.id), userId, req.body?.reason);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "requestOrderCancellation", 400);
  }
}
