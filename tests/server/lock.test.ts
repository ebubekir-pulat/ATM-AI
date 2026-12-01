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

  it("release after expiry is a no-op that still reports the expiry once", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(LOCK_LEASE_MS);
    expect(release(A)).toBe(false);
    expect(getLock()).toBeNull();
    expect(sweepExpired()).toBe(true);
    expect(sweepExpired()).toBe(false);
  });

  it("expiredOnRead does not leak into a new lock", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(LOCK_LEASE_MS);
    expect(isLockOwner(A)).toBe(false); // read drops the expired lock, sets the flag
    expect(acquire(B, "BLAKE").ownerSessionId).toBe(B); // successful acquire clears it
    expect(sweepExpired()).toBe(false);
  });

  it("a successful release of a live lock clears the expired flag", () => {
    acquire(A, "ALICE");
    expect(release(A)).toBe(true);
    expect(acquire(B, "BLAKE").ownerSessionId).toBe(B);
    expect(sweepExpired()).toBe(false);
  });

  it("renew throwing LOCK_LOST after expiry leaves the sweep notice set once", () => {
    acquire(A, "ALICE");
    vi.advanceTimersByTime(LOCK_LEASE_MS);
    expect(() => renew(A)).toThrowError(expect.objectContaining({ code: "LOCK_LOST" }));
    expect(sweepExpired()).toBe(true);
    expect(sweepExpired()).toBe(false);
  });
});
