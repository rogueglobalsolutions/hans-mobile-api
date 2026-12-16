import multer from "multer";
import path from "path";
import fs from "fs";

// ─── Shared file filter ───────────────────────────────────────────────────────

const imageFileFilter = (req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedMimes = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif", "application/octet-stream"];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Invalid file type. Only JPEG, PNG, WebP, and HEIC images are allowed."));
  }
};

// ─── Verification ID documents ───────────────────────────────────────────────

const verificationsDir = path.join(process.cwd(), "uploads", "verifications");
if (!fs.existsSync(verificationsDir)) {
  fs.mkdirSync(verificationsDir, { recursive: true });
}

const verificationStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, verificationsDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const timestamp = Date.now();
    const side = file.fieldname; // 'idDocumentFront' or 'idDocumentBack'
    const ext = path.extname(file.originalname);
    cb(null, `${userId}_${timestamp}_${side}${ext}`);
  },
});

export const upload = multer({
  storage: verificationStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
});

// ─── Training images ─────────────────────────────────────────────────────────

const trainingsBgDir = path.join(process.cwd(), "uploads", "trainings-bg-img");
if (!fs.existsSync(trainingsBgDir)) {
  fs.mkdirSync(trainingsBgDir, { recursive: true });
}

const trainingsSpeakerDir = path.join(process.cwd(), "uploads", "trainings-speaker-img");
if (!fs.existsSync(trainingsSpeakerDir)) {
  fs.mkdirSync(trainingsSpeakerDir, { recursive: true });
}

const trainingBgStorage = multer.diskStorage({
  destination: (_req, file, cb) => {
    cb(null, file.fieldname === "speakerImage" ? trainingsSpeakerDir : trainingsBgDir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    const ext = path.extname(file.originalname);
    const prefix = file.fieldname === "speakerImage" ? "speaker" : "training";
    const suffix = Math.random().toString(36).slice(2, 6);
    cb(null, `${prefix}_${timestamp}_${suffix}${ext}`);
  },
});

export const uploadTrainingBg = multer({
  storage: trainingBgStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB — backgrounds can be larger
});

// ─── Training cancellation supporting documents ─────────────────────────────

const trainingRequestsDir = path.join(process.cwd(), "uploads", "training-requests");
if (!fs.existsSync(trainingRequestsDir)) {
  fs.mkdirSync(trainingRequestsDir, { recursive: true });
}

const trainingRequestStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, trainingRequestsDir),
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const ext = path.extname(file.originalname);
    cb(null, `${userId}_request_${Date.now()}${ext}`);
  },
});

export const uploadTrainingRequestDocument = multer({
  storage: trainingRequestStorage,
  fileFilter: (_req, file, cb) => {
    const allowed = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "application/pdf",
    ];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error("Supporting document must be a PDF, JPEG, PNG, or WebP file."));
  },
  limits: { fileSize: 10 * 1024 * 1024 },
});

// ─── Profile pictures ─────────────────────────────────────────────────────────

const profilePicturesDir = path.join(process.cwd(), "uploads", "profile-pictures");
if (!fs.existsSync(profilePicturesDir)) {
  fs.mkdirSync(profilePicturesDir, { recursive: true });
}

const profilePictureStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, profilePicturesDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const ext = path.extname(file.originalname);
    cb(null, `${userId}_profile_${Date.now()}${ext}`);
  },
});

export const uploadProfilePicture = multer({
  storage: profilePictureStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
});

// ─── Before & After media ─────────────────────────────────────────────────────

const baMediaDir = path.join(process.cwd(), "uploads", "ba-media");
if (!fs.existsSync(baMediaDir)) {
  fs.mkdirSync(baMediaDir, { recursive: true });
}

const baMediaStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, baMediaDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const timestamp = Date.now();
    const ext = path.extname(file.originalname);
    cb(null, `${userId}_ba_${timestamp}_${Math.random().toString(36).slice(2, 6)}${ext}`);
  },
});

export const uploadBAMedia = multer({
  storage: baMediaStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});

// ─── Contest media ────────────────────────────────────────────────────────────

const contestMediaDir = path.join(process.cwd(), "uploads", "contest-media");
if (!fs.existsSync(contestMediaDir)) {
  fs.mkdirSync(contestMediaDir, { recursive: true });
}

const contestMediaStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, contestMediaDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const timestamp = Date.now();
    const ext = path.extname(file.originalname);
    cb(null, `${userId}_contest_${timestamp}_${Math.random().toString(36).slice(2, 6)}${ext}`);
  },
});

