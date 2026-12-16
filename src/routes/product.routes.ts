import { Router } from "express";
import * as commerceController from "../controllers/commerce.controller";
import * as reviewController from "../controllers/productReview.controller";
import { authenticateToken, requireRole } from "../middleware/auth";
import { Role } from "../generated/prisma/enums";
import { getStorefront } from "../services/storefront.service";
import { sanitizeError } from "../utils/errors";

const router = Router();

// Public, no sign-in: the web store's catalog without prices.
router.get("/storefront", async (_req, res) => {
  try {
    res.json({ success: true, data: await getStorefront() });
  } catch (err) {
    res.status(500).json({ success: false, message: sanitizeError(err, "getStorefront") });
  }
});

router.use(authenticateToken);
router.use(requireRole(Role.USER, Role.MED, Role.ADMIN));

router.get("/", commerceController.getPublicProducts);
// Reviews: everyone signed in reads approved ones; only medical professionals with a delivered order write one.
router.get("/reviews/mine", requireRole(Role.MED), reviewController.getMyReviews);
router.get("/:id", commerceController.getPublicProductById);
router.get("/:id/reviews", reviewController.getProductReviews);
router.post("/:id/reviews", requireRole(Role.MED), reviewController.receiveReviewMedia, reviewController.createProductReview);

export default router;
