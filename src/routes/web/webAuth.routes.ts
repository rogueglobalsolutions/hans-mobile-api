import { Router } from "express";
import * as webAuthController from "../../controllers/web/webAuth.controller";
import * as adminAccess from "../../controllers/adminAccess.controller";
import { loginLimiter } from "../../middleware/rateLimit";

const router = Router();

router.post("/login", loginLimiter, webAuthController.login);
router.post("/login/verify", webAuthController.verifyLogin);
router.post("/invite/check", adminAccess.checkInvite);
router.post("/invite/accept", adminAccess.acceptInvite);

export default router;
