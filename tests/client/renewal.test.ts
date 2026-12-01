import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../../src/client/api.js";
import { canRenew, renewOnce, type RenewalHooks } from "../../src/client/renewal.js";
import { createInitialState, type Action, type AppState } from "../../src/client/state.js";
import type { LockState } from "../../src/shared/types.js";

const LOCK: LockState = { locked: true, ownerName: "ALICE", isMine: true, expiresAtMs: 1234 };

function amountState(overrides: Partial<AppState> = {}): AppState {
  return { ...createInitialState(), screen: "amount", amountMode: "withdraw", ...overrides };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness(state: AppState, renewLock: () => Promise<LockState>) {
  const dispatched: Action[] = [];
  const stop = vi.fn();
  const onAuthLost = vi.fn();
  let current = state;
  const hooks: RenewalHooks = {
    renewLock,
    getState: () => current,
    dispatch: (action) => { dispatched.push(action); },
    stop,
    onAuthLost,
  };
  return {
    hooks,
    dispatched,
    stop,
    onAuthLost,
    setState: (next: AppState) => { current = next; },
  };
}

describe("canRenew", () => {
  it("is true only on the amount screen when not busy", () => {
    expect(canRenew(amountState())).toBe(true);
    expect(canRenew(amountState({ busy: true }))).toBe(false);
    expect(canRenew({ ...amountState(), screen: "home" })).toBe(false);
  });
});

describe("renewOnce", () => {
  it("dispatches the lock on success in a valid amount state", async () => {
    const h = harness(amountState(), async () => LOCK);
    await renewOnce(h.hooks);
    expect(h.dispatched).toEqual([{ type: "lock", lock: LOCK }]);
    expect(h.stop).not.toHaveBeenCalled();
    expect(h.onAuthLost).not.toHaveBeenCalled();
  });

  it("drops an in-flight success once the state becomes busy (ENTER)", async () => {
    const d = deferred<LockState>();
    const h = harness(amountState(), () => d.promise);
    const pending = renewOnce(h.hooks);
    h.setState(amountState({ busy: true })); // ENTER pressed while in flight
    d.resolve(LOCK);
    await pending;
    expect(h.dispatched).toEqual([]);
  });

  it("drops an in-flight success once the screen leaves amount", async () => {
    const d = deferred<LockState>();
    const h = harness(amountState(), () => d.promise);
    const pending = renewOnce(h.hooks);
    h.setState({ ...amountState(), screen: "message" });
    d.resolve(LOCK);
    await pending;
    expect(h.dispatched).toEqual([]);
  });

  it("stops once and shows NOT COMPLETED on LOCK_LOST while still renewable", async () => {
    const h = harness(amountState(), async () => {
      throw new HttpError(409, "LOCK_LOST", "Your transaction session expired. Please try again.");
    });
    await renewOnce(h.hooks);
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(h.dispatched).toEqual([{
      type: "message",
      title: "NOT COMPLETED",
      body: "Your transaction session expired. Nothing was changed.",
    }]);
    expect(h.onAuthLost).not.toHaveBeenCalled();
  });

  it("drops an in-flight LOCK_LOST once the state becomes busy (ENTER)", async () => {
    const d = deferred<LockState>();
    const h = harness(amountState(), () => d.promise);
    const pending = renewOnce(h.hooks);
    h.setState(amountState({ busy: true })); // ENTER already stopped the timer
    d.reject(new HttpError(409, "LOCK_LOST", "Your transaction session expired. Please try again."));
    await pending;
    expect(h.dispatched).toEqual([]);
    expect(h.stop).not.toHaveBeenCalled();
    expect(h.onAuthLost).not.toHaveBeenCalled();
  });

  it("stops and reports auth lost once on 401 while valid", async () => {
    const h = harness(amountState(), async () => {
      throw new HttpError(401, "UNAUTHORIZED", "Session ended.");
    });
    await renewOnce(h.hooks);
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(h.onAuthLost).toHaveBeenCalledTimes(1);
    expect(h.dispatched).toEqual([]);
  });

  it("ignores NETWORK failures: no dispatch, no stop; next tick retries", async () => {
    const h = harness(amountState(), async () => {
      throw new HttpError(0, "NETWORK", "Cannot reach the ATM server.");
    });
    await renewOnce(h.hooks);
    expect(h.dispatched).toEqual([]);
    expect(h.stop).not.toHaveBeenCalled();
    expect(h.onAuthLost).not.toHaveBeenCalled();
  });

  it("never calls renewLock from home or while busy", async () => {
    const renewLock = vi.fn(async () => LOCK);
    await renewOnce(harness({ ...createInitialState(), screen: "home" }, renewLock).hooks);
    await renewOnce(harness(amountState({ busy: true }), renewLock).hooks);
    expect(renewLock).not.toHaveBeenCalled();
  });
});
