import { Request, Response } from "express";
import * as collections from "../services/collection.service";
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
