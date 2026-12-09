import fs from "fs/promises";
import path from "path";
import prisma from "../config/prisma";

const CHAT_UPLOAD_DIR = path.join(process.cwd(), "uploads", "chat");
// An upload is sent as a message within seconds; a day leaves room for slow or retried sends.
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

const MESSAGE_SELECT = {
  id: true,
  message: true,
  imageUrl: true,
  createdAt: true,
  user: {
    select: {
      id: true,
      fullName: true,
      profilePicturePath: true,
    },
  },
} as const;

export async function saveMessage(userId: string, message?: string, imageUrl?: string) {
  return prisma.chatMessage.create({
    data: { userId, message, imageUrl },
    select: MESSAGE_SELECT,
  });
}

export async function getRecentMessages(limit = 50) {
  const messages = await prisma.chatMessage.findMany({
    take: limit,
    orderBy: { createdAt: "desc" },
    select: MESSAGE_SELECT,
  });

  // Return in chronological order (oldest first)
  return messages.reverse();
}

/**
 * Deletes chat images that were uploaded but never sent in a message. Only files older than the
 * grace period are touched, so an upload whose message is still on its way is left alone. Matching
 * is by file name, whatever form (relative path, leading slash, full URL) the message stored.
 */
export async function removeOrphanChatImages(graceMs = ORPHAN_GRACE_MS) {
  let names: string[];
  try {
    names = await fs.readdir(CHAT_UPLOAD_DIR);
  } catch {
    return 0;
  }
  const cutoff = Date.now() - graceMs;
  const old: string[] = [];
  for (const name of names) {
    try {
      const stat = await fs.stat(path.join(CHAT_UPLOAD_DIR, name));
      if (stat.isFile() && stat.mtimeMs < cutoff) old.push(name);
    } catch {
      // Removed meanwhile.
    }
  }
  if (!old.length) return 0;

  const used = await prisma.chatMessage.findMany({
    where: { imageUrl: { not: null } },
    select: { imageUrl: true },
  });
  const sent = new Set(used.map((row) => path.posix.basename(row.imageUrl!.split("?")[0])));

  let removed = 0;
  for (const name of old) {
    if (sent.has(name)) continue;
    try {
      await fs.unlink(path.join(CHAT_UPLOAD_DIR, name));
      removed++;
    } catch {
      // Already gone.
    }
  }
  if (removed) console.log(`[chat] removed ${removed} unsent chat image(s)`);
  return removed;
}
