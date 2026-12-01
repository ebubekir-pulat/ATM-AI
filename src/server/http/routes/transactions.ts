import { Router, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { ApiError } from "../errors";
import { requireSession } from "../requireSession";
import { MAX_AMOUNT_CENTS } from "../../config";
import { broadcastAccount, broadcastActivity, broadcastLockState } from "../../realtime";
import { deposit, withdraw, type TxResult } from "../../account";
import { isLockOwner, release } from "../../lock";
import type { Session } from "../../sessions";

// Broadcasts are best-effort; the HTTP response is the source of truth.

function parseAmountCents(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > MAX_AMOUNT_CENTS) {
    throw new ApiError(400, "INVALID_AMOUNT", "Enter a whole dollar amount.");
  }
  return value;
}

export function createTransactionsRouter(db: Database.Database): Router {
  const router = Router();

  function transactionHandler(
    run: (db: Database.Database, userName: string, amountCents: number) => TxResult,
  ) {
    return (req: Request, res: Response): void => {
      const session = res.locals.session as Session;
      if (!isLockOwner(session.id)) {
        throw new ApiError(409, "LOCK_NOT_HELD", "Start the transaction again from the home screen.");
      }

      try {
        const amountCents = parseAmountCents(req.body?.amountCents);
        const result = run(db, session.userName, amountCents);

        if (!result.ok) {
          // The entry was already committed by the account transaction.
          // INVALID_AMOUNT never reaches here: parseAmountCents rejects it first.
          if (result.entry !== null) {
            try {
              broadcastActivity(result.entry);
            } catch (err) {
              console.error(err);
            }
          }
          throw new ApiError(400, result.code, result.message);
        }

        try {
          broadcastAccount(result.account);
        } catch (err) {
          console.error(err);
        }

        try {
          broadcastActivity(result.entry);
        } catch (err) {
          console.error(err);
        }

        res.json({ account: result.account });
      } finally {
        release(session.id);
        try {
          broadcastLockState();
        } catch (err) {
          console.error(err);
        }
      }
    };
  }

  // Deliberately NOT async: Express 4 does not forward rejected promises to
  // errorHandler, so a thrown ApiError must be a synchronous throw.
  router.post("/transactions/withdraw", requireSession, transactionHandler(withdraw));
  router.post("/transactions/deposit", requireSession, transactionHandler(deposit));

  return router;
}
