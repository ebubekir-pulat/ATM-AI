import { expect, test } from "vitest";
import { amountView, homeView, loginView, messageView } from "../../src/client/screens";
import { createInitialState } from "../../src/client/state";

test("loginView shows welcome and multi-tap input", () => {
  const state = createInitialState();
  state.input = { text: "US", pendingKey: "2", pendingIndex: 0, pendingAtMs: 1000 }; // US + A pending
  const vm = loginView(state);
  expect(vm.title).toBe("WELCOME");
  expect(vm.lines).toEqual(["Enter your name", "Use the keypad. 3 to 20 letters."]);
  expect(vm.input).toBe("USA_");
});

test("homeView shows welcome with name and balance", () => {
  const state = createInitialState();
  state.screen = "home";
  state.userName = "ALICE";
  state.balanceCents = 123456;
  const vm = homeView(state);
  expect(vm.title).toBe("WELCOME, ALICE");
  expect(vm.lines[0]).toBe("Balance");
  expect(vm.lines[1]).toBe("$1,234.56");
  expect(vm.input).toBeUndefined();
});

test("amountView shows withdrawal title and balance", () => {
  const state = createInitialState();
  state.screen = "amount";
  state.amountMode = "withdraw";
  state.balanceCents = 50000;
  state.amountDigits = "100";
  const vm = amountView(state);
  expect(vm.title).toBe("WITHDRAWAL");
  expect(vm.lines).toEqual(["Enter amount in dollars", "Balance: $500.00"]);
  expect(vm.input).toBe("100_");
});

test("amountView shows deposit title", () => {
  const state = createInitialState();
  state.screen = "amount";
  state.amountMode = "deposit";
  const vm = amountView(state);
  expect(vm.title).toBe("DEPOSIT");
});

test("amountView shows Processing… while busy", () => {
  const state = createInitialState();
  state.screen = "amount";
  state.amountMode = "withdraw";
  state.busy = true;
  expect(amountView(state).banner).toBe("Processing…");
});

test("messageView shows title and body", () => {
  const state = createInitialState();
  state.screen = "message";
  state.message = { title: "ERROR", body: "Something went wrong" };
  const vm = messageView(state);
  expect(vm.title).toBe("ERROR");
  expect(vm.lines).toEqual(["Something went wrong"]);
  expect(vm.input).toBeUndefined();
});

test("messageView splits the body into lines and offers Continue", () => {
  const state = createInitialState();
  state.screen = "message";
  state.message = { title: "SUCCESSFUL", body: "Withdrew $500.00\nNew balance $500.00" };
  const vm = messageView(state);
  expect(vm.lines).toEqual(["Withdrew $500.00", "New balance $500.00"]);
  expect(vm.actions?.map((a) => a.label)).toEqual(["Continue"]);
});

function homeState(overrides: Partial<AppState> = {}): AppState {
  return { ...createInitialState(), screen: "home", userName: "ALICE", balanceCents: 100000, ...overrides };
}

test("home shows Withdraw, Deposit, Sign out — disabled while busy", () => {
  const idle = homeView(homeState({ busy: false }));
  expect(idle.actions?.map((a) => a.label)).toEqual(["Withdraw", "Deposit", "Sign out"]);
  expect(idle.actions?.every((a) => !a.disabled)).toBe(true);

  const busy = homeView(homeState({ busy: true }));
  expect(busy.actions?.every((a) => a.disabled)).toBe(true);
});

test("transient banners render as info, real ones as error", () => {
  const checking = { ...createInitialState(), screen: "login" as const, banner: "Checking session…" };
  expect(loginView(checking).status).toBe("info");

  const signingIn = { ...createInitialState(), screen: "login" as const, banner: "Signing in…" };
  expect(loginView(signingIn).status).toBe("info");

  const nameTaken = { ...createInitialState(), screen: "login" as const, banner: "That name is already in use. Try another name." };
  expect(loginView(nameTaken).status).toBe("error");
});

test("homeView carries the connection status", () => {
  const state = createInitialState();
  state.screen = "home";
  state.userName = "ALICE";
  state.connection = "offline";
  expect(homeView(state).connection).toBe("offline");
});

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
