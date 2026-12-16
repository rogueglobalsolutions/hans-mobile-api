import fs from "fs";
import path from "path";
import { Request, Response } from "express";
import sharp from "sharp";
import * as collections from "../services/collection.service";
import { removeQuietly } from "../utils/removeQuietly";
import * as customers from "../services/adminCustomer.service";
import { sanitizeError } from "../utils/errors";

/** Admin: stored collections and customer account tools. */

function fail(res: Response, err: unknown, operation: string) {
  if (err instanceof collections.CollectionError || err instanceof customers.CustomerAdminError) {
    res.status(err.status).json({ success: false, message: err.message });
    return;
  }
  res.status(500).json({ success: false, message: sanitizeError(err, operation) });
}

const idOf = (req: Request) => String(req.params.id);
const adminIdOf = (req: Request) => (req as any).userId as string;
const bodyOf = (req: Request) => (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

function handle(operation: string, run: (req: Request) => Promise<unknown>, status = 200) {
  return async (req: Request, res: Response) => {
    try {
      const data = await run(req);
      res.status(status).json({ success: true, data: data ?? null });
    } catch (err) {
      fail(res, err, operation);
    }
  };
}

export const listCollections = handle("listCollections", () => collections.listCollections());
export const listVendors = handle("listCollectionVendors", () => collections.listVendors());
export const getCollection = handle("getCollection", (req) => collections.getCollection(idOf(req)));
export const createCollection = handle("createCollection", (req) => collections.createCollection(bodyOf(req)), 201);
export const updateCollection = handle("updateCollection", (req) => collections.updateCollection(idOf(req), bodyOf(req)));
export const deleteCollection = handle("deleteCollection", (req) => collections.deleteCollection(idOf(req)));

/**
 * Collection logo: kept whole (never cropped), shrunk to fit 800×400 and saved as PNG so a
 * transparent background stays transparent. Public, next to the store's other photos.
 */
export async function uploadCollectionLogo(req: Request, res: Response) {
  const file = req.file;
  let target: string | null = null;
  try {
    if (!file) throw new collections.CollectionError("Choose an image to upload");
    // Read into memory: on Windows sharp keeps a file it opened by path locked.
    const input = fs.readFileSync(file.path);
    const name = `logo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`;
    target = path.join(path.dirname(file.path), name);
    await sharp(input)
      .rotate()
      .resize({ width: 800, height: 400, fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toFile(target);
    const collection = await collections.setCollectionLogo(idOf(req), `uploads/ads/${name}`);
    target = null; // saved and in use: keep it
    res.status(201).json({ success: true, data: collection });
  } catch (err) {
    if (target) removeQuietly(target);
    if (!(err instanceof collections.CollectionError) && err instanceof Error && /unsupported image|Input buffer/i.test(err.message)) {
      res.status(400).json({ success: false, message: "That file is not an image we can read. Use a PNG, JPG or WebP." });
      return;
    }
    fail(res, err, "uploadCollectionLogo");
  } finally {
    if (file) removeQuietly(file.path);
  }
}

export const removeCollectionLogo = handle("removeCollectionLogo", (req) => collections.setCollectionLogo(idOf(req), null));

export const getCustomerAccount = handle("getCustomerAccount", (req) => customers.getCustomerAccount(idOf(req)));
export const createCustomer = handle("createCustomer", (req) => customers.createCustomer(bodyOf(req)), 201);
export const updateCustomer = handle("updateCustomer", (req) => customers.updateCustomer(idOf(req), bodyOf(req)));
export const changeCustomerRole = handle("changeCustomerRole", (req) =>
  customers.changeCustomerRole(idOf(req), bodyOf(req).role),
);
export const suspendCustomer = handle("suspendCustomer", (req) => customers.suspendCustomer(idOf(req)));
export const reactivateCustomer = handle("reactivateCustomer", (req) => customers.reactivateCustomer(idOf(req)));
export const adjustCustomerCredits = handle("adjustCustomerCredits", (req) =>
  customers.adjustCustomerCredits(idOf(req), adminIdOf(req), bodyOf(req)),
);
