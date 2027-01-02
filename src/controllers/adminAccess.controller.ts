import { Request, Response } from "express";
import * as adminAccess from "../services/adminAccess.service";
import { sanitizeError } from "../utils/errors";

function handle(operation: string, run: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      const data = await run(req);
      res.json({ success: true, data: data ?? null });
    } catch (err) {
      if (err instanceof adminAccess.AdminAccessError) {
        res.status(err.status).json({ success: false, message: err.message });
        return;
      }
      res.status(500).json({ success: false, message: sanitizeError(err, operation) });
    }
  };
}

const actorId = (req: Request) => (req as any).userId as string;

export const list = handle("listAdmins", () => adminAccess.listAdmins());

export const requestInviteCode = handle("inviteAdmin", (req) =>
  adminAccess.requestActionCode(actorId(req), adminAccess.parseInvite(req.body ?? {})),
);

export const invite = handle("inviteAdmin", (req) =>
  adminAccess.inviteAdmin(
    actorId(req),
    adminAccess.parseInvite(req.body ?? {}),
    req.body?.challengeId,
    req.body?.code,
  ),
);

export const cancelInvite = handle("cancelAdminInvite", (req) => adminAccess.cancelInvite(String(req.params.id)));

export const requestRemoveCode = handle("removeAdmin", (req) =>
  adminAccess.requestActionCode(actorId(req), { kind: "remove", userId: String(req.params.id) }),
);

export const remove = handle("removeAdmin", (req) =>
  adminAccess.removeAdmin(actorId(req), String(req.params.id), req.body?.challengeId, req.body?.code),
);

// Public: the person holding the emailed link is not signed in yet.
export const checkInvite = handle("acceptAdminInvite", (req) => adminAccess.checkInvite(req.body?.token));

export const acceptInvite = handle("acceptAdminInvite", (req) =>
  adminAccess.acceptInvite(req.body?.token, req.body?.phoneNumber, req.body?.password),
);
