import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import request from "supertest";
import { createApp } from "../../src/server/app";
import { openDatabase } from "../../src/server/db";
import { clearSessions } from "../../src/server/sessions";
import { resetLock } from "../../src/server/lock";
import { broadcastAccount, broadcastActivity, broadcastLockState } from "../../src/server/realtime";

vi.mock("../../src/server/realtime", () => ({
  broadcastAccount: vi.fn(),
  broadcastActivity: vi.fn(),
  broadcastLockState: vi.fn(),
}));

let db: Database.Database;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  clearSessions();
  resetLock();
  db = openDatabase(":memory:");
  app = createApp({ db });
});

afterEach(() => {
  clearSessions();
  resetLock();
  db.close();
});

async function loginCookie(name = "SIMON"): Promise<string> {
  const res = await request(app).post("/api/session").send({ name }).expect(201);
  return res.headers["set-cookie"][0].split(";")[0];
}

async function acquireLock(cookie: string): Promise<void> {
  await request(app).post("/api/lock").set("Cookie", cookie).expect(201);
}

async function postTransaction(path: string, cookie: string, body: unknown) {
  await acquireLock(cookie);
  return request(app).post(path).set("Cookie", cookie).send(body);
}

function balance(): number {
  return (db.prepare("SELECT balance_cents AS b FROM account").get() as { b: number }).b;
}

function countRows(eventType: string): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE event_type = ?").get(eventType) as { n: number }).n;
}

