import { LOCK_LEASE_MS } from "./config";
import { ApiError } from "./http/errors";
import type { LockState } from "../shared/types";

export interface LockInfo {
  ownerSessionId: string;
  ownerName: string;
  acquiredAtMs: number;
  expiresAtMs: number;
}

let lock: LockInfo | null = null;
let expiredOnRead = false;

function read(now: number): LockInfo | null {
  if (lock !== null && lock.expiresAtMs <= now) {
    lock = null;
    expiredOnRead = true;
  }
  return lock;
}

export function getLock(): LockInfo | null {
  return read(Date.now());
}

export function acquire(sessionId: string, userName: string, nowMs: number = Date.now()): LockInfo {
  const current = read(nowMs);
  if (current === null) {
    lock = { ownerSessionId: sessionId, ownerName: userName, acquiredAtMs: nowMs, expiresAtMs: nowMs + LOCK_LEASE_MS };
    expiredOnRead = false;
    return lock;
  }
  if (current.ownerSessionId === sessionId) {
    current.expiresAtMs = nowMs + LOCK_LEASE_MS;
    expiredOnRead = false;
    return current;
  }
  throw new ApiError(423, "ACCOUNT_LOCKED", `Another transaction is in progress (${current.ownerName}). Try again in a moment.`);
}

export function renew(sessionId: string, nowMs: number = Date.now()): LockInfo {
  const current = read(nowMs);
  if (current === null || current.ownerSessionId !== sessionId) {
    throw new ApiError(409, "LOCK_LOST", "Your transaction session expired. Please try again.");
  }
  current.expiresAtMs = nowMs + LOCK_LEASE_MS;
  expiredOnRead = false;
  return current;
}

export function release(sessionId: string): boolean {
  const current = read(Date.now());
  if (current === null || current.ownerSessionId !== sessionId) {
    return false;
  }
  lock = null;
  expiredOnRead = false;
  return true;
}

export function releaseAllForSession(sessionId: string): boolean {
  return release(sessionId);
}

export function isLockOwner(sessionId: string | null): boolean {
  return sessionId !== null && read(Date.now())?.ownerSessionId === sessionId;
}

export function getLockState(sessionId: string | null): LockState {
  const current = read(Date.now());
  if (current === null) {
    return { locked: false, ownerName: null, isMine: false, expiresAtMs: null };
  }
  return {
    locked: true,
    ownerName: current.ownerName,
    isMine: current.ownerSessionId === sessionId,
    expiresAtMs: current.expiresAtMs,
  };
}

export function sweepExpired(nowMs: number = Date.now()): boolean {
  const expiredOnReadEarlier = expiredOnRead;
  expiredOnRead = false;
  let removedExpired = false;
  if (lock !== null && lock.expiresAtMs <= nowMs) {
    lock = null;
    removedExpired = true;
  }
  return removedExpired || expiredOnReadEarlier;
}

export function resetLock(): void {
  lock = null;
  expiredOnRead = false;
}
