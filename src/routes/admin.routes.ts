import { Router } from "express";
import * as verificationController from "../controllers/verification.controller";
import * as trainingController from "../controllers/training.controller";
import * as appointmentController from "../controllers/appointment.controller";
import * as baController from "../controllers/ba.controller";
import * as salesRepController from "../controllers/salesRep.controller";
import * as trainingDocController from "../controllers/trainingDoc.controller";
import * as commerceController from "../controllers/commerce.controller";
import * as reviewController from "../controllers/productReview.controller";
import * as trainingLifecycleController from "../controllers/trainingLifecycle.controller";
import * as memberController from "../controllers/member.controller";
import * as adminDashboardController from "../controllers/adminDashboard.controller";
import * as adminTools from "../controllers/adminTools.controller";
import * as bannerController from "../controllers/banner.controller";
import * as storeHomeController from "../controllers/storeHome.controller";
import * as adminAccess from "../controllers/adminAccess.controller";
import { authenticateToken, requireRole } from "../middleware/auth";
import { Role } from "../generated/prisma/enums";
import { uploadTrainingBg, uploadTrainingDocs, uploadProductImage, uploadBannerImage } from "../middleware/upload";

const router = Router();

// All admin routes require authentication and ADMIN role
router.use(authenticateToken);
router.use(requireRole(Role.ADMIN));

router.get("/dashboard/summary", adminDashboardController.getDashboardSummary);

// ─── Verification management ──────────────────────────────────────────────────

router.get("/users", verificationController.getAllUsers);
router.get("/users/:id/trainings", trainingController.getUserTrainings);
router.get("/verifications", verificationController.getMedUsers);
router.get("/verifications/pending", verificationController.getPendingVerifications);
router.get("/verifications/:userId", verificationController.getMedUserById);
router.post("/verifications/:userId/approve", verificationController.approveVerification);
router.post("/verifications/:userId/reject", verificationController.rejectVerification);

// ─── Training management ──────────────────────────────────────────────────────

router.post(
  "/trainings",
  uploadTrainingBg.fields([
    { name: "backgroundImage", maxCount: 1 },
    { name: "speakerImage", maxCount: 1 },
  ]),
  trainingController.createTraining,
);
router.patch(
  "/trainings/:id",
  uploadTrainingBg.fields([
    { name: "backgroundImage", maxCount: 1 },
    { name: "speakerImage", maxCount: 1 },
  ]),
  trainingController.updateTraining,
);
router.delete("/trainings/:id", trainingController.deleteTraining);
router.post("/trainings/:id/cancel", trainingController.cancelTraining);
router.get("/trainings/:id/enrollees", trainingController.getTrainingEnrollees);
router.post("/trainings/:id/enrollments/:enrollmentId/complete", trainingController.completeEnrollment);
router.post("/trainings/:id/enrollments/:enrollmentId/no-show", trainingLifecycleController.markNoShow);
router.post("/training-requests/:requestId/review", trainingLifecycleController.reviewRequest);

// Training document management
router.get("/trainings/:id/folders", trainingDocController.getFolders);
router.post("/trainings/:id/folders", trainingDocController.createFolder);
router.post(
  "/trainings/:id/folders/:folderId/upload",
  uploadTrainingDocs.single("file"),
  trainingDocController.uploadDocument,
);
router.delete("/trainings/:id/folders/:folderId", trainingDocController.deleteFolder);
router.delete("/trainings/:id/documents/:docId", trainingDocController.deleteDocument);

// File download (any uploaded file)
router.get("/download", trainingDocController.downloadFile);

// ─── Appointment management ───────────────────────────────────────────────────

router.get("/appointments", appointmentController.getAppointmentRequests);
router.post("/appointments/:id/approve", appointmentController.approveAppointment);
router.post("/appointments/:id/reject", appointmentController.rejectAppointment);
router.post("/appointments/:id/complete", appointmentController.completeAppointment);

// ─── Before & After management ───────────────────────────────────────────────

router.get("/ba/entries", baController.getAllEntries);
router.get("/ba/entries/:id", baController.getEntryByIdAdmin);
router.get("/ba/contest", baController.getAllContestEntries);
router.get("/ba/contest/:id", baController.getContestEntryByIdAdmin);
router.post("/ba/contest/:id/like", baController.toggleContestLike);
router.post("/ba/contest/weeks/:weekKey/resolve", baController.resolveContestTie);
router.get("/ba/stats", baController.getBAStats);

// ─── Sales Rep management ─────────────────────────────────────────────────────

router.post("/sales-reps", salesRepController.createSalesRep);

// ─── Admin users ──────────────────────────────────────────────────────────────

router.get("/admins", adminAccess.list);
router.post("/admins/invites/code", adminAccess.requestInviteCode);
router.post("/admins/invites", adminAccess.invite);
router.delete("/admins/invites/:id", adminAccess.cancelInvite);
router.post("/admins/:id/remove/code", adminAccess.requestRemoveCode);
router.post("/admins/:id/remove", adminAccess.remove);

// ─── Commerce management ──────────────────────────────────────────────────────

router.get("/commerce/dashboard", commerceController.getAdminDashboard);

