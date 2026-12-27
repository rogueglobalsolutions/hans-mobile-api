import multer from "multer";
import path from "path";
import fs from "fs";
import {
  checkedUpload,
  IMAGE_EXTENSIONS,
  OFFICE_EXTENSIONS,
  PDF_EXTENSIONS,
  safeExtension,
  UploadRejectedError,
} from "../utils/uploadSafety";

// Every upload below takes only the extensions in its allow-list, saves the file under a
// lowercase extension from that list, and then checks the file's first bytes (checkedUpload).
// See utils/uploadSafety.ts.

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function allowOnly(allowed: readonly string[], message: string) {
  return (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    if (safeExtension(file.originalname, file.mimetype, allowed)) cb(null, true);
    else cb(new UploadRejectedError(message));
  };
}

/** The extension the file is saved under; the filter has already refused anything outside the list. */
const extOf = (file: Express.Multer.File, allowed: readonly string[]) =>
  safeExtension(file.originalname, file.mimetype, allowed) ?? "";

const IMAGE_MESSAGE = "Invalid file type. Only JPEG, PNG, WebP, and HEIC images are allowed.";
const imageFileFilter = allowOnly(IMAGE_EXTENSIONS, IMAGE_MESSAGE);

// ─── Verification ID documents ───────────────────────────────────────────────

const verificationsDir = ensureDir(path.join(process.cwd(), "uploads", "verifications"));

const verificationStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, verificationsDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const timestamp = Date.now();
    const side = file.fieldname; // 'idDocumentFront' or 'idDocumentBack'
    cb(null, `${userId}_${timestamp}_${side}${extOf(file, IMAGE_EXTENSIONS)}`);
  },
});

export const upload = checkedUpload(multer({
  storage: verificationStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
}));

// ─── Training images ─────────────────────────────────────────────────────────

const trainingsBgDir = ensureDir(path.join(process.cwd(), "uploads", "trainings-bg-img"));
const trainingsSpeakerDir = ensureDir(path.join(process.cwd(), "uploads", "trainings-speaker-img"));

const trainingBgStorage = multer.diskStorage({
  destination: (_req, file, cb) => {
    cb(null, file.fieldname === "speakerImage" ? trainingsSpeakerDir : trainingsBgDir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    const prefix = file.fieldname === "speakerImage" ? "speaker" : "training";
    const suffix = Math.random().toString(36).slice(2, 6);
    cb(null, `${prefix}_${timestamp}_${suffix}${extOf(file, IMAGE_EXTENSIONS)}`);
  },
});

export const uploadTrainingBg = checkedUpload(multer({
  storage: trainingBgStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB — backgrounds can be larger
}));

// ─── Training cancellation supporting documents ─────────────────────────────

const trainingRequestsDir = ensureDir(path.join(process.cwd(), "uploads", "training-requests"));
const TRAINING_REQUEST_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ...PDF_EXTENSIONS];

const trainingRequestStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, trainingRequestsDir),
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    cb(null, `${userId}_request_${Date.now()}${extOf(file, TRAINING_REQUEST_EXTENSIONS)}`);
  },
});

export const uploadTrainingRequestDocument = checkedUpload(multer({
  storage: trainingRequestStorage,
  fileFilter: allowOnly(TRAINING_REQUEST_EXTENSIONS, "Supporting document must be a PDF, JPEG, PNG, or WebP file."),
  limits: { fileSize: 10 * 1024 * 1024 },
}));

// ─── Profile pictures ─────────────────────────────────────────────────────────

const profilePicturesDir = ensureDir(path.join(process.cwd(), "uploads", "profile-pictures"));

const profilePictureStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, profilePicturesDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    cb(null, `${userId}_profile_${Date.now()}${extOf(file, IMAGE_EXTENSIONS)}`);
  },
});

export const uploadProfilePicture = checkedUpload(multer({
  storage: profilePictureStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
}));

// ─── Before & After media ─────────────────────────────────────────────────────

const baMediaDir = ensureDir(path.join(process.cwd(), "uploads", "ba-media"));

const baMediaStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, baMediaDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const timestamp = Date.now();
    cb(null, `${userId}_ba_${timestamp}_${Math.random().toString(36).slice(2, 6)}${extOf(file, IMAGE_EXTENSIONS)}`);
  },
});

export const uploadBAMedia = checkedUpload(multer({
  storage: baMediaStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
}));

// ─── Contest media ────────────────────────────────────────────────────────────

