import { Request, Response } from "express";
import * as service from "../services/shippingAddress.service";
import { sanitizeError } from "../utils/errors";

function fail(res: Response, err: unknown, operation: string) {
  if (err instanceof service.ShippingAddressError) {
    res.status(err.status).json({ success: false, message: err.message });
    return;
  }
  res.status(500).json({ success: false, message: sanitizeError(err, operation) });
}

const userIdOf = (req: Request) => (req as any).userId as string;

export async function list(req: Request, res: Response) {
  try {
    res.json({ success: true, data: await service.listShippingAddresses(userIdOf(req)) });
  } catch (err) {
    fail(res, err, "listShippingAddresses");
  }
}

export async function create(req: Request, res: Response) {
  try {
    res.status(201).json({ success: true, data: await service.createShippingAddress(userIdOf(req), req.body ?? {}) });
  } catch (err) {
    fail(res, err, "createShippingAddress");
  }
}

export async function update(req: Request, res: Response) {
  try {
    res.json({ success: true, data: await service.updateShippingAddress(userIdOf(req), String(req.params.id), req.body ?? {}) });
  } catch (err) {
    fail(res, err, "updateShippingAddress");
  }
}

export async function remove(req: Request, res: Response) {
  try {
    await service.deleteShippingAddress(userIdOf(req), String(req.params.id));
    res.json({ success: true });
  } catch (err) {
    fail(res, err, "deleteShippingAddress");
  }
}
