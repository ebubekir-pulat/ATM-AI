# Transaction Locking — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One in-memory lock, held by at most one session, enforced by the server on deposit and withdraw, released on success, failure, cancel, sign-out, last-socket disconnect and lease expiry, with the owner's name shown to everyone else.

**Architecture:** `lock.ts` holds a single synchronous in-memory record; because JavaScript runs one function at a time, its check-and-set has no `await` and is therefore the mutual-exclusion mechanism. Routes wrap the lock functions and emit `lock:updated`; `transactions.ts` refuses any request from a non-owner and releases in `finally`. The client acquires before opening the amount screen, renews while there, and clears its timer before submitting or leaving.

**Tech Stack:** Node.js 20, Express 4, TypeScript (`strict`), Socket.IO 4, better-sqlite3, Vitest + Supertest + socket.io-client, vanilla TypeScript client.

**Spec:** `specs/07-transaction-locking.md` (contracts: `specs/01-contracts.md` §3, §6, §7, §9)

## Global Constraints

- The lock is **in memory only**: `{ ownerSessionId, ownerName, acquiredAtMs, expiresAtMs } | null`. Never store it in SQLite.
- `acquire` is **synchronous**: no `async`, no `await`, not even for logging. The check and the set must be one uninterrupted synchronous stretch.
- `LOCK_LEASE_MS = 30000` (env `LOCK_LEASE_MS`), `LOCK_RENEW_MS = 10000`.
- Exact errors:
  - `423 ACCOUNT_LOCKED` — `Another transaction is in progress (NAME). Try again in a moment.`
  - `409 LOCK_LOST` — `Your transaction session expired. Please try again.`
  - `409 LOCK_NOT_HELD` — `Start the transaction again from the home screen.`
- Routes are `POST /api/lock` (`201`, or `200` when already mine), `POST /api/lock/renew` (`200`), `DELETE /api/lock` (`204`, idempotent), `GET /api/lock` (`200`). All require a session.
- `DELETE /api/lock?cancelled=withdraw|deposit` while holding writes **one** `transaction_cancelled` row with `reason = "cancelled"`. A `DELETE` without the query writes no row (sign-out, or any explicit teardown); closing a tab is handled by the last-socket disconnect, not a client `DELETE`.
- Deposit/withdraw check ownership **before** parsing the amount. Any transaction call releases the lock in `finally`, including validation failures and unexpected throws.
- Expiry is enforced on every `getLock()` read, not only by the sweeper. Expiry, disconnect, sign-out and session sweep write no extra activity row.
- Broadcasts happen after the state change has happened. `lock:updated` is computed per socket because `isMine` depends on the receiving session.
- Client copy: `Checking the account…`, `BLAKE is transacting…`, `You have the account for this transaction.`, `Your transaction session expired. Nothing was changed.`
- Client timing: stop the renewal timer in the same tick that ENTER sends a transaction and whenever the screen is no longer `amount`. A `409 LOCK_LOST` stops the timer and discards the typed amount; a `NETWORK` error leaves the timer running for the next tick.
- Buttons stay **enabled** while someone else holds the lock, so the user gets the explanation.
- No `any`, no `@ts-ignore` in `src/`. Client imports use explicit `.js` extensions. Shared types use `import type`.
- Express 4: route handlers stay synchronous; a thrown `ApiError` must be a synchronous throw.
- Tests use a fresh `:memory:` database, `clearSessions()` and `resetLock()` per test. The lock manager is module-global, so tests that do not reset it will leak a held lock.

## Review Focus

1. **Renewal racing ENTER** — the client must stop the renewal timer before the transaction request leaves the browser, and a renewal already in flight must not act once the screen is submitting or has left `amount`; otherwise it can return `409 LOCK_LOST` after a successful transaction and show a false "session expired". Pinned in Task 7 (guard and code-order steps) and the Task 8 manual check.
2. **Double tap / idempotent acquire** — the same session acquiring twice must get `200`, the same `acquiredAtMs`, and a later `expiresAtMs`, not `423`. Pinned in Tasks 1 and 2.
3. **Two tabs, one session** — closing one tab keeps the lock; closing the last tab frees it. Pinned in Task 3, with the single-socket case repeated at transaction level in Task 4. (Tabs opened before login are not counted until their socket rebinds; filed in `beads.md` as "Pre-login tabs are invisible to socket presence".)
4. **Silent versus logged release** — sign-out releases with no `transaction_cancelled` row, and closing a tab writes no row because teardown is the last-socket disconnect (no client `DELETE`); BACK on the amount screen writes exactly one. Pinned in Tasks 2 and 3.
5. **Direct API call with no lock** — a valid cookie posting straight to deposit/withdraw is refused with `409 LOCK_NOT_HELD` before the amount is parsed, and a failed transaction still frees the lock. Pinned in Task 4.

---

## File Structure

