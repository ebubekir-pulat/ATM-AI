import type { LockState } from "../shared/types.js";
import { HttpError } from "./api.js";
import type { Action, AppState } from "./state.js";

export interface RenewalHooks {
  renewLock(): Promise<LockState>;
  getState(): AppState;
  dispatch(action: Action): void;
  stop(): void;
  onAuthLost(): void;
}

export function canRenew(state: AppState): boolean {
  return state.screen === "amount" && !state.busy;
}

export async function renewOnce(hooks: RenewalHooks): Promise<void> {
  if (!canRenew(hooks.getState())) return;
  try {
    const lock = await hooks.renewLock();
    if (!canRenew(hooks.getState())) return;
    hooks.dispatch({ type: "lock", lock });
  } catch (e) {
    if (!canRenew(hooks.getState())) return;
    if (e instanceof HttpError && e.code === "LOCK_LOST") {
      hooks.stop();
      hooks.dispatch({
        type: "message",
        title: "NOT COMPLETED",
        body: "Your transaction session expired. Nothing was changed.",
      });
      return;
    }
    if (e instanceof HttpError && e.status === 401) {
      hooks.stop();
      hooks.onAuthLost();
      return;
    }
    // NETWORK or anything else: the next tick retries.
  }
}
