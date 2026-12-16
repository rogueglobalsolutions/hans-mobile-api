import { Router } from "express";
import * as commerceController from "../controllers/commerce.controller";
import * as shippingAddressController from "../controllers/shippingAddress.controller";
import { authenticateToken, requireRole } from "../middleware/auth";
import { Role } from "../generated/prisma/enums";

const router = Router();

router.use(authenticateToken);
router.use(requireRole(Role.MED));

router.get("/checkout-profile", commerceController.getProductCheckoutProfile);
// Saved delivery addresses (declared before "/:id").
router.get("/addresses", shippingAddressController.list);
router.post("/addresses", shippingAddressController.create);
router.patch("/addresses/:id", shippingAddressController.update);
router.delete("/addresses/:id", shippingAddressController.remove);
router.post("/address-check", commerceController.checkShippingAddress);
router.post("/quote", commerceController.quoteProductOrder);
router.post("/create-intent", commerceController.createProductOrderIntent);
router.post("/confirm", commerceController.confirmProductOrderPayment);
router.post("/discard-intent", commerceController.discardProductOrderIntent);
router.get("/my", commerceController.getMyOrders);
router.get("/:id", commerceController.getMyOrderById);
router.post("/:id/request-cancellation", commerceController.requestOrderCancellation);

export default router;
