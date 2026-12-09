import { Request, Response } from "express";
import fs from "fs";
import * as trainingService from "../services/training.service";
import {
  TRAINING_TYPE_FROM_LABEL,
  TRAINING_BRAND_FROM_LABEL,
  TRAINING_LEVEL_FROM_LABEL,
  TRAINING_TYPE_LABELS,
  TRAINING_BRAND_LABELS,
  TRAINING_LEVEL_LABELS,
  TRAINING_LEVEL_PRICING,
  learningFormatsFromLabels,
  learningFormatsToLabels,
  LearningFormat,
} from "../utils/trainingEnums";
import { TrainingType, TrainingBrand, TrainingLevel } from "../generated/prisma/enums";

function removeRejectedTrainingImages(req: Request) {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  for (const group of Object.values(files || {})) {
    for (const file of group) fs.rmSync(file.path, { force: true });
  }
}

// ─── Types ────────────────────────────────────────────────────────────────────

type SubOption = { label: string; price: number; creditScore: number };

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatTrainingResponse(training: any) {
  const learningFormats = Array.isArray(training.learningFormats)
    ? learningFormatsToLabels(training.learningFormats as LearningFormat[])
    : [];

  return {
    ...training,
    type:            TRAINING_TYPE_LABELS[training.type as TrainingType]  ?? training.type,
    brand:           TRAINING_BRAND_LABELS[training.brand as TrainingBrand] ?? training.brand,
    level:           TRAINING_LEVEL_LABELS[training.level as TrainingLevel] ?? training.level,
    learningFormats,
  };
}

function parseSubOptions(raw: any, errors: string[]): SubOption[] | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) {
      errors.push("subOptions must be a JSON array");
      return undefined;
    }
    return parsed as SubOption[];
  } catch {
    errors.push("subOptions must be valid JSON");
    return undefined;
  }
}

// ─── Admin: Create Training ───────────────────────────────────────────────────