| File | Responsibility |
|------|----------------|
| `src/server/lock.ts` | The one lock record and every lock operation; synchronous, in memory |
| `src/server/http/routes/lock.ts` | HTTP surface for acquire/renew/release/read; cancel log row |
| `src/server/http/routes/transactions.ts` | Ownership gate and release in `finally` |
| `src/server/realtime.ts` | Real lock reader by default; release on last-socket disconnect |
| `src/server/http/routes/session.ts` | Silent release on sign-out |
| `src/server/index.ts` | Lock-expiry sweeper (1 s) and release for swept sessions |
| `src/server/app.ts` | Mount the lock router |
| `src/shared/constants.ts` | `LOCK_RENEW_MS` so the client and server share one value |
| `src/server/config.ts` | Re-export `LOCK_RENEW_MS` from shared |
| `src/client/api.ts` | `getLock`, `acquireLock`, `renewLock`, `releaseLock` |
| `src/client/realtime.ts` | Re-fetch the lock on connect/reconnect |
| `src/client/state.ts` | Clear a stale lock on login/logout |
| `src/client/screens/home.ts` | Lock banner above the action buttons |
| `src/client/main.ts` | Acquire, renewal timer, submit ordering, cancel and message release |
| `src/client/messages.ts` | `MSG_CHECKING_ACCOUNT` |
| `public/css/atm.css` | Long banner text wraps on a 375 px screen |
| `tests/server/lock.test.ts` | Pure lock-manager tests |
| `tests/server/lock-routes.test.ts` | HTTP lock tests, including the 20-way race |
| `tests/server/transactions-lock.test.ts` | Server-side enforcement, failure release, disconnect, single-owner race |
| `tests/server/transactions.test.ts` | Migrate existing transaction tests to acquire a lock |
| `tests/server/realtime.test.ts` | Use the real lock manager; disconnect frees it |
| `tests/client/api.test.ts` | Lock wrapper tests |
| `tests/client/state.test.ts` | Stale-lock clearing |
| `tests/client/screens.test.ts` | Home lock banner |
| `README.md` | Mark slice 07 done |

No new database schema. `activity.ts` already understands `transaction_cancelled`; do not change it.

---

## Task 1: Server — the lock manager

**Files:**
- Create: `src/server/lock.ts`
- Create: `tests/server/lock.test.ts`
- Test: `tests/server/lock.test.ts`, `tests/server/config.test.ts` (extend for the `LOCK_LEASE_MS` env override)

**Interfaces:**
- Consumes: `LOCK_LEASE_MS` from `./config`; `ApiError` from `./http/errors`; `LockState` from `../shared/types`.
- Produces:
  ```ts
  export interface LockInfo {
    ownerSessionId: string;
    ownerName: string;
    acquiredAtMs: number;
    expiresAtMs: number;
  }
  export function acquire(sessionId: string, userName: string, nowMs?: number): LockInfo;
  export function renew(sessionId: string, nowMs?: number): LockInfo;
  export function release(sessionId: string): boolean;
  export function releaseAllForSession(sessionId: string): boolean;
  export function isLockOwner(sessionId: string | null): boolean;
  export function getLock(): LockInfo | null;
  export function getLockState(sessionId: string | null): LockState;
  export function sweepExpired(nowMs?: number): boolean;
  export function resetLock(): void; // tests only
  ```

- [ ] **Step 1: Write the failing tests**

Create `tests/server/lock.test.ts`. Use fake timers so every expiry assertion is deterministic and uses the real configured lease. (Fake time exercises the same expiry path without mutating a module constant; the env override itself is covered in `config.test.ts` and in the Task 8 manual run.)

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCK_LEASE_MS } from "../../src/server/config";
import {
  acquire, getLock, getLockState, isLockOwner, release, releaseAllForSession,
  renew, resetLock, sweepExpired,
} from "../../src/server/lock";
import { ApiError } from "../../src/server/http/errors";

