import { HttpError } from "../api.js";
import type { ActivityEntry } from "../../shared/types.js";
import { MSG_ASSISTANT_BUSY, MSG_ASSISTANT_CANNOT_REACH, MSG_ASSISTANT_ERROR_UNAVAILABLE, MSG_ASSISTANT_LOGIN_PROMPT } from "../messages.js";

export interface AssistantReply {
  reply: string;
  evidence: ActivityEntry[];
}

export interface AssistantPanelDeps {
  isLoggedIn: boolean;
  onClose: () => void;
  onAuthLost?: () => void;
  onSend: (message: string) => Promise<AssistantReply>;
}

export interface AssistantPanel {
  open(): void;
  close(): void;
  clear(): void;
  isOpen(): boolean;
}

interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  evidence: ActivityEntry[];
}

const MAX_MESSAGES = 50;

export function createAssistantPanel(deps: AssistantPanelDeps): AssistantPanel {
  let openState = false;
  let busy = false;
  let error: string | null = null;
  let messages: ChatMessage[] = [];

  const button = document.createElement("button");
  button.type = "button";
  button.className = "atm-assistant-button";
  button.setAttribute("aria-label", "Ask the AI assistant");
  button.textContent = "AI";

  const panel = document.createElement("div");
  panel.className = "atm-assistant-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "ATM Assistant");
  panel.hidden = true;

  const header = document.createElement("div");
  header.className = "atm-assistant-header";
  const title = document.createElement("div");
  title.className = "atm-assistant-title";
  title.textContent = "ATM Assistant";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "atm-assistant-close";
  closeButton.setAttribute("aria-label", "Close the assistant");
  closeButton.textContent = "×";
  header.append(title, closeButton);

  const messagesEl = document.createElement("div");
  messagesEl.className = "atm-assistant-messages";

  const inputRow = document.createElement("div");
  inputRow.className = "atm-assistant-input-row";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "atm-assistant-input";
  input.setAttribute("aria-label", "Ask about the account activity");
  const sendButton = document.createElement("button");
  sendButton.type = "button";
  sendButton.className = "atm-assistant-send";
  sendButton.textContent = "Send";

  panel.append(header, messagesEl, inputRow);
  inputRow.append(input, sendButton);

  document.body.appendChild(button);
  document.body.appendChild(panel);

  function render(): void {
    if (!openState) return;
    messagesEl.innerHTML = "";
    for (const message of messages) {
      const bubble = document.createElement("div");
      bubble.className = `atm-assistant-bubble atm-assistant-bubble--${message.role}`;
      bubble.textContent = message.text;
      messagesEl.appendChild(bubble);
      if (message.role === "assistant" && message.evidence.length > 0) {
        const details = document.createElement("details");
        details.className = "atm-assistant-evidence";
        const summary = document.createElement("summary");
        summary.textContent = `Based on ${message.evidence.length} log entries`;
        const list = document.createElement("ul");
        for (const entry of message.evidence) {
          const item = document.createElement("li");
          item.textContent = entry.message;
          list.appendChild(item);
        }
        details.append(summary, list);
        messagesEl.appendChild(details);
      }
    }
    if (busy) {
      const bubble = document.createElement("div");
      bubble.className = "atm-assistant-bubble atm-assistant-bubble--assistant";
      bubble.textContent = MSG_ASSISTANT_BUSY;
      messagesEl.appendChild(bubble);
    }
    if (error) {
      const bubble = document.createElement("div");
      bubble.className = "atm-assistant-bubble atm-assistant-bubble--assistant";
      bubble.textContent = error;
      messagesEl.appendChild(bubble);
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
    input.disabled = busy || !openState;
    sendButton.disabled = busy || !openState;
  }

  function open(): void {
    openState = true;
    panel.hidden = false;
    error = null;
    if (!deps.isLoggedIn) {
      messages = [{ role: "assistant", text: MSG_ASSISTANT_LOGIN_PROMPT, evidence: [] }];
    }
    render();
  }

  function close(): void {
    openState = false;
    panel.hidden = true;
  }

  function clear(): void {
    messages = [];
    error = null;
    busy = false;
    input.value = "";
    render();
  }

  async function send(): Promise<void> {
    const text = input.value.trim();
    if (busy || text.length === 0) return;

    const userMessage: ChatMessage = { role: "user", text, evidence: [] };
    messages = [...messages, userMessage];
    error = null;
    busy = true;
    render();

    try {
      const result = await deps.onSend(text);
      const replyMessage: ChatMessage = { role: "assistant", text: result.reply, evidence: result.evidence };
      messages = [...messages, replyMessage].slice(-MAX_MESSAGES);
    } catch (e) {
      busy = false;
      if (e instanceof HttpError && e.status === 401) {
        deps.onAuthLost?.();
        close();
        deps.onClose();
        return;
      }
      error = e instanceof HttpError && e.status === 503 ? MSG_ASSISTANT_ERROR_UNAVAILABLE : MSG_ASSISTANT_CANNOT_REACH;
    } finally {
      busy = false;
      render();
    }
  }

  button.addEventListener("click", () => {
    open();
  });
  sendButton.addEventListener("click", () => {
    void send();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void send();
    }
    if (event.key === "Escape") {
      close();
      deps.onClose();
    }
  });
  closeButton.addEventListener("click", () => {
    close();
    deps.onClose();
  });

  return {
    open,
    close,
    clear,
    isOpen: () => openState,
  };
}