export async function createTraining(req: Request, res: Response) {
  let persisted = false;
  try {
    const {
      type: typeLabel,
      brand: brandLabel,
      level: levelLabel,
      learningFormats: learningFormatLabels,
      title,
      speaker,
      speakerIntro,
      productsUsed,
      areasCovered,
      description,
      location,
      scheduledAt: scheduledAtRaw,
      endsAt: endsAtRaw,
      subOptions: subOptionsRaw,
    } = req.body;

    const errors: string[] = [];

    // Required field validation
    if (!typeLabel)            errors.push("type is required");
    if (!brandLabel)           errors.push("brand is required");
    if (!levelLabel)           errors.push("level is required");
    if (!title?.trim())        errors.push("title is required");
    if (!speaker?.trim())      errors.push("speaker is required");
    if (!speakerIntro?.trim()) errors.push("speakerIntro is required");
    if (!areasCovered?.trim()) errors.push("areasCovered is required");
    if (!description?.trim())  errors.push("description is required");
    if (!location?.trim())     errors.push("location is required");
    if (!scheduledAtRaw)       errors.push("scheduledAt is required");

    // Parse scheduledAt
    let scheduledAt: Date | undefined;
    if (scheduledAtRaw) {
      scheduledAt = new Date(scheduledAtRaw);
      if (isNaN(scheduledAt.getTime())) {
        errors.push("scheduledAt must be a valid ISO 8601 date string");
        scheduledAt = undefined;
      }
    }
    let endsAt: Date | undefined;
    if (endsAtRaw) {
      endsAt = new Date(endsAtRaw);
      if (isNaN(endsAt.getTime())) {
        errors.push("endsAt must be a valid ISO 8601 date string");
        endsAt = undefined;
      }
    } else {
      endsAt = scheduledAt;
    }
    if (scheduledAt && endsAt && endsAt < scheduledAt) {
      errors.push("endsAt cannot be before scheduledAt");
    }

    // Enum label validation
    const type = TRAINING_TYPE_FROM_LABEL[typeLabel];
    if (typeLabel && !type) {
      errors.push(`Invalid type "${typeLabel}". Must be one of: ${Object.keys(TRAINING_TYPE_FROM_LABEL).join(", ")}`);
    }

    const brand = TRAINING_BRAND_FROM_LABEL[brandLabel];
    if (brandLabel && !brand) {
      errors.push(`Invalid brand "${brandLabel}". Must be one of: ${Object.keys(TRAINING_BRAND_FROM_LABEL).join(", ")}`);
    }

    const level = TRAINING_LEVEL_FROM_LABEL[levelLabel];
    if (levelLabel && !level) {
      errors.push(`Invalid level "${levelLabel}". Must be one of: ${Object.keys(TRAINING_LEVEL_FROM_LABEL).join(", ")}`);
    }

    // learningFormats
    let parsedLearningFormatLabels: string[] = [];
    if (typeof learningFormatLabels === "string") {
      try {
        const parsed = JSON.parse(learningFormatLabels);
        if (Array.isArray(parsed)) parsedLearningFormatLabels = parsed;
      } catch {
        // leave as empty array
      }
    } else if (Array.isArray(learningFormatLabels)) {
      parsedLearningFormatLabels = learningFormatLabels;
    }

    let learningFormats: LearningFormat[] | null = null;
    if (parsedLearningFormatLabels.length === 0) {
      errors.push("learningFormats must be a non-empty array");
    } else {
      learningFormats = learningFormatsFromLabels(parsedLearningFormatLabels);
      if (!learningFormats) {
        errors.push("Invalid learningFormats. Each value must be one of: Demo, Didactic, Discussion");
      }
    }

    // subOptions — optional, only for MINT_LIFT_GROUP_TRAINING
    const subOptions = parseSubOptions(subOptionsRaw, errors);

    if (errors.length > 0) {
      return res.status(400).json({ success: false, message: "Validation failed", errors });
    }

    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const backgroundImagePath = files?.backgroundImage?.[0]
      ? `uploads/trainings-bg-img/${files.backgroundImage[0].filename}`
      : undefined;
    const speakerImagePath = files?.speakerImage?.[0]
      ? `uploads/trainings-speaker-img/${files.speakerImage[0].filename}`
      : undefined;

    const adminId = (req as any).userId as string;
    const { price, creditScore } = TRAINING_LEVEL_PRICING[level!];

    const training = await trainingService.createTraining({
      type:            type!,
      brand:           brand!,
      level:           level!,
      learningFormats: learningFormats!,
      title:           title.trim(),
      speaker:         speaker.trim(),
      speakerIntro:    speakerIntro.trim(),
      speakerImagePath,
      productsUsed:    productsUsed?.trim() || undefined,
      areasCovered:    areasCovered.trim(),
      description:     description.trim(),
      backgroundImagePath,
      location:        location?.trim(),
      scheduledAt,
      endsAt,
      price,
      creditScore,
      createdBy:       adminId,
      subOptions,
    });
    persisted = true;

    return res.status(201).json({
      success: true,
      message: "Training created successfully",
      data:    formatTrainingResponse(training),
    });
  } catch (err: any) {
    console.error("[createTraining]", err);
    return res.status(500).json({ success: false, message: "Failed to create training" });
  } finally {
    if (!persisted) removeRejectedTrainingImages(req);
  }
}

// ─── Admin: Update Training ───────────────────────────────────────────────────

