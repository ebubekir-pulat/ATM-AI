import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { retrieve } from "../../src/server/retrieval";
import { AI_CONTEXT_LIMIT } from "../../src/server/config";
import { recordEvent } from "../../src/server/activity";
import { localMidnight } from "../../src/server/time";
import { openDatabase } from "../../src/server/db";

let db: Database.Database;

beforeEach(() => {
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
});

function insertRaw(
  eventType: string,
  userName: string,
  timestampMs: number,
  localDate = "2026-11-15",
  localTime = "12:00:00",
): void {
  db.prepare(
    `INSERT INTO activity_log
       (event_type, user_name, amount_cents, balance_after_cents, reason, timestamp_ms, local_date, local_time)
     VALUES (?, ?, NULL, NULL, NULL, ?, ?, ?)`,
  ).run(eventType, userName, timestampMs, localDate, localTime);
}

function insertFillers(nowMs: number, count: number): void {
  for (let i = 1; i <= count; i++) {
    insertRaw("login", "FILLER", nowMs - (count - i) * 1000);
  }
}

// Seeds today's activity for CHLOE/SIMON plus two failed rows, then one old
// entry far in the past. Returns the captured "now" for deterministic windows.
function seed(): number {
  recordEvent(db, { eventType: "login", userName: "CHLOE" });
  recordEvent(db, { eventType: "deposit", userName: "SIMON", amountCents: 20000, balanceAfterCents: 120000 });
  recordEvent(db, { eventType: "deposit", userName: "SIMON", amountCents: 30000, balanceAfterCents: 150000 });
  recordEvent(db, { eventType: "withdraw_failed", userName: "CHLOE", amountCents: 300000, balanceAfterCents: 150000, reason: "insufficient_funds" });
  recordEvent(db, { eventType: "deposit_failed", userName: "SIMON", amountCents: 1200000, balanceAfterCents: 150000, reason: "amount_too_large" });
  recordEvent(db, { eventType: "withdraw", userName: "CHLOE", amountCents: 50000, balanceAfterCents: 100000 });
  insertRaw("login", "OLD", Date.now() - 10 * 86_400_000, "2020-01-01");
  return Date.now();
}

