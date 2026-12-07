// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { createAssistantPanel } from "../../src/client/ui/assistant";
import { HttpError } from "../../src/client/api";
import type { ActivityEntry } from "../../src/shared/types";

beforeEach(() => {
  document.body.innerHTML = "";
});

function makeEntry(message: string): ActivityEntry {
  return {
    id: 1,
    eventType: "withdraw",
    userName: "CHLOE",
    amountCents: 500000,
    balanceAfterCents: 100000,
    reason: null,
    timestampMs: 1763200000000,
    localDate: "2026-11-15",
    localTime: "12:40:36",
    message,
  };
}

function makePanel(deps: { isLoggedIn?: boolean; onSend?: (message: string) => Promise<{ reply: string; evidence: ActivityEntry[] }> }) {
  const onSend = deps.onSend ?? (async () => ({ reply: "The last withdrawal was CHLOE's.", evidence: [] }));
  const panel = createAssistantPanel({
    isLoggedIn: deps.isLoggedIn ?? true,
    onClose: () => {},
    onSend,
  });
  panel.open();
  return panel;
}

function sendViaInput(message: string): void {
  const input = document.querySelector<HTMLInputElement>(".atm-assistant-input");
  expect(input).not.toBeNull();
  input!.value = message;
  input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
}

test("renders the floating button with the ask the assistant label", () => {
  makePanel({});

  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Ask the AI assistant"]');
  expect(button).not.toBeNull();
  expect(button!.textContent?.trim()).toBe("AI");
});

test("opens the panel and shows only the login prompt when not logged in", () => {
  makePanel({ isLoggedIn: false });

  const panelEl = document.querySelector<HTMLElement>(".atm-assistant-panel");
  expect(panelEl).not.toBeNull();
  expect(panelEl!.textContent).toContain("Log in to ask about the account.");
});

test("send calls onSend, shows the user and assistant bubbles and the evidence details", async () => {
  const onSend = vi.fn(async () => ({
    reply: "The last withdrawal was CHLOE's.",
    evidence: [makeEntry("CHLOE: Withdrew $5,000.00 at 12:40:36")],
  }));
  makePanel({ onSend });
  await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>(".atm-assistant-input")).not.toBeNull());

  sendViaInput("Who made the last withdrawal?");
  await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
  await vi.waitFor(() => {
    const bubbles = document.querySelectorAll<HTMLElement>(".atm-assistant-bubble");
    expect(bubbles[1]?.textContent).toBe("The last withdrawal was CHLOE's.");
  });

  const bubbles = document.querySelectorAll<HTMLElement>(".atm-assistant-bubble");
  expect(bubbles.length).toBe(2);
  expect(bubbles[0].textContent).toBe("Who made the last withdrawal?");
  expect(bubbles[1].textContent).toBe("The last withdrawal was CHLOE's.");

  const details = document.querySelector<HTMLDetailsElement>("details.atm-assistant-evidence");
  expect(details).not.toBeNull();
  expect(details!.querySelector("summary")?.textContent).toBe("Based on 1 log entries");
  expect(details!.querySelector("li")?.textContent).toBe("CHLOE: Withdrew $5,000.00 at 12:40:36");
});

test("shows the thinking bubble and disables send while the reply is pending", async () => {
  let resolveReply: (r: { reply: string; evidence: ActivityEntry[] }) => void = () => {};
  const replyPromise = new Promise<{ reply: string; evidence: ActivityEntry[] }>((resolve) => {
    resolveReply = resolve;
  });
  makePanel({ onSend: () => replyPromise });

  sendViaInput("Who made the last withdrawal?");
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>(".atm-assistant-send")?.disabled).toBe(true));
  expect(document.querySelector(".atm-assistant-messages")?.textContent).toContain("Thinking…");

  resolveReply({ reply: "The last withdrawal was CHLOE's.", evidence: [] });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>(".atm-assistant-send")?.disabled).toBe(false));
});

test("routes a 401 to the session-ended path", async () => {
  const onAuthLost = vi.fn();
  const onClose = vi.fn();
  const panel = createAssistantPanel({
    isLoggedIn: true,
    onClose,
    onAuthLost,
    onSend: async () => {
      throw new HttpError(401, "NOT_AUTHENTICATED", "Session ended. Please log in again.");
    },
  });
  panel.open();

  sendViaInput("Who withdrew?");
  await vi.waitFor(() => expect(onAuthLost).toHaveBeenCalled());
});

test("clicking the floating button opens the panel and the close button hides it", () => {
  const panel = createAssistantPanel({
    isLoggedIn: true,
    onClose: () => panel.close(),
    onSend: async () => ({ reply: "", evidence: [] }),
  });
  const panelEl = document.querySelector<HTMLElement>(".atm-assistant-panel")!;
  expect(panelEl.hidden).toBe(true);

  document.querySelector<HTMLButtonElement>('button[aria-label="Ask the AI assistant"]')!.click();
  expect(panelEl.hidden).toBe(false);
  expect(panelEl.textContent).toContain("ATM Assistant");

  document.querySelector<HTMLButtonElement>(".atm-assistant-close")!.click();
  expect(panelEl.hidden).toBe(true);
});

test("shows the unavailable copy when the send fails with a 503", async () => {
  makePanel({
    onSend: async () => {
      throw new HttpError(503, "ASSISTANT_UNAVAILABLE", "The assistant is unavailable right now.");
    },
  });

  sendViaInput("Who made the last withdrawal?");
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLElement>(".atm-assistant-panel")?.textContent).toContain(
      "The assistant is unavailable right now. Please try again.",
    ),
  );
});
