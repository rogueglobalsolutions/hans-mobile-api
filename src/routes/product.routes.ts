import { Router } from "express";
import * as commerceController from "../controllers/commerce.controller";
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
router.get("/:id", commerceController.getPublicProductById);

export default router;