describe("retrieve", () => {
  it("window today excludes the old entry and keeps only today's rows", () => {
    const nowMs = seed();
    const { entries } = retrieve(db, "What happened today?", { window: "today" }, nowMs);

    expect(entries.map((entry) => entry.userName)).not.toContain("OLD");
    expect(entries.every((entry) => entry.timestampMs >= localMidnight(nowMs))).toBe(true);
  });

  it("limit 5 keeps the newest 5 entries, oldest first", () => {
    const nowMs = seed();
    const { entries } = retrieve(db, "What happened?", { window: "today", limit: 5 }, nowMs);

    expect(entries.map((entry) => `${entry.eventType}:${entry.userName}`)).toEqual([
      "deposit:SIMON",
      "deposit:SIMON",
      "withdraw_failed:CHLOE",
      "deposit_failed:SIMON",
      "withdraw:CHLOE",
    ]);
  });

  it("kind withdraw with amountCents keeps only the matching rows", () => {
    const nowMs = seed();
    const { entries, summary } = retrieve(db, "Who withdrew?", { window: "today", kind: "withdraw", amountCents: 50000 }, nowMs);

    expect(entries.map((entry) => entry.eventType)).toEqual(["withdraw"]);
    expect(entries[0].userName).toBe("CHLOE");
    expect(summary.withdrawalCount).toBe(1);
    expect(summary.withdrawalsCents).toBe(50000);
  });

  it("userName CHLOE within the today window filters by user", () => {
    const nowMs = seed();
    const { entries } = retrieve(db, "Did CHLOE do anything?", { window: "today", userName: "CHLOE" }, nowMs);

    expect(entries.map((entry) => entry.eventType)).toEqual(["login", "withdraw_failed", "withdraw"]);
    expect(entries.every((entry) => entry.userName === "CHLOE")).toBe(true);
  });

  it("kind deposit within today keeps both deposits and sums them", () => {
    const nowMs = seed();
    const { entries, summary } = retrieve(db, "How much did SIMON deposit?", { kind: "deposit", window: "today" }, nowMs);

    expect(entries.map((entry) => entry.eventType)).toEqual(["deposit", "deposit", "deposit_failed"]);
    expect(summary.depositCount).toBe(2);
    expect(summary.depositsCents).toBe(50_000);
  });

  it("kind withdraw within today keeps the withdrawal and shows the failed withdrawal", () => {
    const nowMs = seed();
    const { entries } = retrieve(db, "What did CHLOE do?", { kind: "withdraw", window: "today" }, nowMs);

    expect(entries.map((entry) => entry.eventType)).toEqual(["withdraw_failed", "withdraw"]);
  });

  it("no kind keeps deposits, failed deposits, withdrawals and failed withdrawals together", () => {
    const nowMs = seed();
    const { entries } = retrieve(db, "What happened?", { window: "today" }, nowMs);

    expect(entries.map((entry) => entry.eventType)).toEqual([
      "login",
      "deposit",
      "deposit",
      "withdraw_failed",
      "deposit_failed",
      "withdraw",
    ]);
  });

  it("falls back to the last 10 entries of the window and keeps the summary zero for narrow filters", () => {
    const nowMs = seed();
    const { entries, summary } = retrieve(db, "Anything?", { window: "today", kind: "withdraw", amountCents: 12345 }, nowMs);

    expect(entries.map((entry) => entry.eventType)).toEqual([
      "login",
      "deposit",
      "deposit",
      "withdraw_failed",
      "deposit_failed",
      "withdraw",
    ]);
    expect(entries.every((entry) => entry.amountCents !== 12345)).toBe(true);
    expect(summary.depositCount).toBe(0);
    expect(summary.depositsCents).toBe(0);
    expect(summary.withdrawalCount).toBe(0);
    expect(summary.withdrawalsCents).toBe(0);
  });

  it("does not count a failed withdrawal as a successful one when its amount matches the filter", () => {
    const failed = recordEvent(db, { eventType: "withdraw_failed", userName: "CHLOE", amountCents: 300000, balanceAfterCents: 100000, reason: "insufficient_funds" });
    const nowMs = Date.now();

    const { entries, summary } = retrieve(db, "q", { window: "24h", kind: "withdraw", amountCents: 300000 }, nowMs);

    expect(entries).toEqual([failed]);
    expect(summary.withdrawalCount).toBe(0);
    expect(summary.withdrawalsCents).toBe(0);
  });

  it("caps entries at the AI_CONTEXT_LIMIT ceiling", () => {
    const nowMs = localMidnight(Date.now()) + 12 * 3_600_000;
    insertFillers(nowMs, AI_CONTEXT_LIMIT + 5);

    const { entries } = retrieve(db, "What happened?", { window: "today", limit: 500 }, nowMs);

    expect(entries).toHaveLength(AI_CONTEXT_LIMIT);
    expect(entries.at(-1)?.timestampMs).toBe(nowMs);
  });

  it("clamps non-positive limits to one and non-finite limits to the default", () => {
    const nowMs = localMidnight(Date.now()) + 12 * 3_600_000;
    insertFillers(nowMs, AI_CONTEXT_LIMIT + 5);

    for (const limit of [0, -1]) {
      const { entries } = retrieve(db, "What happened?", { window: "today", limit }, nowMs);
      expect(entries).toHaveLength(1);
    }

    const { entries } = retrieve(db, "What happened?", { window: "today", limit: Number.NaN }, nowMs);
    expect(entries).toHaveLength(AI_CONTEXT_LIMIT);
  });

  it("derives currentBalanceCents from the latest scoped entry, not the live account", () => {
    const nowMs = seed();
    db.exec("DELETE FROM account");

    const { summary } = retrieve(db, "What happened?", { window: "today" }, nowMs);

    expect(summary.currentBalanceCents).toBe(100_000);
  });

  it("returns an empty retrieval with a null balance and zero totals for an empty log", () => {
    const nowMs = Date.now();
    const { entries, summary } = retrieve(db, "Anything?", { window: "today" }, nowMs);

    expect(entries).toEqual([]);
    expect(summary).toEqual({
      currentBalanceCents: null,
      periodFromMs: localMidnight(nowMs),
      periodToMs: nowMs,
      depositCount: 0,
      depositsCents: 0,
      withdrawalCount: 0,
      withdrawalsCents: 0,
    });
  });
});