const contestFileFilter = (req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedMimes = [
    "image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif",
    "video/mp4", "video/quicktime", "video/x-msvideo",
    "application/octet-stream", // React Native sometimes sends this for picked media
  ];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Invalid file type. Only JPEG, PNG, WebP, HEIC images and MP4/MOV/AVI videos are allowed."));
  }
};

export const uploadContestMedia = multer({
  storage: contestMediaStorage,
  fileFilter: contestFileFilter,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB for videos
});

// ─── Product review media ─────────────────────────────────────────────────────

const reviewMediaDir = path.join(process.cwd(), "uploads", "review-media");
if (!fs.existsSync(reviewMediaDir)) {
  fs.mkdirSync(reviewMediaDir, { recursive: true });
}

export const REVIEW_IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"];
export const REVIEW_VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".webm"];

const reviewMediaStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, reviewMediaDir),
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${userId}_review_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
  },
});

// Photos and short videos; the per-kind size and count limits are checked in the review service.
export const uploadReviewMedia = multer({
  storage: reviewMediaStorage,
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const knownExt = REVIEW_IMAGE_EXTENSIONS.includes(ext) || REVIEW_VIDEO_EXTENSIONS.includes(ext);
    const knownMime =
      file.mimetype.startsWith("image/") || file.mimetype.startsWith("video/") || file.mimetype === "application/octet-stream";
    if (knownExt && knownMime) cb(null, true);
    else cb(new Error("Review media must be a JPEG, PNG, WebP or HEIC photo, or an MP4, MOV or WebM video."));
  },
  limits: { fileSize: 50 * 1024 * 1024, files: 6 },
});

// ─── Training documents ───────────────────────────────────────────────────────

const trainingDocsDir = path.join(process.cwd(), "uploads", "training-docs");
if (!fs.existsSync(trainingDocsDir)) {
  fs.mkdirSync(trainingDocsDir, { recursive: true });
}

const trainingDocStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, trainingDocsDir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    const ext = path.extname(file.originalname);
    cb(null, `doc_${timestamp}_${Math.random().toString(36).slice(2, 6)}${ext}`);
  },
});

const trainingDocFileFilter = (req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  // Allow images, PDFs, and common document types
  const allowedMimes = [
    "image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif",
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/octet-stream",
  ];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Invalid file type. Only images, PDFs, and documents are allowed."));
  }
};

export const uploadTrainingDocs = multer({
  storage: trainingDocStorage,
  fileFilter: trainingDocFileFilter,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB
});

// ─── Ad images ───────────────────────────────────────────────────────────────

const adsDir = path.join(process.cwd(), "uploads", "ads");
if (!fs.existsSync(adsDir)) {
  fs.mkdirSync(adsDir, { recursive: true });
}

const adsStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, adsDir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    const ext = path.extname(file.originalname);
    cb(null, `ad_${timestamp}_${Math.random().toString(36).slice(2, 6)}${ext}`);
  },
});

export const uploadAdImage = multer({
  storage: adsStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
});

// Banner photos are wide and often come straight from a designer, so they get more room;
// the controller re-encodes them to a smaller JPEG in the same public folder.
export const uploadBannerImage = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, adsDir),
    filename: (_req, file, cb) =>
      cb(null, `upload_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${path.extname(file.originalname)}`),
  }),
  fileFilter: imageFileFilter,
  limits: { fileSize: 15 * 1024 * 1024 }, // 15 MB
});

// ─── Chat images ──────────────────────────────────────────────────────────────

const chatImagesDir = path.join(process.cwd(), "uploads", "chat");
if (!fs.existsSync(chatImagesDir)) {
  fs.mkdirSync(chatImagesDir, { recursive: true });
}

const chatImageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, chatImagesDir);
  },
  filename: (req, file, cb) => {
    const userId = (req as any).userId || "unknown";
    const timestamp = Date.now();
    const ext = path.extname(file.originalname);
    cb(null, `${userId}_${timestamp}${ext}`);
  },
});

export const uploadChatImage = multer({
  storage: chatImageStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});

// ─── Product images (admin catalog) ───────────────────────────────────────────

const productImagesDir = path.join(process.cwd(), "uploads", "product-images");
if (!fs.existsSync(productImagesDir)) {
  fs.mkdirSync(productImagesDir, { recursive: true });
}

const productImageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, productImagesDir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    const ext = path.extname(file.originalname);
    cb(null, `product_${timestamp}_${Math.random().toString(36).slice(2, 6)}${ext}`);
  },
});

export const uploadProductImage = multer({
  storage: productImageStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});
