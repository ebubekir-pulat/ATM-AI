import { Router } from "express";
import type Database from "better-sqlite3";
import { requireSession } from "../requireSession";
import { listEntries } from "../../activity";
import type { ActivityEntry } from "../../../shared/types";

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  const number = Number(optionalString(value));
  return Number.isFinite(number) ? number : undefined;
}

export function createActivityRouter(db: Database.Database): Router {
  const router = Router();

  router.get("/activity", requireSession, (req, res) => {
    const eventType = optionalString(req.query.eventType) as ActivityEntry["eventType"] | undefined;
    const entries = listEntries(db, {
      eventType,
      userName: optionalString(req.query.userName),
      fromMs: finiteNumber(req.query.fromMs),
      toMs: finiteNumber(req.query.toMs),
      limit: finiteNumber(req.query.limit),
    });
    res.json({ entries });
  });

  return router;
}
