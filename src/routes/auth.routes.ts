import { Router } from "express";
import * as authController from "../controllers/auth.controller";
import { authenticateToken } from "../middleware/auth";
import { uploadProfilePicture } from "../middleware/upload";
import { loginLimiter, forgotPasswordLimiter, verifyOtpLimiter } from "../middleware/rateLimit";

const router = Router();

router.post("/register", authController.register);
router.post("/login", loginLimiter, authController.login);
router.post("/login/verify", authController.verifyLogin);
router.post("/forgot-password", forgotPasswordLimiter, authController.forgotPassword);
router.post("/verify-otp", verifyOtpLimiter, authController.verifyOtp);
router.post("/reset-password", authController.resetPassword);
router.patch("/profile", authenticateToken, authController.updateProfile);
router.patch("/profile/picture", authenticateToken, uploadProfilePicture.single("profilePicture"), authController.updateProfilePicture);
router.patch("/change-password", authenticateToken, authController.changePassword);
router.delete("/account", authenticateToken, authController.deleteAccount);

export default router;
