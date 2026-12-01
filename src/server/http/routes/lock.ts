import { Router, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { requireSession } from "../requireSession";
import { acquire, getLockState, isLockOwner, release, renew } from "../../lock";
import { recordEvent } from "../../activity";
import { broadcastActivity, broadcastLockState } from "../../realtime";
import type { Session } from "../../sessions";

function sessionOf(res: Response): Session {
  return res.locals.session as Session;
}

// Cancelled-withdrawal modes: any other query value is treated as absent.
function isCancelMode(value: unknown): boolean {
  return value === "withdraw" || value === "deposit";
}

export function createLockRouter(db: Database.Database): Router {
  const router = Router();

  // Deliberately NOT async: Express 4 does not forward rejected promises to
  // errorHandler, so a thrown ApiError must be a synchronous throw.

  // POST /api/lock — acquire (201) or extend own lease (200)
  router.post("/lock", requireSession, (req: Request, res: Response) => {
    const session = sessionOf(res);
    const alreadyMine = isLockOwner(session.id);
    acquire(session.id, session.userName);
    broadcastLockState();
    res.status(alreadyMine ? 200 : 201).json({ lock: getLockState(session.id) });
  });

  // POST /api/lock/renew — extend own lease
  router.post("/lock/renew", requireSession, (req: Request, res: Response) => {
    const session = sessionOf(res);
    renew(session.id);
    broadcastLockState();
    res.json({ lock: getLockState(session.id) });
  });

  // GET /api/lock — current lock state for this session
  router.get("/lock", requireSession, (req: Request, res: Response) => {
    res.json({ lock: getLockState(sessionOf(res).id) });
  });

  // DELETE /api/lock — release; idempotent 204. With ?cancelled=withdraw|deposit
  // while holding, writes exactly one transaction_cancelled row (reason "cancelled").
  router.delete("/lock", requireSession, (req: Request, res: Response) => {
    const session = sessionOf(res);
    const cancelled: unknown = req.query.cancelled;
    const released = release(session.id);

    if (released && isCancelMode(cancelled)) {
      const entry = db.transaction(() =>
        recordEvent(db, { eventType: "transaction_cancelled", userName: session.userName, reason: "cancelled" }),
      )();
      broadcastActivity(entry);
    }
    if (released) {
      broadcastLockState();
    }

    res.status(204).end();
  });

  return router;
}