export async function updateTraining(req: Request, res: Response) {
  let persisted = false;
  try {
    const trainingId = req.params.id as string;

    const {
      type: typeLabel,
      brand: brandLabel,
      level: levelLabel,
      learningFormats: learningFormatLabels,
      title,
      speaker,
      speakerIntro,
      productsUsed,
      areasCovered,
      description,
      location,
      scheduledAt: scheduledAtRaw,
      endsAt: endsAtRaw,
      subOptions: subOptionsRaw,
    } = req.body;

    const errors: string[] = [];

    let type: TrainingType | undefined;
    if (typeLabel !== undefined) {
      type = TRAINING_TYPE_FROM_LABEL[typeLabel];
      if (!type) {
        errors.push(`Invalid type "${typeLabel}". Must be one of: ${Object.keys(TRAINING_TYPE_FROM_LABEL).join(", ")}`);
      }
    }

    let brand: TrainingBrand | undefined;
    if (brandLabel !== undefined) {
      brand = TRAINING_BRAND_FROM_LABEL[brandLabel];
      if (!brand) {
        errors.push(`Invalid brand "${brandLabel}". Must be one of: ${Object.keys(TRAINING_BRAND_FROM_LABEL).join(", ")}`);
      }
    }

    let level: TrainingLevel | undefined;
    if (levelLabel !== undefined) {
      level = TRAINING_LEVEL_FROM_LABEL[levelLabel];
      if (!level) {
        errors.push(`Invalid level "${levelLabel}". Must be one of: ${Object.keys(TRAINING_LEVEL_FROM_LABEL).join(", ")}`);
      }
    }

    let learningFormats: LearningFormat[] | undefined;
    if (learningFormatLabels !== undefined) {
      let parsedLabels: string[] = [];
      if (typeof learningFormatLabels === "string") {
        try {
          const parsed = JSON.parse(learningFormatLabels);
          if (Array.isArray(parsed)) parsedLabels = parsed;
        } catch {
          // leave empty
        }
      } else if (Array.isArray(learningFormatLabels)) {
        parsedLabels = learningFormatLabels;
      }

      if (parsedLabels.length === 0) {
        errors.push("learningFormats must be a non-empty array");
      } else {
        const parsed = learningFormatsFromLabels(parsedLabels);
        if (!parsed) {
          errors.push("Invalid learningFormats. Each value must be one of: Demo, Didactic, Discussion");
        } else {
          learningFormats = parsed;
        }
      }
    }

    let scheduledAt: Date | null | undefined;
    if (scheduledAtRaw !== undefined) {
      if (scheduledAtRaw === null || scheduledAtRaw === "") {
        scheduledAt = null;
      } else {
        scheduledAt = new Date(scheduledAtRaw);
        if (isNaN(scheduledAt.getTime())) {
          errors.push("scheduledAt must be a valid ISO 8601 date string");
          scheduledAt = undefined;
        }
      }
    }
    let endsAt: Date | null | undefined;
    if (endsAtRaw !== undefined) {
      if (endsAtRaw === null || endsAtRaw === "") {
        endsAt = null;
      } else {
        endsAt = new Date(endsAtRaw);
        if (isNaN(endsAt.getTime())) {
          errors.push("endsAt must be a valid ISO 8601 date string");
          endsAt = undefined;
        }
      }
    }
    if (scheduledAt instanceof Date && endsAt instanceof Date && endsAt < scheduledAt) {
      errors.push("endsAt cannot be before scheduledAt");
    }

    // subOptions — optional
    const subOptions = subOptionsRaw !== undefined
      ? parseSubOptions(subOptionsRaw, errors)
      : undefined;

    if (errors.length > 0) {
      return res.status(400).json({ success: false, message: "Validation failed", errors });
    }

    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const backgroundImagePath = files?.backgroundImage?.[0]
      ? `uploads/trainings-bg-img/${files.backgroundImage[0].filename}`
      : undefined;
    const speakerImagePath = files?.speakerImage?.[0]
      ? `uploads/trainings-speaker-img/${files.speakerImage[0].filename}`
      : undefined;

    const training = await trainingService.updateTraining(trainingId, {
      ...(type             !== undefined && { type }),
      ...(brand            !== undefined && { brand }),
      ...(level            !== undefined && { level }),
      ...(learningFormats  !== undefined && { learningFormats }),
      ...(title?.trim()    && { title: title.trim() }),
      ...(speaker?.trim()  && { speaker: speaker.trim() }),
      ...(speakerIntro?.trim() && { speakerIntro: speakerIntro.trim() }),
      ...(speakerImagePath && { speakerImagePath }),
      ...(areasCovered?.trim() && { areasCovered: areasCovered.trim() }),
      ...(description?.trim()  && { description: description.trim() }),
      ...(location?.trim()     && { location: location.trim() }),
      ...(productsUsed !== undefined && { productsUsed: productsUsed?.trim() || null }),
      ...(scheduledAt  !== undefined && { scheduledAt }),
      ...(endsAt       !== undefined && { endsAt }),
      ...(backgroundImagePath  && { backgroundImagePath }),
      ...(subOptions   !== undefined && { subOptions }),
    });
    persisted = true;

    return res.json({
      success: true,
      message: "Training updated successfully",
      data:    formatTrainingResponse(training),
    });
  } catch (err: any) {
    if (err.message === "Training not found") {
      return res.status(404).json({ success: false, message: "Training not found" });
    }
    if (err.message?.includes("cannot be edited")) {
      return res.status(409).json({ success: false, message: err.message });
    }
    console.error("[updateTraining]", err);
    return res.status(500).json({ success: false, message: "Failed to update training" });
  } finally {
    if (!persisted) removeRejectedTrainingImages(req);
  }
}

// ─── MED: List Trainings ──────────────────────────────────────────────────────