const A = "session-a";
const B = "session-b";
const T0 = 1_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  resetLock();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("lock manager", () => {
  it("acquire marks the lock as mine only for the owner", () => {
    acquire(A, "ALICE");
    expect(getLockState(A)).toEqual({
      locked: true,
      ownerName: "ALICE",
      isMine: true,
      expiresAtMs: T0 + LOCK_LEASE_MS,
    });
    expect(getLockState(B)).toMatchObject({ locked: true, ownerName: "ALICE", isMine: false });
    expect(getLockState(null).isMine).toBe(false);
  });

  it("refuses a second session with 423 naming the owner", () => {
    acquire(A, "ALICE");
    let error: unknown;
    try {
      acquire(B, "BLAKE");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 423, code: "ACCOUNT_LOCKED" });
    expect((error as Error).message).toContain("ALICE");
  });

  it("re-acquiring by the owner extends the same lock", () => {
    const first = { ...acquire(A, "ALICE") };
    vi.advanceTimersByTime(1_000);
    const second = { ...acquire(A, "ALICE") };
    expect(second.acquiredAtMs).toBe(first.acquiredAtMs);
    expect(second.expiresAtMs).toBe(first.expiresAtMs + 1_000);
  });

  it("renew by a non-owner is LOCK_LOST", () => {
    acquire(A, "ALICE");
    let error: unknown;
    try {
      renew(B);
    } catch (e) {
      error = e;
    }
    expect(error).toMatchObject({
      status: 409,
      code: "LOCK_LOST",
      message: "Your transaction session expired. Please try again.",
    });
  });

  it("renew by the owner extends the lease", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(5_000);
    expect(renew(A).expiresAtMs).toBe(T0 + 5_000 + LOCK_LEASE_MS);
  });

  it("renew after expiry is LOCK_LOST", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(LOCK_LEASE_MS);
    expect(() => renew(A)).toThrowError(/expired/);
  });

  it("release by a non-owner is a no-op", () => {
    acquire(A, "ALICE");
    expect(release(B)).toBe(false);
    expect(getLock()?.ownerSessionId).toBe(A);
  });

  it("release by the owner frees the lock", () => {
    acquire(A, "ALICE");
    expect(release(A)).toBe(true);
    expect(getLock()).toBeNull();
  });

  it("releaseAllForSession frees only the owning session", () => {
    acquire(A, "ALICE");
    expect(releaseAllForSession(B)).toBe(false);
    expect(releaseAllForSession(A)).toBe(true);
    expect(getLock()).toBeNull();
  });

  it("lets another session acquire once the lease has expired", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(LOCK_LEASE_MS);
    expect(() => acquire(B, "BLAKE")).not.toThrow();
    expect(getLock()?.ownerName).toBe("BLAKE");
  });

  it("getLock drops an expired lock even when the sweeper never ran", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(LOCK_LEASE_MS);
    expect(getLock()).toBeNull();
    expect(isLockOwner(A)).toBe(false);
  });

  it("sweepExpired reports the expiry exactly once", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(LOCK_LEASE_MS);
    expect(sweepExpired()).toBe(true);
    expect(sweepExpired()).toBe(false);
  });

  it("sweepExpired still reports an expiry a read already dropped", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(LOCK_LEASE_MS);
    expect(isLockOwner(A)).toBe(false); // a read drops the lock without broadcasting
    expect(sweepExpired()).toBe(true);  // the sweeper must still broadcast once
    expect(sweepExpired()).toBe(false);
  });
});
```

Also extend the existing config override test in `tests/server/config.test.ts`:

```ts
process.env.LOCK_LEASE_MS = "2000";
// ...
expect(config.LOCK_LEASE_MS).toBe(2000);
```

and add `delete process.env.LOCK_LEASE_MS;` to that file's `afterEach`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/server/lock.test.ts`
Expected: FAIL — `Cannot find module '../../src/server/lock'`.

- [ ] **Step 3: Implement `src/server/lock.ts`**

Use one module-level `let lock: LockInfo | null = null` and one `let expiredOnRead = false` flag. Implement one private helper that reads with expiry and records that it dropped the lock:

```ts
function read(now: number): LockInfo | null {
  if (lock !== null && lock.expiresAtMs <= now) {
    lock = null;
    expiredOnRead = true;
  }
  return lock;
}
```

The flag matters: a transaction check or `GET /api/lock` can drop the expired lock before the 1 s sweeper runs. Without the flag the sweeper would see `null`, report `false`, and never broadcast, leaving "NAME is transacting…" on every other screen.

Then:
- `getLock()` → `read(Date.now())`.
- `acquire(sessionId, userName, nowMs = Date.now())` → read; if `null`, create with `expiresAtMs = nowMs + LOCK_LEASE_MS` and return it; if the owner matches, **reset the lease to `nowMs + LOCK_LEASE_MS`** (same `acquiredAtMs`, new `expiresAtMs`), return the updated object; otherwise throw the exact `423 ACCOUNT_LOCKED` error with the current owner's name. Idempotent re-acquire extends the lease from **now**, not from the previous expiry.
- `renew(sessionId, nowMs = Date.now())` → read first (so an expired lock is gone); throw the exact `409 LOCK_LOST` when `null` or not the owner; otherwise extend and return.
- `release(sessionId)` → return `false` unless the owner matches; clear and return `true`. It writes nothing.
- `releaseAllForSession(sessionId)` → `release(sessionId)`.
- `isLockOwner(sessionId)` → `sessionId !== null && read(Date.now())?.ownerSessionId === sessionId`.
- `getLockState(sessionId)` → unlocked state with `null` owner/expiry when `read` is `null`; otherwise `{ locked: true, ownerName, isMine: ownerSessionId === sessionId, expiresAtMs }`.
- `sweepExpired(nowMs = Date.now())` → `true` when it removed an expired lock **or when a previous read already dropped one**, otherwise `false`. It consumes `expiredOnRead`, so the 1 s sweeper still broadcasts when a read expired the lock first.
- `resetLock()` → `lock = null; expiredOnRead = false;`.

Clear `expiredOnRead` in `acquire`, `renew` and `release` whenever they change the lock, so the notice never leaks into the next lock.

