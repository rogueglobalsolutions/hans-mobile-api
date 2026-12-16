import { NextFunction, Request, Response } from "express";
import multer from "multer";
import * as reviews from "../services/productReview.service";
import { uploadReviewMedia } from "../middleware/upload";
import { sanitizeError } from "../utils/errors";

function sendError(res: Response, err: unknown, operation: string, status = 500) {
  res.status(status).json({ success: false, message: sanitizeError(err, operation) });
}

/** Runs the media upload and turns multer's own errors into messages a customer can act on. */
export function receiveReviewMedia(req: Request, res: Response, next: NextFunction) {
  uploadReviewMedia.array("media", 6)(req, res, (err: unknown) => {
    if (!err) return next();
    let message = err instanceof Error ? err.message : "Could not read the uploaded files.";
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") message = "Each video must be 50 MB or smaller";
      else if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") message = "Add up to 6 photos or videos";
    }
    res.status(400).json({ success: false, message });
  });
}

export async function getProductReviews(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    const data = await reviews.getProductReviews(
      String(req.params.id),
      userId,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 10,
    );
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getProductReviews", 400);
  }
}

export async function createProductReview(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const data = await reviews.createProductReview(userId, String(req.params.id), req.body ?? {}, files);
    res.status(201).json({ success: true, data });
  } catch (err) {
    sendError(res, err, "createProductReview", 400);
  }
}

export async function getMyReviews(req: Request, res: Response) {
  try {
    const userId = (req as any).userId as string;
    res.json({ success: true, data: await reviews.getMyReviews(userId) });
  } catch (err) {
    sendError(res, err, "getMyReviews", 500);
  }
}

export async function getAdminReviews(req: Request, res: Response) {
  try {
    const data = await reviews.getAdminReviews({
      status: req.query.status as string | undefined,
      page: Number(req.query.page) || 1,
      limit: Number(req.query.limit) || 20,
      search: req.query.search as string | undefined,
    });
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getAdminReviews", 500);
  }
}

export async function moderateReview(req: Request, res: Response) {
  try {
    const adminId = (req as any).userId as string;
    const data = await reviews.moderateReview(String(req.params.id), req.body?.status, adminId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "moderateReview", 400);
  }
}

export async function deleteReview(req: Request, res: Response) {
  try {
    await reviews.deleteReview(String(req.params.id));
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, "deleteReview", 400);
  }
}