describe("POST /api/transactions/withdraw", () => {
  it("401 NOT_AUTHENTICATED without a session", async () => {
    const res = await request(app).post("/api/transactions/withdraw").send({ amountCents: 50000 });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("NOT_AUTHENTICATED");
    expect(res.headers["content-type"]).toContain("application/json");
  });

  it.each([
    { amount: 500 },
    { amountCents: "50000" },
    { amountCents: 1.5 },
    { amountCents: 0 },
    { amountCents: -1 },
    { amountCents: 999999901 },
    { amountCents: null },
  ])("rejects malformed amount with 400 INVALID_AMOUNT and writes nothing", async (body) => {
    const cookie = await loginCookie();
    const res = await postTransaction("/api/transactions/withdraw", cookie, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_AMOUNT");
    expect(res.body.error.message).toBe("Enter a whole dollar amount.");
    expect(res.headers["content-type"]).toContain("application/json");

    expect(countRows("withdraw")).toBe(0);
    expect(countRows("withdraw_failed")).toBe(0);
    expect(balance()).toBe(100000);
  });

  it("withdraws 50000 → 200 with the new account, and GET /api/account agrees", async () => {
    const cookie = await loginCookie();
    const res = await postTransaction("/api/transactions/withdraw", cookie, { amountCents: 50000 });
    expect(res.status).toBe(200);
    expect(res.body.account.balanceCents).toBe(50000);
    expect(res.body.account.balanceFormatted).toBe("$500.00");

    const viaGet = await request(app).get("/api/account").set("Cookie", cookie).expect(200);
    expect(viaGet.body.account.balanceCents).toBe(50000);
  });

  it("withdraw 100001 → 400 INSUFFICIENT_FUNDS, one withdraw_failed row, balance unchanged", async () => {
    const cookie = await loginCookie();
    const res = await postTransaction("/api/transactions/withdraw", cookie, { amountCents: 100001 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INSUFFICIENT_FUNDS");
    expect(res.body.error.message).toBe("That is more than the balance.");
    expect(balance()).toBe(100000);

    const failed = db
      .prepare("SELECT amount_cents, balance_after_cents, reason FROM activity_log WHERE event_type = 'withdraw_failed'")
      .all() as Array<{ amount_cents: number; balance_after_cents: number; reason: string }>;
    expect(failed).toHaveLength(1);
    expect(failed[0]).toEqual({ amount_cents: 100001, balance_after_cents: 100000, reason: "insufficient_funds" });
  });

  it("still returns 200 when the post-commit broadcast fails", async () => {
    vi.mocked(broadcastAccount).mockImplementationOnce(() => {
      throw new Error("broadcast unavailable");
    });

    const cookie = await loginCookie();
    const res = await postTransaction("/api/transactions/withdraw", cookie, { amountCents: 50000 });

    expect(res.status).toBe(200);
    expect(res.body.account.balanceCents).toBe(50000);
  });

  it("still returns 200 when the post-response lock-state broadcast fails", async () => {
    const cookie = await loginCookie();
    await acquireLock(cookie);
    vi.mocked(broadcastLockState).mockImplementationOnce(() => {
      throw new Error("broadcast unavailable");
    });
    const res = await request(app).post("/api/transactions/withdraw").set("Cookie", cookie).send({ amountCents: 50000 });

    expect(res.status).toBe(200);
    expect(res.body.account.balanceCents).toBe(50000);
  });

  it("still returns the handled 400 when the failure-path broadcast throws", async () => {
    const cookie = await loginCookie();
    vi.mocked(broadcastActivity).mockImplementationOnce(() => {
      throw new Error("broadcast unavailable");
    });
    const res = await postTransaction("/api/transactions/withdraw", cookie, { amountCents: 100001 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INSUFFICIENT_FUNDS");
    expect(balance()).toBe(100000);
  });

function generateNames(count: number): string[] {
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    let name = "";
    let n = i;
    for (let j = 0; j < 3; j++) {
      name = String.fromCharCode(65 + (n % 26)) + name;
      n = Math.floor(n / 26);
    }
    names.push(name);
  }
  return names;
}

  it("twenty concurrent 30000 withdrawals from 20 sessions → three 200s, seventeen 400s, final balance 10000", async () => {
    // Create 20 sessions
    const names = generateNames(20);
    const cookies = await Promise.all(names.map(loginCookie));

    // Each session tries to acquire lock and do one $300 withdrawal
    // They run concurrently and serialize through the mutual exclusion lock
    async function attemptWithdrawal(cookie: string) {
      // Keep trying to acquire until we get the lock
      while (true) {
        const res = await request(app).post("/api/lock").set("Cookie", cookie);
        if (res.status === 201 || res.status === 200) break;
        // 423 - another session holds the lock, wait a bit and retry
        await new Promise((r) => setTimeout(r, 5));
      }
      // Got the lock, now do the withdrawal (lock will be released in finally block)
      return request(app).post("/api/transactions/withdraw").set("Cookie", cookie).send({ amountCents: 30000 });
    }

    const results = await Promise.all(cookies.map(attemptWithdrawal));

    const okCount = results.filter((r) => r.status === 200).length;
    expect(okCount).toBe(3);
    expect(results.filter((r) => r.status === 400)).toHaveLength(17);
    expect(results.filter((r) => r.status === 409)).toHaveLength(0); // no LOCK_NOT_HELD since each has its own lock

    const account = await request(app).get("/api/account").set("Cookie", cookies[0]).expect(200);
    expect(account.body.account.balanceCents).toBe(10000);

    expect(countRows("withdraw")).toBe(3);
    expect(countRows("withdraw_failed")).toBe(17);
  });

  it("twenty simultaneous withdrawals with one lock → one 200, nineteen 409", async () => {
    const cookie = await loginCookie();
    await acquireLock(cookie);
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(app).post("/api/transactions/withdraw").set("Cookie", cookie).send({ amountCents: 30000 }),
      ),
    );

    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(19);
    expect(balance()).toBe(70000);
    expect(countRows("withdraw")).toBe(1);
  });
});

describe("POST /api/transactions/deposit", () => {
  it("deposit 10000 → 200, balance 110000", async () => {
    const cookie = await loginCookie();
    const res = await postTransaction("/api/transactions/deposit", cookie, { amountCents: 10000 });
    expect(res.status).toBe(200);
    expect(res.body.account.balanceCents).toBe(110000);
  });

  it("deposit 1000001 → 400 AMOUNT_TOO_LARGE, one deposit_failed row, balance unchanged", async () => {
    const cookie = await loginCookie();
    const res = await postTransaction("/api/transactions/deposit", cookie, { amountCents: 1000001 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("AMOUNT_TOO_LARGE");
    expect(res.body.error.message).toBe("Deposits are limited to $10,000.00 per transaction.");
    expect(balance()).toBe(100000);

    const failed = db
      .prepare("SELECT amount_cents, balance_after_cents, reason FROM activity_log WHERE event_type = 'deposit_failed'")
      .all() as Array<{ amount_cents: number; balance_after_cents: number; reason: string }>;
    expect(failed).toHaveLength(1);
    expect(failed[0]).toEqual({ amount_cents: 1000001, balance_after_cents: 100000, reason: "amount_too_large" });
  });
});