Do not make any of these `async`. Do not `await` anything.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/server/lock.test.ts tests/server/config.test.ts`
Expected: PASS, 13 lock tests plus the existing config tests.

- [ ] **Step 5: Commit**

```bash
git add src/server/lock.ts tests/server/lock.test.ts tests/server/config.test.ts
git commit -m "feat: add in-memory transaction lock manager"
```

---

## Task 2: Server — lock routes, sign-out release and app wiring

**Files:**
- Create: `src/server/http/routes/lock.ts`
- Modify: `src/server/app.ts`
- Modify: `src/server/http/routes/session.ts`
- Test: `tests/server/lock-routes.test.ts`

**Interfaces:**
- Consumes: `acquire`, `renew`, `release`, `getLockState`, `isLockOwner`, `getLock`, `resetLock` from `../../lock`; `requireSession`; `recordEvent`; `broadcastActivity`, `broadcastLockState`.
- Produces: `createLockRouter(db: Database.Database): Router`, mounted under `/api`. It answers the four lock endpoints in Global Constraints.

- [ ] **Step 1: Write the failing tests**

Create `tests/server/lock-routes.test.ts`. Setup mirrors `tests/server/transactions.test.ts`, with `resetLock()` in both `beforeEach` and `afterEach`.

```ts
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
```

Tests:

```ts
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/server/lock-routes.test.ts`
Expected: FAIL — `404` for every lock route because the router is not mounted.

- [ ] **Step 3: Implement the router and mount it**

Create `src/server/http/routes/lock.ts`:

- `POST /lock`: `const alreadyMine = isLockOwner(session.id); acquire(session.id, session.userName); broadcastLockState(); res.status(alreadyMine ? 200 : 201).json({ lock: getLockState(session.id) });`
- `POST /lock/renew`: `renew(session.id); broadcastLockState(); res.json({ lock: getLockState(session.id) });`
- `GET /lock`: `res.json({ lock: getLockState(session.id) });`
- `DELETE /lock`: capture `req.query.cancelled`; `const released = release(session.id);`. When `released` and the query is exactly `"withdraw"` or `"deposit"`, write one `transaction_cancelled` row inside `db.transaction(...)()` with `reason: "cancelled"` and `broadcastActivity(entry)`. When `released`, call `broadcastLockState()`. Always answer `204`. Any other query value is treated as absent. The `release` function takes no options; the route handler decides whether to log based on the query parameter.

Every route uses `requireSession` and every handler is synchronous. In `app.ts`, add `app.use("/api", createLockRouter(deps.db));`.

In `session.ts`'s `DELETE /session`, after the logout transaction and `broadcastActivity(entry)`, call `release(sessionId)` and `broadcastLockState()` when it returned `true`. The release is silent — the logout row is the only entry.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/server/lock-routes.test.ts`
Expected: PASS, including the 5×20 acquire race.

- [ ] **Step 5: Commit**

```bash
git add src/server/http/routes/lock.ts src/server/app.ts src/server/http/routes/session.ts tests/server/lock-routes.test.ts
git commit -m "feat: expose lock routes and release on sign-out"
```

---

## Task 3: Server — realtime lock reader, disconnect release and sweepers

**Files:**
- Modify: `src/server/realtime.ts`
- Modify: `src/server/index.ts`
- Modify: `tests/server/realtime.test.ts`

**Interfaces:**
- Consumes: `getLockState`, `release`, `releaseAllForSession`, `sweepExpired` from `./lock`; `broadcastLockState` already exists.
- Produces: `attachRealtime(server, { db })` uses the real lock reader by default; closing a session's last socket releases its lock; `index.ts` sweeps expired locks every second and releases locks of swept sessions.

- [ ] **Step 1: Write the failing tests**

Update `tests/server/realtime.test.ts`:

- Import `acquire, getLock, resetLock` from `../../src/server/lock`.
- Delete the `heldLock` variable and the local `lockStateFor` stub.
- In `beforeEach`, call `resetLock()` and attach with `attachRealtime(server, { db })`.
- In `afterEach`, call `resetLock()`.

Replace the "marks the lock as mine" test body with a real lock:

```ts
const { cookie, sessionId } = await login("SIMON");
const anonymous = connect();
const loggedIn = connect(cookie);
await Promise.all([once(anonymous, "connect"), once(loggedIn, "connect")]);

acquire(sessionId, "SIMON");
const anonymousLock = once<{ lock: LockState }>(anonymous, "lock:updated");
const loggedInLock = once<{ lock: LockState }>(loggedIn, "lock:updated");
const { broadcastLockState } = await import("../../src/server/realtime");
broadcastLockState();

const mine = (await loggedInLock).lock;
const theirs = (await anonymousLock).lock;
expect(mine.isMine).toBe(true);
expect(theirs.isMine).toBe(false);
expect(theirs.ownerName).toBe("SIMON");
```

Add two tests:

```ts
it("frees the lock when the owning session's last socket disconnects", async () => {
  const { cookie, sessionId } = await login("SIMON");
  const socket = connect(cookie);
  await once(socket, "connect");

  acquire(sessionId, "SIMON");
  expect(getLock()?.ownerSessionId).toBe(sessionId);

  socket.close();
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  expect(getLock()).toBeNull();
});

it("keeps the lock while one of two tabs remains open", async () => {
  const { cookie, sessionId } = await login("SIMON");
  const first = connect(cookie);
  const second = connect(cookie);
  await Promise.all([once(first, "connect"), once(second, "connect")]);

  acquire(sessionId, "SIMON");
  first.close();
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  expect(getLock()).not.toBeNull();

  second.close();
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  expect(getLock()).toBeNull();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/server/realtime.test.ts`
Expected: FAIL — the default reader still returns no lock, so `isMine` is false and disconnect does not free the lock.

- [ ] **Step 3: Implement the wiring**

In `realtime.ts`:
- Import `getLockState` and `release` from `./lock`.
- Remove the `NO_LOCK` stub. At the start of `attachRealtime`, assign `lockStateFor = deps.lockStateFor ?? getLockState;` so every attach gets the real reader unless a test injects one.
- In the `disconnect` handler, after `socketsBySession.delete(liveSessionId)` and `setSessionSockets(liveSessionId, 0)`, call `release(liveSessionId)` and, when it returned `true`, `broadcastLockState()`. A session with another open socket already returned earlier, so the lock is kept. Disconnect writes no log entry (spec §5).

In `index.ts`:
- After `attachRealtime(server, { db })`, add the expiry sweeper exactly as the spec gives it:
  ```ts
  setInterval(() => {
    if (sweepExpired()) broadcastLockState();
  }, 1000);
  ```
  `sweepExpired()` also reports an expiry that a read already dropped (Task 1), so this condition still fires when a transaction check or `GET /api/lock` expired the lock first.
- Change the existing 5-second session sweep to release locks for every destroyed session:
  ```ts
  setInterval(() => {
    for (const session of sweepSessions()) {
      if (releaseAllForSession(session.id)) broadcastLockState();
    }
  }, 5000);
  ```
- Import `releaseAllForSession`, `sweepExpired` from `./lock` and `broadcastLockState` from `./realtime`.

Keep `attachRealtime`'s optional `lockStateFor` parameter: the real default replaces the stub, and tests may still inject a reader. `index.ts` passes only `{ db }`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/server/realtime.test.ts tests/server/lock.test.ts`
Expected: PASS, including the two-tab presence test.

- [ ] **Step 5: Commit**

```bash
git add src/server/realtime.ts src/server/index.ts tests/server/realtime.test.ts
git commit -m "feat: release the lock on disconnect and lease expiry"
```

---

## Task 4: Server — enforce the lock on transactions

**Files:**
- Modify: `src/server/http/routes/transactions.ts`
- Modify: `tests/server/transactions.test.ts`
- Create: `tests/server/transactions-lock.test.ts`

**Interfaces:**
- Consumes: `isLockOwner`, `release`, `resetLock` from `../../lock`; `broadcastLockState` from `../../realtime`; the account functions already in place.
- Produces: `POST /api/transactions/withdraw|deposit` require the caller's session to own the lock; every call through the gate releases the lock in `finally`.

- [ ] **Step 1: Write the failing tests**

Create `tests/server/transactions-lock.test.ts`. This file needs a real listening server for the socket test.

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
```

Tests:

```ts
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
```

Then migrate `tests/server/transactions.test.ts`:

- Import `resetLock` and call it in `beforeEach`.
- Replace the transaction helper with one that acquires first:
  ```ts
  async function acquireLock(cookie: string): Promise<void> {
    await request(app).post("/api/lock").set("Cookie", cookie).expect(201);
  }

  async function postTransaction(path: string, cookie: string, body: unknown) {
    await acquireLock(cookie);
    return request(app).post(path).set("Cookie", cookie).send(body);
  }
  ```
- The 401 test stays unchanged because it bypasses the helper.
- Rewrite the `Promise.all` withdrawal test: acquire once, then fire twenty withdrawals together. All twenty handlers run one at a time; the first owns the lock and releases it in `finally`, so the other nineteen are refused:
  ```ts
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
  ```
- Keep the sequential twenty-withdrawal test: the helper re-acquires before each attempt, so it still yields three 200s and seventeen 400s.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/server/transactions-lock.test.ts tests/server/transactions.test.ts`
Expected: FAIL — transactions currently succeed without a lock, so the `409 LOCK_NOT_HELD` expectations fail.

- [ ] **Step 3: Implement the gate and release**

In `transactions.ts`, inside every transaction handler before parsing:

```ts
const session = res.locals.session;
if (!isLockOwner(session.id)) {
  throw new ApiError(409, "LOCK_NOT_HELD", "Start the transaction again from the home screen.");
}
```