const contestMediaDir = ensureDir(path.join(process.cwd(), "uploads", "contest-media"));
const CONTEST_EXTENSIONS = [...IMAGE_EXTENSIONS, ".mp4", ".mov", ".m4v", ".avi"];

const contestMediaStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, contestMediaDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const timestamp = Date.now();
    cb(null, `${userId}_contest_${timestamp}_${Math.random().toString(36).slice(2, 6)}${extOf(file, CONTEST_EXTENSIONS)}`);
  },
});

export const uploadContestMedia = checkedUpload(multer({
  storage: contestMediaStorage,
  fileFilter: allowOnly(
    CONTEST_EXTENSIONS,
    "Invalid file type. Only JPEG, PNG, WebP, HEIC images and MP4/MOV/AVI videos are allowed.",
  ),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB for videos
}));

// ─── Product review media ─────────────────────────────────────────────────────

const reviewMediaDir = ensureDir(path.join(process.cwd(), "uploads", "review-media"));

export const REVIEW_IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"];
export const REVIEW_VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".webm"];
const REVIEW_EXTENSIONS = [...REVIEW_IMAGE_EXTENSIONS, ...REVIEW_VIDEO_EXTENSIONS];

const reviewMediaStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, reviewMediaDir),
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    cb(null, `${userId}_review_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${extOf(file, REVIEW_EXTENSIONS)}`);
  },
});

// Photos and short videos; the per-kind size and count limits are checked in the review service.
export const uploadReviewMedia = checkedUpload(multer({
  storage: reviewMediaStorage,
  fileFilter: allowOnly(
    REVIEW_EXTENSIONS,
    "Review media must be a JPEG, PNG, WebP or HEIC photo, or an MP4, MOV or WebM video.",
  ),
  limits: { fileSize: 50 * 1024 * 1024, files: 6 },
}));

// ─── Training documents ───────────────────────────────────────────────────────

const trainingDocsDir = ensureDir(path.join(process.cwd(), "uploads", "training-docs"));
const TRAINING_DOC_EXTENSIONS = [...IMAGE_EXTENSIONS, ...PDF_EXTENSIONS, ...OFFICE_EXTENSIONS];

const trainingDocStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, trainingDocsDir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    cb(null, `doc_${timestamp}_${Math.random().toString(36).slice(2, 6)}${extOf(file, TRAINING_DOC_EXTENSIONS)}`);
  },
});

export const uploadTrainingDocs = checkedUpload(multer({
  storage: trainingDocStorage,
  fileFilter: allowOnly(TRAINING_DOC_EXTENSIONS, "Invalid file type. Only images, PDFs, and documents are allowed."),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB
}));

// ─── Ad images ───────────────────────────────────────────────────────────────

const adsDir = ensureDir(path.join(process.cwd(), "uploads", "ads"));

const adsStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, adsDir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    cb(null, `ad_${timestamp}_${Math.random().toString(36).slice(2, 6)}${extOf(file, IMAGE_EXTENSIONS)}`);
  },
});

export const uploadAdImage = checkedUpload(multer({
  storage: adsStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
}));

// Banner photos are wide and often come straight from a designer, so they get more room;
// the controller re-encodes them to a smaller JPEG in the same public folder.
export const uploadBannerImage = checkedUpload(multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, adsDir),
    filename: (_req, file, cb) =>
      cb(null, `upload_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${extOf(file, IMAGE_EXTENSIONS)}`),
  }),
  fileFilter: imageFileFilter,
  limits: { fileSize: 15 * 1024 * 1024 }, // 15 MB
}));

// ─── Chat images ──────────────────────────────────────────────────────────────

const chatImagesDir = ensureDir(path.join(process.cwd(), "uploads", "chat"));

const chatImageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, chatImagesDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const timestamp = Date.now();
    cb(null, `${userId}_${timestamp}${extOf(file, IMAGE_EXTENSIONS)}`);
  },
});

export const uploadChatImage = checkedUpload(multer({
  storage: chatImageStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
}));

// ─── Product images (admin catalog) ───────────────────────────────────────────

const productImagesDir = ensureDir(path.join(process.cwd(), "uploads", "product-images"));

const productImageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, productImagesDir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    cb(null, `product_${timestamp}_${Math.random().toString(36).slice(2, 6)}${extOf(file, IMAGE_EXTENSIONS)}`);
  },
});

export const uploadProductImage = checkedUpload(multer({
  storage: productImageStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
}));
