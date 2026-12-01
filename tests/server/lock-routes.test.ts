import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import request from "supertest";
import { createApp } from "../../src/server/app";
import { openDatabase } from "../../src/server/db";
import { clearSessions } from "../../src/server/sessions";
import { getLock, resetLock } from "../../src/server/lock";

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

async function login(name: string): Promise<string> {
  const res = await request(app).post("/api/session").send({ name });
  expect([200, 201]).toContain(res.status);
  return res.headers["set-cookie"][0].split(";")[0];
}

function nameFor(index: number): string {
  let suffix = "";
  let n = index;
  do {
    suffix = String.fromCharCode(65 + (n % 26)) + suffix;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `ATM${suffix}`;
}

function acquireLock(cookie: string) {
  return request(app).post("/api/lock").set("Cookie", cookie);
}
function renewLock(cookie: string) {
  return request(app).post("/api/lock/renew").set("Cookie", cookie);
}
function readLock(cookie: string) {
  return request(app).get("/api/lock").set("Cookie", cookie);
}
function releaseLock(cookie: string, query = "") {
  return request(app).delete(`/api/lock${query}`).set("Cookie", cookie);
}

it("A acquires 201; B is refused 423 with A's name", async () => {
  const a = await login("ALICE");
  const b = await login("BLAKE");

  const first = await acquireLock(a).expect(201);
  expect(first.body.lock).toMatchObject({ locked: true, ownerName: "ALICE", isMine: true });

  const refused = await acquireLock(b).expect(423);
  expect(refused.body.error.code).toBe("ACCOUNT_LOCKED");
  expect(refused.body.error.message).toContain("ALICE");
});

it("the same session acquiring again is 200 and extends the lease", async () => {
  const a = await login("ALICE");
  const first = await acquireLock(a).expect(201);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = await acquireLock(a).expect(200);
  expect(second.body.lock.expiresAtMs).toBeGreaterThan(first.body.lock.expiresAtMs);
});

it("renew three times returns 200 and an increasing expiry", async () => {
  const a = await login("ALICE");
  const acquired = await acquireLock(a).expect(201);
  let previous = acquired.body.lock.expiresAtMs;

  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const res = await renewLock(a).expect(200);
    expect(res.body.lock.expiresAtMs).toBeGreaterThan(previous);
    previous = res.body.lock.expiresAtMs;
  }
});

it("cancel writes one transaction_cancelled row and frees the lock", async () => {
  const a = await login("ALICE");
  const b = await login("BLAKE");
  await acquireLock(a).expect(201);

  await releaseLock(a, "?cancelled=withdraw").expect(204);
  const rows = db.prepare(
    "SELECT event_type, user_name, reason FROM activity_log WHERE event_type = 'transaction_cancelled'",
  ).all();
  expect(rows).toEqual([{ event_type: "transaction_cancelled", user_name: "ALICE", reason: "cancelled" }]);

  await acquireLock(b).expect(201);
});

it("a second DELETE is 204 and writes no second row", async () => {
  const a = await login("ALICE");
  await acquireLock(a).expect(201);
  await releaseLock(a, "?cancelled=withdraw").expect(204);
  await releaseLock(a, "?cancelled=withdraw").expect(204);

  const count = db.prepare(
    "SELECT COUNT(*) AS n FROM activity_log WHERE event_type = 'transaction_cancelled'",
  ).get() as { n: number };
  expect(count.n).toBe(1);
});

it("DELETE without a cancel mode frees the lock and writes no row", async () => {
  const a = await login("ALICE");
  await acquireLock(a).expect(201);

  await releaseLock(a).expect(204);

  expect(getLock()).toBeNull();
  const count = db.prepare(
    "SELECT COUNT(*) AS n FROM activity_log WHERE event_type = 'transaction_cancelled'",
  ).get() as { n: number };
  expect(count.n).toBe(0);
});

it("B reads A's lock as not mine", async () => {
  const a = await login("ALICE");
  const b = await login("BLAKE");
  await acquireLock(a).expect(201);

  const res = await readLock(b).expect(200);
  expect(res.body.lock).toMatchObject({ locked: true, ownerName: "ALICE", isMine: false });
  expect(typeof res.body.lock.expiresAtMs).toBe("number");
});

it("signing out while holding releases silently", async () => {
  const a = await login("ALICE");
  const b = await login("BLAKE");
  await acquireLock(a).expect(201);

  await request(app).delete("/api/session").set("Cookie", a).expect(204);

  expect(getLock()).toBeNull();
  const res = await readLock(b).expect(200);
  expect(res.body.lock.locked).toBe(false);
  const cancels = db.prepare(
    "SELECT COUNT(*) AS n FROM activity_log WHERE event_type = 'transaction_cancelled'",
  ).get() as { n: number };
  expect(cancels.n).toBe(0);
});

it("twenty simultaneous acquires produce one winner, five times", async () => {
  for (let round = 0; round < 5; round++) {
    resetLock();
    const names = Array.from({ length: 20 }, (_, i) => nameFor(round * 20 + i));
    const cookies = await Promise.all(names.map(login));
    const results = await Promise.all(cookies.map(acquireLock));

    const winners = results.filter((res) => res.status === 201);
    expect(winners).toHaveLength(1);
    expect(results.filter((res) => res.status === 423)).toHaveLength(19);

    const winnerIndex = results.indexOf(winners[0]);
    expect(getLock()?.ownerName).toBe(names[winnerIndex]);
  }
});