Wrap the existing body in `try { ... } finally { release(session.id); broadcastLockState(); }`. Use `session.userName` where the handler previously used `res.locals.session.userName`. The `finally` must cover the success response, the failure `throw`, and the parse `ApiError`. The `release` function takes no options; transaction success/failure logging is done by `account.ts` inside the transaction.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/server/transactions-lock.test.ts tests/server/transactions.test.ts`
Expected: PASS, including the failure-release and disconnect tests.

- [ ] **Step 5: Commit**

```bash
git add src/server/http/routes/transactions.ts tests/server/transactions-lock.test.ts tests/server/transactions.test.ts
git commit -m "feat: require the lock for deposits and withdrawals"
```

---

## Task 5: Client — lock API wrappers and reconnect re-fetch

**Files:**
- Modify: `src/client/api.ts`
- Modify: `src/client/realtime.ts`
- Test: `tests/client/api.test.ts`

**Interfaces:**
- Consumes: the existing `request<T>` helper; `LockState` from `../shared/types.js`.
- Produces:
  ```ts
  export function getLock(): Promise<LockState>;
  export function acquireLock(): Promise<LockState>;
  export function renewLock(): Promise<LockState>;
  export function releaseLock(cancelled?: "withdraw" | "deposit"): Promise<void>;
  ```

- [ ] **Step 1: Write the failing tests**

Append to `tests/client/api.test.ts`, and add the four names to its import:

```ts
it("getLock unwraps { lock }", async () => {
  const lock = { locked: true, ownerName: "ALICE", isMine: false, expiresAtMs: 1 };
  fetchMock().mockResolvedValue(jsonResponse(200, { lock }));
  expect(await getLock()).toEqual(lock);
  expect(fetchMock().mock.calls[0][0]).toBe("/api/lock");
});

it("acquireLock POSTs /api/lock", async () => {
  const lock = { locked: true, ownerName: "ALICE", isMine: true, expiresAtMs: 1 };
  fetchMock().mockResolvedValue(jsonResponse(201, { lock }));
  expect(await acquireLock()).toEqual(lock);
  expect(fetchMock().mock.calls[0][0]).toBe("/api/lock");
  expect(fetchMock().mock.calls[0][1]?.method).toBe("POST");
});

it("renewLock POSTs /api/lock/renew", async () => {
  const lock = { locked: true, ownerName: "ALICE", isMine: true, expiresAtMs: 2 };
  fetchMock().mockResolvedValue(jsonResponse(200, { lock }));
  expect(await renewLock()).toEqual(lock);
  expect(fetchMock().mock.calls[0][0]).toBe("/api/lock/renew");
  expect(fetchMock().mock.calls[0][1]?.method).toBe("POST");
});

