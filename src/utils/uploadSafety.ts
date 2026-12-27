import fs from "fs";
import path from "path";
import type { Request, Response, NextFunction, RequestHandler } from "express";
import type multer from "multer";

// Upload hardening. The client controls both the file name and the mime type, so neither is
// trusted on its own:
// 1. the saved extension always comes from an allow-list (from the name, else from the mime type);
// 2. after multer writes the file, its first bytes must match that extension, or every file of
//    the request is deleted and the request is refused with 400.
// Without this, a file such as "page.html" sent as application/octet-stream was saved with its
// own extension and, in a public folder, served as a web page from the API domain.

export class UploadRejectedError extends Error {
  status = 400;
}

export const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"];
export const VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".webm", ".avi"];
export const PDF_EXTENSIONS = [".pdf"];
export const OFFICE_EXTENSIONS = [".doc", ".docx", ".xls", ".xlsx"];

const MIME_TO_EXTENSION: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/x-m4v": ".m4v",
  "video/webm": ".webm",
  "video/x-msvideo": ".avi",
  "application/pdf": ".pdf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
};

/** The extension to save the file under, or null when neither its name nor its mime type is allowed. */
export function safeExtension(originalName: string, mimeType: string, allowed: readonly string[]): string | null {
  const fromName = path.extname(originalName || "").toLowerCase();
  if (allowed.includes(fromName)) return fromName;
  const fromMime = MIME_TO_EXTENSION[(mimeType || "").toLowerCase()];
  if (fromMime && allowed.includes(fromMime)) return fromMime;
  return null;
}

const ascii = (bytes: Buffer, start: number, end: number) => bytes.subarray(start, end).toString("latin1");
const startsWith = (bytes: Buffer, signature: number[]) => signature.every((b, i) => bytes[i] === b);

// ISO media (HEIC/HEIF/MP4/MOV/M4V) keeps its type box at byte 4; older QuickTime files can start
// with another top-level atom instead of ftyp.
const isIsoMedia = (b: Buffer) => ["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].includes(ascii(b, 4, 8));

const CONTENT_CHECKS: Record<string, (b: Buffer) => boolean> = {
  ".jpg": (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  ".jpeg": (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  ".png": (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ".webp": (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP",
  ".heic": (b) => ascii(b, 4, 8) === "ftyp",
  ".heif": (b) => ascii(b, 4, 8) === "ftyp",
  ".mp4": isIsoMedia,
  ".mov": isIsoMedia,
  ".m4v": isIsoMedia,
  ".webm": (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]),
  ".avi": (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "AVI ",
  ".pdf": (b) => ascii(b, 0, 5) === "%PDF-",
  ".doc": (b) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  ".xls": (b) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  ".docx": (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  ".xlsx": (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
};

/** True when the file's first bytes match what its extension promises. */
export function contentMatchesExtension(head: Buffer, extension: string): boolean {
  const check = CONTENT_CHECKS[extension.toLowerCase()];
  return !!check && head.length >= 4 && check(head);
}

function readHead(filePath: string): Buffer {
  const fd = fs.openSync(filePath, "r");
  try {
    const head = Buffer.alloc(16);
    const read = fs.readSync(fd, head, 0, head.length, 0);
    return head.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

function uploadedFiles(req: Request): Express.Multer.File[] {
  const files: Express.Multer.File[] = [];
  if (req.file) files.push(req.file);
  if (Array.isArray(req.files)) files.push(...req.files);
  else if (req.files) for (const list of Object.values(req.files)) files.push(...list);
  return files;
}

/** Deletes every file of the request and returns false when any one fails the content check. */
export function verifyUploadedFiles(req: Request): boolean {
  const files = uploadedFiles(req);
  const ok = files.every((file) => {
    try {
      return contentMatchesExtension(readHead(file.path), path.extname(file.path));
    } catch {
      return false;
    }
  });
  if (!ok) {
    for (const file of files) {
      try {
        fs.rmSync(file.path, { force: true });
      } catch (err) {
        console.error("Could not delete a refused upload:", file.path, err);
      }
    }
  }
  return ok;
}

function withContentCheck(handler: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, (err?: unknown) => {
      if (err) return next(err);
      if (!verifyUploadedFiles(req)) {
        return next(new UploadRejectedError("The file's content does not match its type. Upload a real photo, video or document."));
      }
      next();
    });
  };
}

/** Same API as a multer instance (single/array/fields/none/any), with the content check added. */
export function checkedUpload(instance: multer.Multer): multer.Multer {
  return {
    single: (name) => withContentCheck(instance.single(name)),
    array: (name, maxCount) => withContentCheck(instance.array(name, maxCount)),
    fields: (fields) => withContentCheck(instance.fields(fields)),
    any: () => withContentCheck(instance.any()),
    none: () => instance.none(),
  };
}
