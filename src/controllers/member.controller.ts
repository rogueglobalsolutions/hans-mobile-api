import { Request, Response } from "express";
import * as pushService from "../services/push.service";
import * as cartService from "../services/cart.service";
import * as favoriteService from "../services/favorite.service";
import * as cartReminderService from "../services/cartReminder.service";
import { sanitizeError } from "../utils/errors";
import { verifyCartRemindersOffToken } from "../utils/jwt";

function sendError(res: Response, err: unknown, operation: string, status = 400) {
  res.status(status).json({ success: false, message: sanitizeError(err, operation) });
}

// ─── Push notifications ───────────────────────────────────────────────────────

export async function registerPushToken(req: Request, res: Response) {
  try {
    await pushService.registerToken((req as any).userId, req.body?.token, req.body?.platform);
    res.json({ success: true, message: "Push token registered" });
  } catch (err) {
    sendError(res, err, "registerPushToken");
  }
}

export async function unregisterPushToken(req: Request, res: Response) {
  try {
    await pushService.unregisterToken((req as any).userId, req.body?.token);
    res.json({ success: true, message: "Push token removed" });
  } catch (err) {
    sendError(res, err, "unregisterPushToken");
  }
}

export async function getPushConsole(req: Request, res: Response) {
  try {
    const data = await pushService.getConsole();
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getPushConsole", 500);
  }
}

export async function sendPushBroadcast(req: Request, res: Response) {
  try {
    const data = await pushService.broadcast((req as any).userId, req.body ?? {});
    res.json({ success: true, data, message: "Notification sent" });
  } catch (err) {
    sendError(res, err, "sendPushBroadcast");
  }
}

// ─── Cart ─────────────────────────────────────────────────────────────────────

export async function syncCart(req: Request, res: Response) {
  try {
    const data = await cartService.syncCart((req as any).userId, req.body?.items);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "syncCart");
  }
}

export async function getCart(req: Request, res: Response) {
  try {
    const data = await cartService.getCart((req as any).userId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getCart");
  }
}

/** Public: the "Stop cart reminders" link in the email. Answers with a small HTML page. */
export async function turnOffCartReminders(req: Request, res: Response) {
  const page = (title: string, text: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>` +
    `<body style="font-family:Arial,sans-serif;color:#0e1a33;max-width:480px;margin:64px auto;padding:0 20px">` +
    `<h1 style="color:#16305c;font-size:22px">${title}</h1><p style="line-height:1.5">${text}</p></body></html>`;
  const userId = verifyCartRemindersOffToken(String(req.query.token ?? ""));
  if (!userId) {
    res.status(400).type("html").send(page("This link has expired", "Sign in to the Hans Biomed store or app and contact us, and we will stop cart reminders for you."));
    return;
  }
  try {
    await cartReminderService.turnOffCartReminders(userId);
    res.type("html").send(page("Cart reminders are off", "You will not get any more emails about items left in your cart. Order emails, such as receipts and shipping updates, still arrive."));
  } catch (err) {
    console.error("turnOffCartReminders:", err);
    res.status(500).type("html").send(page("Something went wrong", "Please try the link again in a few minutes."));
  }
}

export async function getAbandonedCarts(req: Request, res: Response) {
  try {
    const hours = req.query.hours == null ? 24 : Number(req.query.hours);
    const data = await cartService.getAbandonedCarts(hours);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getAbandonedCarts", 500);
  }
}

// ─── Favorites ────────────────────────────────────────────────────────────────

export async function getFavorites(req: Request, res: Response) {
  try {
    const data = await favoriteService.getFavorites((req as any).userId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getFavorites", 500);
  }
}

export async function getFavoriteIds(req: Request, res: Response) {
  try {
    const data = await favoriteService.getFavoriteIds((req as any).userId);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, "getFavoriteIds", 500);
  }
}

export async function addFavorite(req: Request, res: Response) {
  try {
    await favoriteService.addFavorite((req as any).userId, req.body?.productId);
    res.json({ success: true, message: "Added to favorites" });
  } catch (err) {
    sendError(res, err, "addFavorite");
  }
}

export async function removeFavorite(req: Request, res: Response) {
  try {
    await favoriteService.removeFavorite((req as any).userId, String(req.params.productId));
    res.json({ success: true, message: "Removed from favorites" });
  } catch (err) {
    sendError(res, err, "removeFavorite");
  }
}
