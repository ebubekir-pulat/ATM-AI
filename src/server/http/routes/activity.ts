import { Router } from "express";
import type Database from "better-sqlite3";
import { requireSession } from "../requireSession";
import { listEntries } from "../../activity";
import type { ActivityEntry } from "../../../shared/types";

function finiteNumber(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function createActivityRouter(db: Database.Database): Router {
  const router = Router();

  router.get("/activity", requireSession, (req, res) => {
    const eventType = typeof req.query.eventType === "string" ? req.query.eventType : undefined;
    const entries = listEntries(db, {
      eventType: eventType as ActivityEntry["eventType"] | undefined,
      userName: typeof req.query.userName === "string" ? req.query.userName : undefined,
      fromMs: finiteNumber(req.query.fromMs),
      toMs: finiteNumber(req.query.toMs),
      limit: Number(req.query.limit),
    });
    res.json({ entries });
  });

  return router;
}