export async function getTrainings(req: Request, res: Response) {
  try {
    const trainings = await trainingService.getTrainings((req as any).userId as string);
    return res.json({
      success: true,
      message: "Trainings retrieved successfully",
      data:    trainings.map(formatTrainingResponse),
    });
  } catch (err: any) {
    console.error("[getTrainings]", err);
    return res.status(500).json({ success: false, message: "Failed to retrieve trainings" });
  }
}

// ─── MED: Training Detail ─────────────────────────────────────────────────────

export async function getTrainingById(req: Request, res: Response) {
  try {
    const id = req.params.id as string;
    const requestingUserId = (req as any).userId as string | undefined;
    const training = await trainingService.getTrainingById(id, requestingUserId);
    return res.json({
      success: true,
      message: "Training retrieved successfully",
      data:    formatTrainingResponse(training),
    });
  } catch (err: any) {
    if (err.message === "Training not found") {
      return res.status(404).json({ success: false, message: "Training not found" });
    }
    console.error("[getTrainingById]", err);
    return res.status(500).json({ success: false, message: "Failed to retrieve training" });
  }
}

// ─── Admin: Delete Training ───────────────────────────────────────────────────

export async function deleteTraining(req: Request, res: Response) {
  try {
    const trainingId = req.params.id as string;
    const result = await trainingService.deleteTraining(trainingId);
    return res.json({ success: true, message: result.message });
  } catch (err: any) {
    if (err.message === "Training not found") {
      return res.status(404).json({ success: false, message: "Training not found" });
    }
    if (err.message?.includes("cannot be deleted")) {
      return res.status(409).json({ success: false, message: err.message });
    }
    console.error("[deleteTraining]", err);
    return res.status(500).json({ success: false, message: "Failed to delete training" });
  }
}

// ─── Admin: Cancel Training ───────────────────────────────────────────────────

export async function cancelTraining(req: Request, res: Response) {
  try {
    const trainingId = req.params.id as string;
    const adminId = (req as any).userId as string;
    const result = await trainingService.cancelTraining(trainingId, adminId);
    return res.json({ success: true, message: result.message });
  } catch (err: any) {
    const knownErrors = [
      "Training not found",
      "Training is already cancelled",
      "Completed training sessions",
      "Training with completed enrollees",
      "Training can only be cancelled",
      "No payment found",
    ];
    if (knownErrors.some((e) => err.message?.includes(e))) {
      return res.status(400).json({ success: false, message: err.message });
    }
    console.error("[cancelTraining]", err);
    return res.status(500).json({ success: false, message: "Failed to cancel training" });
  }
}

// ─── Admin: Enrollees for a Training ─────────────────────────────────────────

export async function getTrainingEnrollees(req: Request, res: Response) {
  try {
    const trainingId = req.params.id as string;
    const enrollees = await trainingService.getTrainingEnrollees(trainingId);
    return res.json({ success: true, data: enrollees });
  } catch (err: any) {
    console.error("[getTrainingEnrollees]", err);
    return res.status(500).json({ success: false, message: "Failed to retrieve enrollees" });
  }
}

// Admin: every paid training registration of one user (customer detail page).
export async function getUserTrainings(req: Request, res: Response) {
  try {
    const rows = await trainingService.getUserTrainingEnrollments(req.params.id as string);
    return res.json({
      success: true,
      data: rows.map((row) => ({ training: formatTrainingResponse(row.training), enrollment: row.enrollment })),
    });
  } catch (err: any) {
    console.error("[getUserTrainings]", err);
    return res.status(500).json({ success: false, message: "Failed to retrieve this user's trainings" });
  }
}

export async function completeEnrollment(req: Request, res: Response) {
  try {
    const data = await trainingService.markEnrollmentCompleted(
      req.params.id as string,
      req.params.enrollmentId as string,
      (req as any).userId as string,
    );
    return res.json({ success: true, message: "Enrollment marked completed", data });
  } catch (err: any) {
    const knownErrors = [
      "Enrollment not found",
      "Observer attendance",
      "Only paid",
      "Cancelled training",
      "Cancelled enrollment",
      "final session",
    ];
    if (knownErrors.some((message) => err.message?.includes(message))) {
      return res.status(400).json({ success: false, message: err.message });
    }
    console.error("[completeEnrollment]", err);
    return res.status(500).json({ success: false, message: "Failed to complete enrollment" });
  }
}