router.get("/commerce/orders/recent", commerceController.getRecentOrders);
router.get("/commerce/orders/counts", commerceController.getOrderCounts);
router.get("/commerce/orders", commerceController.getAdminOrders);
router.get("/commerce/orders/:id", commerceController.getAdminOrderById);
router.patch("/commerce/orders/:id/status", commerceController.updateOrderStatus);
router.patch("/commerce/orders/:id/tracking", commerceController.updateOrderTracking);
router.post("/commerce/orders/:id/tracking/refresh", commerceController.refreshUpsTracking);
router.post("/commerce/orders/:id/verify", commerceController.verifyOrder);
router.post("/commerce/orders/:id/cancel", commerceController.cancelOrder);
router.post("/commerce/orders/:id/refund", commerceController.refundOrder);
router.post("/commerce/orders/:id/cancellation/approve", commerceController.approveCancellationRequest);
router.post("/commerce/orders/:id/cancellation/decline", commerceController.declineCancellationRequest);
router.post("/commerce/orders/:id/notes", commerceController.addOrderNote);
router.delete("/commerce/orders/:id/notes/:noteId", commerceController.deleteOrderNote);
router.post("/commerce/orders/:id/archive", commerceController.archiveOrder);
router.post("/commerce/orders/:id/unarchive", commerceController.unarchiveOrder);
router.post("/commerce/orders/:id/duplicate", commerceController.duplicateOrder);
router.post("/commerce/orders/:id/shipping-labels", commerceController.createShippingLabel);
router.post("/commerce/orders/:id/shipping-labels/ups", commerceController.generateUpsShippingLabel);

router.get("/commerce/shipping-labels", commerceController.getShippingLabels);
router.get("/commerce/shipping-labels/:id", commerceController.getShippingLabelById);
router.patch("/commerce/shipping-labels/:id/printed", commerceController.markShippingLabelPrinted);
router.post("/commerce/shipping-labels/:id/void", commerceController.voidShippingLabel);

router.get("/commerce/products/low-stock", commerceController.getLowStockProducts);
router.get("/commerce/reviews", reviewController.getAdminReviews);
router.patch("/commerce/reviews/:id", reviewController.moderateReview);
router.delete("/commerce/reviews/:id", reviewController.deleteReview);
router.get("/commerce/products", commerceController.getAdminProducts);
router.post("/commerce/products", uploadProductImage.single("image"), commerceController.createProduct);
router.get("/commerce/products/:id", commerceController.getProductById);
router.patch("/commerce/products/:id", commerceController.updateProduct);
router.patch("/commerce/products/:id/status", commerceController.updateProductStatus);
router.patch("/commerce/products/:id/stock", commerceController.updateProductStock);
router.patch("/commerce/products/:id/variants/:variantId/stock", commerceController.updateProductVariantStock);
router.patch("/commerce/products/:id/variants/:variantId/price", commerceController.updateProductVariantPrice);

router.get("/commerce/collections", adminTools.listCollections);
router.get("/commerce/collections/vendors", adminTools.listVendors);
router.post("/commerce/collections", adminTools.createCollection);
router.get("/commerce/collections/:id", adminTools.getCollection);
router.patch("/commerce/collections/:id", adminTools.updateCollection);
router.delete("/commerce/collections/:id", adminTools.deleteCollection);
router.post("/commerce/collections/:id/logo", uploadBannerImage.single("file"), adminTools.uploadCollectionLogo);
router.delete("/commerce/collections/:id/logo", adminTools.removeCollectionLogo);
router.get("/commerce/inventory", commerceController.getInventory);

router.get("/commerce/customers", commerceController.getCustomers);
router.post("/commerce/customers", adminTools.createCustomer);
router.get("/commerce/customers/:id", commerceController.getCustomerById);
router.get("/commerce/customers/:id/account", adminTools.getCustomerAccount);
router.patch("/commerce/customers/:id", adminTools.updateCustomer);
router.patch("/commerce/customers/:id/role", adminTools.changeCustomerRole);
router.post("/commerce/customers/:id/suspend", adminTools.suspendCustomer);
router.post("/commerce/customers/:id/reactivate", adminTools.reactivateCustomer);
router.post("/commerce/customers/:id/credits", adminTools.adjustCustomerCredits);

router.get("/commerce/reports/revenue", commerceController.getRevenueSummary);
router.get("/commerce/reports/financial-summary", commerceController.getFinancialSummary);
router.get("/commerce/reports/sales", commerceController.getSalesReport);
router.get("/commerce/reports/orders-breakdown", commerceController.getOrdersBreakdown);
router.get("/commerce/reports/top-products", commerceController.getTopProducts);

// ─── Banners (web store and app home) ─────────────────────────────────────────

router.get("/banners", bannerController.list);
router.post("/banners", bannerController.create);
router.post("/banners/upload", uploadBannerImage.single("file"), bannerController.uploadImage);
router.put("/banners/order", bannerController.reorder);
router.patch("/banners/:id", bannerController.update);
router.delete("/banners/:id", bannerController.remove);

// Web store home photos (hero + brand photos). :slot is "hero-1".."hero-3" or "brand:<name>" (URL-encoded).
router.get("/store-home", storeHomeController.getSettings);
router.post("/store-home/:slot/image", uploadBannerImage.single("file"), storeHomeController.uploadSlotImage);
router.delete("/store-home/:slot/image", storeHomeController.resetSlot);

// ─── Push notifications & carts ───────────────────────────────────────────────

router.get("/notifications/broadcasts", memberController.getPushConsole);
router.post("/notifications/broadcast", memberController.sendPushBroadcast);
router.get("/carts/abandoned", memberController.getAbandonedCarts);

export default router;
