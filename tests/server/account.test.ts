import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { openDatabase } from "../../src/server/db";
import { getAccount, withdraw, deposit } from "../../src/server/account";
import { ApiError } from "../../src/server/http/errors";

let db: Database.Database;

beforeEach(() => {
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
});

describe("getAccount", () => {
  it("returns the seeded balance formatted as AUD", () => {
    const account = getAccount(db);
    expect(account.balanceCents).toBe(100000);
    expect(account.balanceFormatted).toBe("$1,000.00");
    expect(typeof account.updatedAtMs).toBe("number");
  });

  it("reflects a stored balance change", () => {
    db.prepare("UPDATE account SET balance_cents = ?, updated_at_ms = ? WHERE id = 1").run(1, 42);
    expect(getAccount(db)).toEqual({
      balanceCents: 1,
      balanceFormatted: "$0.01",
      updatedAtMs: 42,
    });
  });

  it("throws INTERNAL when the account row is missing", () => {
    db.exec("DELETE FROM account");
    expect(() => getAccount(db)).toThrow(ApiError);
    try {
      getAccount(db);
    } catch (error) {
      const apiError = error as ApiError;
      expect(apiError.status).toBe(500);
      expect(apiError.code).toBe("INTERNAL");
      expect(apiError.message).toBe("Account is missing.");
    }
  });
});

function rowsOfType(eventType: string) {
  return db.prepare(
    `SELECT amount_cents, balance_after_cents, reason
     FROM activity_log WHERE event_type = ? ORDER BY id`,
  ).all(eventType) as Array<{
    amount_cents: number;
    balance_after_cents: number;
    reason: string | null;
  }>;
}

describe("withdraw and deposit", () => {
  it("withdraws and logs the new balance", () => {
    const result = withdraw(db, "SIMON", 50000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.account.balanceCents).toBe(50000);
    expect(result.account.balanceFormatted).toBe("$500.00");
    expect(result.entry.eventType).toBe("withdraw");
    expect(rowsOfType("withdraw")).toEqual([
      { amount_cents: 50000, balance_after_cents: 50000, reason: null },
    ]);
  });

  it("withdraws exactly the balance", () => {
    const result = withdraw(db, "SIMON", 100000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.account.balanceCents).toBe(0);
  });

  it("refuses an over-withdrawal and logs the unchanged balance", () => {
    const result = withdraw(db, "SIMON", 100001);
    expect(result).toMatchObject({
      ok: false,
      code: "INSUFFICIENT_FUNDS",
      message: "That is more than the balance.",
    });
    expect(getAccount(db).balanceCents).toBe(100000);
    expect(rowsOfType("withdraw")).toEqual([]);
    expect(rowsOfType("withdraw_failed")).toEqual([
      { amount_cents: 100001, balance_after_cents: 100000, reason: "insufficient_funds" },
    ]);
  });

  it.each([0, -1, 1.5, 999999901, null])("rejects invalid amount %s without logging", (amountCents) => {
    const result = withdraw(db, "SIMON", amountCents);
    expect(result).toMatchObject({ ok: false, code: "INVALID_AMOUNT", entry: null });
    expect(getAccount(db).balanceCents).toBe(100000);
    expect(rowsOfType("withdraw_failed")).toEqual([]);
    expect(rowsOfType("withdraw")).toEqual([]);
  });

  it("refuses a withdrawal from a zero balance", () => {
    db.prepare("UPDATE account SET balance_cents = 0 WHERE id = 1").run();
    const result = withdraw(db, "SIMON", 100);
    expect(result).toMatchObject({ ok: false, code: "INSUFFICIENT_FUNDS" });
    expect(rowsOfType("withdraw")).toEqual([]);
    expect(rowsOfType("withdraw_failed")).toHaveLength(1);
  });

  it("deposits and logs the new balance", () => {
    const result = deposit(db, "SIMON", 50000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.account.balanceCents).toBe(150000);
    expect(rowsOfType("deposit")).toEqual([
      { amount_cents: 50000, balance_after_cents: 150000, reason: null },
    ]);
  });

  it("accepts exactly $10,000.00 and refuses one cent more", () => {
    const allowed = deposit(db, "SIMON", 1000000);
    expect(allowed.ok).toBe(true);
    if (!allowed.ok) return;
    expect(allowed.account.balanceCents).toBe(1100000);

    const refused = deposit(db, "SIMON", 1000001);
    expect(refused).toMatchObject({
      ok: false,
      code: "AMOUNT_TOO_LARGE",
      message: "Deposits are limited to $10,000.00 per transaction.",
    });
    expect(getAccount(db).balanceCents).toBe(1100000);
    expect(rowsOfType("deposit_failed")).toEqual([
      { amount_cents: 1000001, balance_after_cents: 1100000, reason: "amount_too_large" },
    ]);
  });

  it("applies two withdrawals in sequence", () => {
    expect(withdraw(db, "SIMON", 60000).ok).toBe(true);
    const second = withdraw(db, "SIMON", 60000);
    expect(second).toMatchObject({ ok: false, code: "INSUFFICIENT_FUNDS" });
    expect(getAccount(db).balanceCents).toBe(40000);
    expect(rowsOfType("withdraw")).toHaveLength(1);
    expect(rowsOfType("withdraw_failed")).toHaveLength(1);
  });
});