it("releaseLock DELETEs /api/lock and passes the cancel mode", async () => {
  fetchMock().mockResolvedValue(new Response(null, { status: 204 }));

  await releaseLock();
  expect(fetchMock().mock.calls[0][0]).toBe("/api/lock");
  expect(fetchMock().mock.calls[0][1]?.method).toBe("DELETE");

  fetchMock().mockClear();
  await releaseLock("deposit");
  expect(fetchMock().mock.calls[0][0]).toBe("/api/lock?cancelled=deposit");
  expect(fetchMock().mock.calls[0][1]?.method).toBe("DELETE");
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/client/api.test.ts`
Expected: FAIL — the four functions are not exported.

- [ ] **Step 3: Implement the wrappers and reconnect fetch**

In `api.ts`, add the four functions using `request`. `releaseLock` returns `void`; `request` already maps `204` to `undefined`.

In `realtime.ts`'s `connect` handler, fetch both values after connect:

```ts
void Promise.all([
  getAccount().then(handlers.onAccount),
  getLock().then(handlers.onLock),
]).catch(() => {
  // Not logged in, or the server blipped; the next event repairs it.
});
```

Import `getLock` alongside `getAccount`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/client/api.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/client/api.ts src/client/realtime.ts tests/client/api.test.ts
git commit -m "feat: add client lock API and reconnect re-fetch"
```

---

## Task 6: Client — home lock banner, stale-lock clearing and banner wrapping

**Files:**
- Modify: `src/client/screens/home.ts`
- Modify: `src/client/state.ts`
- Modify: `public/css/atm.css`
- Test: `tests/client/screens.test.ts`, `tests/client/state.test.ts`

**Interfaces:**
- Consumes: `AppState.lock: LockState | null` already in `state.ts`.
- Produces: `homeView` shows the lock explanation in `banner` (info unless a real error banner is present) and never disables buttons because of the lock; `login`/`logout` reducers clear a stale lock.

- [ ] **Step 1: Write the failing tests**

Add to `tests/client/screens.test.ts`:

```ts
test("home banner names another holder and leaves the buttons enabled", () => {
  const state = homeState({
    lock: { locked: true, ownerName: "BLAKE", isMine: false, expiresAtMs: 1 },
  });
  const vm = homeView(state);
  expect(vm.banner).toBe("BLAKE is transacting…");
  expect(vm.status).toBe("info");
  expect(vm.actions?.every((action) => !action.disabled)).toBe(true);
});

test("home banner confirms our lock", () => {
  const state = homeState({
    lock: { locked: true, ownerName: "ALICE", isMine: true, expiresAtMs: 1 },
  });
  expect(homeView(state).banner).toBe("You have the account for this transaction.");
});

test("the checking banner stays informational while acquiring", () => {
  const state = homeState({ busy: true, banner: "Checking the account…" });
  const vm = homeView(state);
  expect(vm.banner).toBe("Checking the account…");
  expect(vm.status).toBe("info");
});

test("a server refusal message wins over the lock banner", () => {
  const state = homeState({
    lock: { locked: true, ownerName: "BLAKE", isMine: false, expiresAtMs: 1 },
    banner: "Another transaction is in progress (BLAKE). Try again in a moment.",
  });
  const vm = homeView(state);
  expect(vm.banner).toBe("Another transaction is in progress (BLAKE). Try again in a moment.");
  expect(vm.status).toBe("error");
});
```

Add to `tests/client/state.test.ts`:

```ts
test("login and logout clear a stale lock", () => {
  const lock = { locked: true, ownerName: "ALICE", isMine: true, expiresAtMs: 1234 };
  let state = reduce(createInitialState(), { type: "lock", lock });
  state = reduce(state, { type: "logout" });
  expect(state.lock).toBeNull();

  state = reduce(state, { type: "lock", lock });
  state = reduce(state, { type: "login", userName: "ALICE" });
  expect(state.lock).toBeNull();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/client/screens.test.ts tests/client/state.test.ts`
Expected: FAIL — `homeView` has no lock banner and the reducers keep the old lock.

- [ ] **Step 3: Implement the banner and reducer clearing**

In `home.ts`, compute:

```ts
const lockBanner = state.lock?.locked
  ? state.lock.isMine
    ? "You have the account for this transaction."
    : `${state.lock.ownerName ?? ""} is transacting…`
  : null;
```

Return `banner: state.banner ?? lockBanner`. For the status, import `MSG_CHECKING_ACCOUNT` from `../messages.js` and use:

```ts
status: state.banner && state.banner !== MSG_CHECKING_ACCOUNT ? "error" : "info",
```

Leave every `disabled` expression as `state.busy` — a held lock must not disable the buttons.

In `state.ts`, add `lock: null` to the `login` and `logout` return objects.

In `atm.css`, add `overflow-wrap: anywhere;` to `.atm__banner` so the owner message wraps on a narrow screen.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/client/screens.test.ts tests/client/state.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/client/screens/home.ts src/client/state.ts public/css/atm.css tests/client/screens.test.ts tests/client/state.test.ts
git commit -m "feat: show the transaction lock on the home screen"
```

---

## Task 7: Client — acquire, renew, cancel and release wiring

**Files:**
- Modify: `src/shared/constants.ts`
- Modify: `src/server/config.ts`
- Modify: `src/client/messages.ts`
- Modify: `src/client/main.ts`

**Interfaces:**
- Consumes: `getLock`, `acquireLock`, `renewLock`, `releaseLock` from `./api.js`; `MSG_CHECKING_ACCOUNT`; `LOCK_RENEW_MS`.
- Produces: `Withdraw`/`Deposit` acquire before showing the amount screen; a renewal timer exists only on `amount`; ENTER stops it before submitting; BACK cancels with the mode; message Continue releases silently.

- [ ] **Step 1: Add the shared renewal constant and message**

In `src/shared/constants.ts`:

```ts
export const LOCK_RENEW_MS = 10_000;
```

In `src/server/config.ts`, replace the local `export const LOCK_RENEW_MS = 10000;` literal with a re-export, so there is one source of truth:

```ts
export { LOCK_RENEW_MS } from "../shared/constants";
```

The existing `tests/server/config.test.ts` assertion (`LOCK_RENEW_MS === 10000`) still passes. The server only needs `LOCK_LEASE_MS` for the lock; `LOCK_RENEW_MS` lives in shared because the client times its renewals with it.

In `src/client/messages.ts`:

```ts
export const MSG_CHECKING_ACCOUNT = "Checking the account…";
```

- [ ] **Step 2: Run the existing tests to confirm no regression**

Run: `npx vitest run tests/server/config.test.ts`
Expected: PASS, `LOCK_LEASE_MS` still works (env override tested in Task 1).

- [ ] **Step 3: Replace the placeholders in `main.ts`**

Remove the three placeholder functions and implement. Add these imports: `acquireLock`, `renewLock`, `releaseLock` from `./api.js`; `LOCK_RENEW_MS` from `../shared/constants.js`; `MSG_CHECKING_ACCOUNT` from `./messages.js`.

- State: `let renewalTimer: number | null = null;`
- `stopRenewal()` clears the interval and sets it to `null`.
- `startRenewal()` calls `stopRenewal()` then `window.setInterval(() => { void renew(); }, LOCK_RENEW_MS)`.
- `renew()`:
  - At the start, and again after `renewLock()` settles, ignore the result unless `state.screen === "amount"` and `!state.busy`. This drops a renewal that was in flight while the user pressed ENTER.
  - `try` `renewLock()`, dispatch `{ type: "lock", lock }`.
  - On `HttpError` with `code === "LOCK_LOST"`: `stopRenewal()` and dispatch `{ type: "message", title: "NOT COMPLETED", body: "Your transaction session expired. Nothing was changed." }`.
  - On `HttpError` with `status === 401`: `stopRenewal()` and `handle401()`.
  - On `NETWORK` or anything else: return; the next tick retries.
- `dispatch()`: after reducing, `if (state.screen !== "amount") stopRenewal();` then render. This covers sign-out, success, failure and the LOCK_LOST message.
- `startTransaction(mode)`:
  ```ts
  dispatch({ type: "busy", isBusy: true });
  dispatch({ type: "banner", message: MSG_CHECKING_ACCOUNT });
  try {
    const lock = await acquireLock();
    dispatch({ type: "lock", lock });
    dispatch({ type: "amountMode", mode });
    startRenewal();
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      handle401();
    } else {
      dispatch({
        type: "banner",
        message: e instanceof HttpError ? e.message : "Cannot reach the ATM server.",
      });
    }
  } finally {
    dispatch({ type: "busy", isBusy: false });
  }
  ```
  A `423` therefore stays on `home` with the server's message. `amountMode` clears the banner on success.
- Home callbacks: `onWithdraw: () => { void startTransaction("withdraw"); }`, the same for deposit.
- Amount ENTER: replace `clearLockRenewalPlaceholder()` with `stopRenewal()` **before** `void submitAmount();`.
- Amount BACK on an empty buffer: capture `state.amountMode`, `stopRenewal()`, call `releaseLock(mode ?? undefined)` and ignore failures (`void releaseLock(...).catch(() => {})`). The existing fall-through dispatch still returns to `home` with the mode cleared.
- `handleMessageContinue()`: `try { await releaseLock(); } catch { /* idempotent no-op */ }` then dismiss the message and `await loadAccount()`. The server has already released in `finally`; this only clears the timer state.
- `handleSignOut()` and `handle401()` need no direct lock call: sign-out releases server-side and the reducer clears the screen/timer.

- [ ] **Step 4: Build and check that no placeholder remains**

Run: `npm run build`
Expected: both TypeScript projects compile with no errors.

Run: `grep -rn "LockPlaceholder" src/client/main.ts`
Expected: no output.

- [ ] **Step 5: Run the client tests**

Run: `npx vitest run tests/client`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/shared/constants.ts src/server/config.ts src/client/messages.ts src/client/main.ts
git commit -m "feat: acquire, renew and release the lock from the client"
```

---

## Task 8: Full suite, README and acceptance run

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Run the whole suite**

Run: `npm test`
Expected: every test file passes, including the 5×20 acquire race and the five-session single-owner test. If an old transaction test fails with `409 LOCK_NOT_HELD`, it was not migrated to the acquire-first helper.

- [ ] **Step 2: Build both projects**

Run: `npm run build`
Expected: exit 0.

- [ ] **Step 3: Update the README**

Change "Slices 01–06" to "Slices 01–07", add:

```md
- **07** — transaction lock: one session at a time can deposit or withdraw; the
  owner's name is shown to everyone else, and the lease frees itself if a browser
  disappears.
```

Change the "Later slices (locks, AI assistant, …)" line to mention only the AI slice.

Add `LOCK_LEASE_MS` (default `30000`) to the README's environment-variable list so the lease override is discoverable.

- [ ] **Step 4: Manual acceptance with two browsers**

Run `npm run build && npm start`, open two browsers.

- [ ] A opens Withdraw; B presses Deposit and reads `Another transaction is in progress (A). Try again in a moment.`
- [ ] B still sees a live balance throughout (socket `account:updated` is unaffected).
- [ ] A presses BACK; B's banner clears within a second and A's `transaction_cancelled` row exists.
- [ ] With A signed in and holding no lock, `curl -X POST` to `/api/transactions/deposit` with A's cookie and `{"amountCents":10000}` returns `409 LOCK_NOT_HELD`; balance unchanged.
- [ ] A closes the tab on the amount screen; B can transact within a second or two (last socket disconnect).
- [ ] Restart with `LOCK_LEASE_MS=2000 npm start`; acquire the lock, wait ~2 s without renewing (the client renews every 10 s), and B can acquire.
- [ ] Enter an amount and press ENTER: the success message appears, not a false "session expired".

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "docs: mark transaction locking implemented"
```

---

## Acceptance Criteria Checklist

- [ ] Two browsers: A opens Withdraw, B reads the owner-named refusal.
- [ ] B keeps a live balance.
- [ ] A's BACK clears B's banner within a second and logs exactly one cancel.
- [ ] A direct deposit/withdraw without the lock is `409 LOCK_NOT_HELD` and changes nothing.
- [ ] A closed tab frees the lock on the last disconnect.
- [ ] `LOCK_LEASE_MS=2000` frees an unrenewed lock at ~2 s.
- [ ] `npm test` passes, including the 20-way acquire race.
