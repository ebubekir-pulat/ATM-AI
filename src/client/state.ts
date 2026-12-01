import { backspace, clearAll, press, resolve, shownText } from "./ui/multitap.js";
import type { ActivityEntry, LockState } from "../shared/types.js";
import { MAX_AMOUNT_DIGITS } from "../shared/constants.js";

export type ScreenName = "login" | "home" | "amount" | "message";
export type Connection = "connected" | "connecting" | "offline";

export interface MultiTapState {
  text: string;
  pendingKey: string | null;
  pendingIndex: number;
  pendingAtMs: number | null;
}

export const MAX_RECENT_ACTIVITY = 20;

export interface AppState {
  screen: ScreenName;
  userName: string | null;
  balanceCents: number;
  lock: LockState | null;
  amountMode: "withdraw" | "deposit" | null;
  input: MultiTapState;
  amountDigits: string;
  busy: boolean;
  banner: string | null;
  message: { title: string; body: string } | null;
  connection: Connection;
  recentActivity: ActivityEntry[];
}

export type Key =
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "clear"
  | "back"
  | "enter";

export type Action =
  | { type: "key"; key: Key }
  | { type: "screen"; to: ScreenName }
  | { type: "login"; userName: string }
  | { type: "logout" }
  | { type: "busy"; isBusy: boolean }
  | { type: "banner"; message: string | null }
  | { type: "balance"; balanceCents: number }
  | { type: "lock"; lock: LockState }
  | { type: "activity"; entry: ActivityEntry }
  | { type: "connection"; status: Connection }
  | { type: "amountMode"; mode: "withdraw" | "deposit" }
  | { type: "message"; title: string; body: string }
  | { type: "dismissMessage" };

export const MULTITAP_WINDOW_MS = 800;
export const MAX_NAME_LENGTH = 20;

export function createMultiTap(): MultiTapState {
  return { text: "", pendingKey: null, pendingIndex: 0, pendingAtMs: null };
}

export function createInitialState(): AppState {
  return {
    screen: "login",
    userName: null,
    balanceCents: 0,
    lock: null,
    amountMode: null,
    input: createMultiTap(),
    amountDigits: "",
    busy: false,
    banner: null,
    message: null,
    connection: "connecting",
    recentActivity: [],
  };
}

export function reduce(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "screen":
      return { ...state, screen: action.to };

    case "login":
      // Server confirmed: go home with a clean entry (spec §4 "reset input").
      return { ...state, userName: action.userName, screen: "home", input: createMultiTap(), banner: null, lock: null };

    case "logout":
      return {
        ...state,
        screen: "login",
        userName: null,
        balanceCents: 0,
        input: createMultiTap(),
        banner: "You are signed out.",
        busy: false,
        lock: null,
      };

    case "busy":
      return { ...state, busy: action.isBusy };

    case "banner":
      return { ...state, banner: action.message };

    case "balance":
      return { ...state, balanceCents: action.balanceCents };

    case "lock":
      return { ...state, lock: action.lock };

    case "activity": {
      const recentActivity = [...state.recentActivity, action.entry];
      return { ...state, recentActivity: recentActivity.slice(-MAX_RECENT_ACTIVITY) };
    }

    case "connection":
      return { ...state, connection: action.status };

    case "amountMode":
      return { ...state, screen: "amount", amountMode: action.mode, amountDigits: "", banner: null, busy: false };

    case "message":
      return { ...state, screen: "message", message: { title: action.title, body: action.body }, banner: null };

    case "dismissMessage":
      return { ...state, screen: "home", message: null, banner: null, amountMode: null, amountDigits: "" };

    case "key": {
      if (state.busy) return state;
      const now = Date.now();
      const input = resolve(state.input, now);

      if (state.screen === "login") {
        if (action.key >= "0" && action.key <= "9") {
          return { ...state, input: press(input, action.key, now), banner: null };
        }
        switch (action.key) {
          case "clear":
            return { ...state, input: clearAll(), banner: null };
          case "back":
            return { ...state, input: backspace(input), banner: null };
          case "enter": {
            const name = shownText(input).replace(/_$/, "");
            if (name.length < 3) {
              return { ...state, input, banner: "Name must be at least 3 letters." };
            }
            // Valid name: main.ts intercepts ENTER and calls the server.
            // Returning state unchanged keeps the typed name if the request fails.
            return { ...state, input };
          }
        }
      }

      if (state.screen === "amount") {
        if (action.key >= "0" && action.key <= "9") {
          if (state.amountDigits.length < MAX_AMOUNT_DIGITS) {
            return { ...state, input, amountDigits: state.amountDigits + action.key, banner: null };
          }
          return { ...state, input, banner: null };
        }
        switch (action.key) {
          case "clear":
            return { ...state, input, amountDigits: "", banner: null };
          case "back":
            if (state.amountDigits.length > 0) {
              return { ...state, input, amountDigits: state.amountDigits.slice(0, -1), banner: null };
            }
            return { ...state, input, screen: "home", amountMode: null, amountDigits: "", banner: null };
          case "enter": {
            if (state.amountDigits === "") {
              return { ...state, banner: "Enter an amount." };
            }
            if (Number(state.amountDigits) === 0) {
              return { ...state, banner: "Amount must be more than zero." };
            }
            // Valid amount: main.ts submits via the server.
            return { ...state, input, banner: null };
          }
        }
      }

      return { ...state, input };
    }
  }
  return state;
}
