import { Request, Response } from "express";
import * as authService from "../../services/auth.service";
import { Role } from "../../generated/prisma/enums";
import { sanitizeError } from "../../utils/errors";

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function login(req: Request, res: Response) {
  try {
    const { email, password } = req.body;

    const errors: string[] = [];

    if (!email || !isValidEmail(email)) {
      errors.push("Valid email is required");
    }

    if (!password) {
      errors.push("Password is required");
    }

    if (errors.length > 0) {
      res.status(400).json({ success: false, message: "Validation failed", errors });
      return;
    }

    const result = await authService.login({
      email: email.toLowerCase().trim(),
      password,
    });

    // Admins get a code by email first (only admins do), then call /login/verify.
    if ("otpRequired" in result) {
      res.json({ success: true, message: "Enter the code we sent to your email", data: result });
      return;
    }

    // Sales reps sign in to prepare draft orders; their API access stays limited server-side.
    if (result.user.role !== Role.ADMIN && result.user.role !== Role.SALES_REP) {
      throw new Error("Access denied. Admin or sales rep account required.");
    }

    res.json({
      success: true,
      message: "Login successful",
      data: result,
    });
  } catch (error) {
    res.status(401).json({ success: false, message: sanitizeError(error, "webLogin") });
  }
}

export async function verifyLogin(req: Request, res: Response) {
  try {
    const { challengeId, code } = req.body ?? {};
    if (typeof challengeId !== "string" || !challengeId || typeof code !== "string" || !code.trim()) {
      res.status(400).json({ success: false, message: "Enter the 6-digit code." });
      return;
    }

    const result = await authService.verifyLoginCode(challengeId, code);
    if (result.user.role !== Role.ADMIN && result.user.role !== Role.SALES_REP) {
      throw new Error("Access denied. Admin or sales rep account required.");
    }
    res.json({ success: true, message: "Login successful", data: result });
  } catch (error) {
    res.status(401).json({ success: false, message: sanitizeError(error, "webLogin") });
  }
}
