import { Router, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { ApiError } from "../errors";
import { requireSession } from "../requireSession";
import { MAX_AMOUNT_CENTS } from "../../config";
import { broadcastAccount, broadcastActivity } from "../../realtime";
import { deposit, withdraw, type TxResult } from "../../account";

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
      const amountCents = parseAmountCents(req.body?.amountCents);
      const result = run(db, res.locals.session.userName, amountCents);

      if (!result.ok) {
        // The entry was already committed by the account transaction.
        // INVALID_AMOUNT never reaches here: parseAmountCents rejects it first.
        if (result.entry !== null) {
          broadcastActivity(result.entry);
        }
        throw new ApiError(400, result.code, result.message);
      }

      broadcastAccount(result.account);
      broadcastActivity(result.entry);
      res.json({ account: result.account });
    };
  }

  // Deliberately NOT async: Express 4 does not forward rejected promises to
  // errorHandler, so a thrown ApiError must be a synchronous throw.
  router.post("/transactions/withdraw", requireSession, transactionHandler(withdraw));
  router.post("/transactions/deposit", requireSession, transactionHandler(deposit));

  return router;
}
