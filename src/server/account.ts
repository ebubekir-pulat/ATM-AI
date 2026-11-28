import type Database from "better-sqlite3";
import type { Account, ActivityEntry } from "../shared/types";
import { formatAUD } from "./money";
import { ApiError } from "./http/errors";
import { MAX_AMOUNT_CENTS, MAX_DEPOSIT_CENTS } from "./config";
import { recordEvent } from "./activity";

export function getAccount(db: Database.Database): Account {
  const row = db
    .prepare("SELECT balance_cents, updated_at_ms FROM account WHERE id = 1")
    .get() as { balance_cents: number; updated_at_ms: number } | undefined;

  if (row === undefined) {
    throw new ApiError(500, "INTERNAL", "Account is missing.");
  }

  return {
    balanceCents: row.balance_cents,
    balanceFormatted: formatAUD(row.balance_cents),
    updatedAtMs: row.updated_at_ms,
  };
}

export type TxResult =
  | { ok: true; account: Account; entry: ActivityEntry }
  | { ok: false; code: "INSUFFICIENT_FUNDS" | "AMOUNT_TOO_LARGE"; message: string; entry: ActivityEntry }
  | { ok: false; code: "INVALID_AMOUNT"; message: string; entry: null };

type TxKind = "withdraw" | "deposit";
type TxFailureCode = "INSUFFICIENT_FUNDS" | "AMOUNT_TOO_LARGE" | "INVALID_AMOUNT";

const FAILURE_MESSAGES: Record<TxFailureCode, string> = {
  INVALID_AMOUNT: "Enter a whole dollar amount.",
  INSUFFICIENT_FUNDS: "That is more than the balance.",
  AMOUNT_TOO_LARGE: `Deposits are limited to ${formatAUD(MAX_DEPOSIT_CENTS)} per transaction.`,
};

function executeTransaction(
  db: Database.Database,
  kind: TxKind,
  userName: string,
  amountCents: number,
): TxResult {
  const result = db.transaction((): TxResult => {
    const account = getAccount(db);

    if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
      return { ok: false, code: "INVALID_AMOUNT", message: FAILURE_MESSAGES.INVALID_AMOUNT, entry: null };
    }

    if (kind === "withdraw" && amountCents > account.balanceCents) {
      const entry = recordEvent(db, {
        eventType: "withdraw_failed",
        userName,
        amountCents,
        balanceAfterCents: account.balanceCents,
        reason: "insufficient_funds",
      });
      return { ok: false, code: "INSUFFICIENT_FUNDS", message: FAILURE_MESSAGES.INSUFFICIENT_FUNDS, entry };
    }

    if (kind === "deposit" && amountCents > MAX_DEPOSIT_CENTS) {
      const entry = recordEvent(db, {
        eventType: "deposit_failed",
        userName,
        amountCents,
        balanceAfterCents: account.balanceCents,
        reason: "amount_too_large",
      });
      return { ok: false, code: "AMOUNT_TOO_LARGE", message: FAILURE_MESSAGES.AMOUNT_TOO_LARGE, entry };
    }

    const newBalanceCents = kind === "withdraw" ? account.balanceCents - amountCents : account.balanceCents + amountCents;
    db.prepare("UPDATE account SET balance_cents = ?, updated_at_ms = ? WHERE id = 1").run(newBalanceCents, Date.now());
    const entry = recordEvent(db, { eventType: kind, userName, amountCents, balanceAfterCents: newBalanceCents });
    return { ok: true, account: getAccount(db), entry };
  })();

  return result;
}

export function withdraw(db: Database.Database, userName: string, amountCents: number): TxResult {
  return executeTransaction(db, "withdraw", userName, amountCents);
}

export function deposit(db: Database.Database, userName: string, amountCents: number): TxResult {
  return executeTransaction(db, "deposit", userName, amountCents);
}
