import { Request, Response } from "express";
import * as salesRepService from "../services/salesRep.service";
import { sanitizeError } from "../utils/errors";
import { validateAndFormatPhone } from "../utils/phone";

export async function getTransactions(req: Request, res: Response) {
  try {
    const salesRepId = (req as any).userId as string;
    const transactions = await salesRepService.getRecentTransactions(salesRepId);
    res.json({ success: true, data: transactions });
  } catch (err) {
    const msg = sanitizeError(err, "getTransactions");
    res.status(500).json({ success: false, message: msg });
  }
}

export async function getEnrollees(req: Request, res: Response) {
  try {
    const data = await salesRepService.getEnrolleesByTraining();
    res.json({ success: true, data });
  } catch (err) {
    const msg = sanitizeError(err, "getEnrollees");
    res.status(500).json({ success: false, message: msg });
  }
}

export async function listSalesReps(req: Request, res: Response) {
  try {
    const reps = await salesRepService.listSalesReps();
    res.json({ success: true, data: reps });
  } catch (err) {
    const msg = sanitizeError(err, "listSalesReps");
    res.status(500).json({ success: false, message: msg });
  }
}

export async function createSalesRep(req: Request, res: Response) {
  try {
    const { fullName, email, phoneNumber, password } = req.body ?? {};
    const errors: string[] = [];

    const name = typeof fullName === "string" ? fullName.trim() : "";
    if (!name) errors.push("Full name is required");

    const mail = typeof email === "string" ? email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) errors.push("Valid email is required");

    let phone = "";
    if (typeof phoneNumber !== "string" || !phoneNumber.trim()) {
      errors.push("Phone number is required");
    } else {
      const check = validateAndFormatPhone(phoneNumber.trim());
      if (!check.isValid || !check.formatted) errors.push(check.error || "Invalid phone number format");
      else phone = check.formatted;
    }

    if (typeof password !== "string" || password.length < 8) {
      errors.push("Password must be at least 8 characters");
    }

    if (errors.length) {
      res.status(400).json({ success: false, message: errors[0], errors });
      return;
    }

    const rep = await salesRepService.createSalesRep(name, mail, phone, password);
    res.status(201).json({ success: true, data: rep });
  } catch (err) {
    const msg = sanitizeError(err, "createSalesRep");
    const status = msg.includes("already exists") ? 409 : 500;
    res.status(status).json({ success: false, message: msg });
  }
}
