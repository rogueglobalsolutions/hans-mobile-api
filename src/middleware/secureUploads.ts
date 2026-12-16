import { Request, Response, NextFunction } from "express";
import path from "path";
import prisma from "../config/prisma";
import { Role } from "../generated/prisma/enums";
import { authenticateToken } from "./auth";

const publicDirectories = new Set(["ads", "product-images", "trainings-bg-img", "trainings-speaker-img"]);

// Upload filenames are timestamped and never rewritten, so public files can be cached by
// devices for a week. Private files must never sit in a shared cache; clients revalidate
// them via ETag on every use.
export function setUploadCacheHeaders(res: Response, filePath: string) {
  const directory = path.basename(path.dirname(filePath));
  res.setHeader(
    "Cache-Control",
    publicDirectories.has(directory) ? "public, max-age=604800" : "private, no-cache",
  );
}
const privateDirectories = new Set([
  "verifications", "profile-pictures", "ba-media", "contest-media", "training-docs",
  "chat", "training-requests", "shipping-labels", "review-media",
]);

async function canReadPrivateUpload(directory: string, filePath: string, userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!user) return false;
  const admin = user.role === Role.ADMIN;

  switch (directory) {
    case "verifications":
      return !!await prisma.user.findFirst({
        where: { OR: [{ idDocumentFrontPath: filePath }, { idDocumentBackPath: filePath }], ...(admin ? {} : { id: userId }) },
        select: { id: true },
      });
    case "profile-pictures":
      return !!await prisma.user.findFirst({ where: { profilePicturePath: filePath }, select: { id: true } });
    case "ba-media":
      return !!await prisma.beforeAndAfterMedia.findFirst({
        where: { filePath, ...(admin ? {} : { entry: { userId } }) }, select: { id: true },
      });
    case "contest-media":
      return !!await prisma.contestEntryMedia.findFirst({
        where: { filePath, ...(admin ? {} : { entry: { userId } }) }, select: { id: true },
      });
    case "training-docs":
      return admin && !!await prisma.trainingDocument.findFirst({ where: { filePath }, select: { id: true } });
    case "chat":
      return !!await prisma.chatMessage.findFirst({ where: { imageUrl: filePath }, select: { id: true } });
    case "training-requests":
      return !!await prisma.trainingChangeRequest.findFirst({
        where: { supportingDocumentPath: filePath, ...(admin ? {} : { enrollment: { userId } }) },
        select: { id: true },
      });
    case "shipping-labels":
      return !!await prisma.shippingLabel.findFirst({
        where: { labelUrl: filePath, ...(admin ? {} : { order: { userId } }) }, select: { id: true },
      });
    case "review-media":
      // Approved reviews are for every signed-in account; pending or hidden ones only for their author and admins.
      return !!await prisma.productReviewMedia.findFirst({
        where: { filePath, ...(admin ? {} : { review: { OR: [{ status: "APPROVED" }, { userId }] } }) },
        select: { id: true },
      });
    default:
      return false;
  }
}

export function secureUploads(req: Request, res: Response, next: NextFunction) {
  const parts = req.path.split("/").filter(Boolean);
  if (parts.length !== 2 || !/^[A-Za-z0-9._-]+$/.test(parts[1]) || parts[1] === "." || parts[1] === "..") {
    res.status(404).end();
    return;
  }
  const [directory, filename] = parts;
  if (publicDirectories.has(directory)) return next();
  if (!privateDirectories.has(directory)) {
    res.status(404).end();
    return;
  }
  authenticateToken(req, res, () => {
    canReadPrivateUpload(directory, `uploads/${directory}/${filename}`, (req as any).userId as string)
      .then(allowed => allowed ? next() : res.status(404).end())
      .catch(next);
  });
}
