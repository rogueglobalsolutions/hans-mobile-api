import { Router } from "express";
import * as webAuthController from "../../controllers/web/webAuth.controller";
import { loginLimiter } from "../../middleware/rateLimit";

const router = Router();

router.post("/login", loginLimiter, webAuthController.login);
router.post("/login/verify", webAuthController.verifyLogin);

export default router;
