import { afterEach, beforeEach, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type Database from "better-sqlite3";
import request from "supertest";
import { io as connectClient, type Socket as ClientSocket } from "socket.io-client";
import { createApp } from "../../src/server/app";
import { attachRealtime } from "../../src/server/realtime";
import { openDatabase } from "../../src/server/db";
import { clearSessions } from "../../src/server/sessions";
import { getLock, resetLock } from "../../src/server/lock";

let db: Database.Database;
let app: ReturnType<typeof createApp>;
let server: http.Server;
let io: ReturnType<typeof attachRealtime>;
let port: number;
const clients: ClientSocket[] = [];

beforeEach(async () => {
  clearSessions();
  resetLock();
  db = openDatabase(":memory:");
  app = createApp({ db });
  server = http.createServer(app);
  io = attachRealtime(server, { db });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  for (const client of clients) client.close();
  clients.length = 0;
  clearSessions();
  resetLock();
  await new Promise<void>((resolve) => io.close(() => resolve()));
  db.close();
});

async function login(name: string): Promise<string> {
  const res = await request(app).post("/api/session").send({ name });
  expect([200, 201]).toContain(res.status);
  return res.headers["set-cookie"][0].split(";")[0];
}

function acquire(cookie: string) {
  return request(app).post("/api/lock").set("Cookie", cookie);
}

function transaction(path: string, cookie: string, amountCents: number) {
  return request(app).post(path).set("Cookie", cookie).send({ amountCents });
}

function balance(): number {
  return (db.prepare("SELECT balance_cents AS b FROM account").get() as { b: number }).b;
}

function countRows(eventType: string): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE event_type = ?").get(eventType) as { n: number }).n;
}

function totalRows(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM activity_log").get() as { n: number }).n;
}

function connect(cookie: string): ClientSocket {
  const socket = connectClient(`http://127.0.0.1:${port}`, {
    transports: ["polling"],
    forceNew: true,
    reconnection: false,
    extraHeaders: { Cookie: cookie },
  });
  clients.push(socket);
  return socket;
}

function once<T>(socket: ClientSocket, event: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), 2000);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

it.each(["/api/transactions/withdraw", "/api/transactions/deposit"])(
  "%s without the lock is 409 LOCK_NOT_HELD and changes nothing",
  async (path) => {
    const cookie = await login("ALICE");
    const before = totalRows();

    const res = await transaction(path, cookie, 50000).expect(409);
    expect(res.body.error).toEqual({
      code: "LOCK_NOT_HELD",
      message: "Start the transaction again from the home screen.",
    });
    expect(balance()).toBe(100000);
    expect(totalRows()).toBe(before);
    expect(getLock()).toBeNull();
  },
);

it("a malformed amount without the lock is still LOCK_NOT_HELD", async () => {
  const cookie = await login("ALICE");

  const res = await request(app)
    .post("/api/transactions/deposit")
    .set("Cookie", cookie)
    .send({ amountCents: "50000" })
    .expect(409);

  expect(res.body.error.code).toBe("LOCK_NOT_HELD");
  expect(balance()).toBe(100000);
});

it("a held lock allows a withdrawal and is free afterwards", async () => {
  const cookie = await login("ALICE");
  await acquire(cookie).expect(201);

  await transaction("/api/transactions/withdraw", cookie, 50000).expect(200);
  expect(getLock()).toBeNull();
  expect(balance()).toBe(50000);
  expect(countRows("withdraw")).toBe(1);
});

it("a failed withdrawal still frees the lock", async () => {
  const cookie = await login("ALICE");
  await acquire(cookie).expect(201);

  const res = await transaction("/api/transactions/withdraw", cookie, 100001).expect(400);
  expect(res.body.error.code).toBe("INSUFFICIENT_FUNDS");
  expect(getLock()).toBeNull();
  expect(balance()).toBe(100000);
  expect(countRows("withdraw_failed")).toBe(1);
});

it("the owning socket disconnecting frees the lock", async () => {
  const cookie = await login("ALICE");
  const socket = connect(cookie);
  await once(socket, "connect");
  await acquire(cookie).expect(201);

  socket.close();
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  expect(getLock()).toBeNull();
});

it("five sessions acquiring together produce one owner and four refusals", async () => {
  const cookies = await Promise.all(
    ["ALICE", "BLAKE", "CAROL", "DAVE", "ERIN"].map(login),
  );

  const results = await Promise.all(cookies.map(acquire));
  expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  expect(results.filter((r) => r.status === 423)).toHaveLength(4);

  const winner = results.findIndex((r) => r.status === 201);
  await transaction("/api/transactions/deposit", cookies[winner], 10000).expect(200);

  expect(getLock()).toBeNull();
  expect(balance()).toBe(110000);
  expect(countRows("deposit")).toBe(1);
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

it("mutual exclusion: 20 sessions acquiring concurrently → exactly one 201, nineteen 423", async () => {
  const names = generateNames(20);
  const cookies = await Promise.all(names.map(login));

  const results = await Promise.all(cookies.map(acquire));
  expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  expect(results.filter((r) => r.status === 423)).toHaveLength(19);

  const winner = results.findIndex((r) => r.status === 201);
  await transaction("/api/transactions/deposit", cookies[winner], 10000).expect(200);

  expect(getLock()).toBeNull();
  expect(balance()).toBe(110000);
  expect(countRows("deposit")).toBe(1);
});

it("no lost updates: 5 sessions × 2 deposits concurrently → final balance initial + 100000, 10 deposit rows", async () => {
  const names = generateNames(5);
  const cookies = await Promise.all(names.map(login));

  // Each session does: acquire → deposit 10000 → release → acquire → deposit 10000 → release
  // Sessions run concurrently and serialize through the lock
  async function depositTwice(cookie: string) {
    for (let i = 0; i < 2; i++) {
      // Keep trying to acquire until we get the lock
      while (true) {
        const acq = await acquire(cookie);
        if (acq.status === 201 || acq.status === 200) break;
        // 423 - another session holds the lock, wait a bit and retry
        await new Promise((r) => setTimeout(r, 5));
      }
      await transaction("/api/transactions/deposit", cookie, 10000).expect(200);
      // Lock is released by the transaction handler
    }
  }

  await Promise.all(cookies.map(depositTwice));

  expect(balance()).toBe(200000); // 100000 initial + 10 * 10000
  expect(countRows("deposit")).toBe(10);
});
