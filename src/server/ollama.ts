import { OLLAMA_URL, OLLAMA_MODEL, AI_TIMEOUT_MS } from "./config";
import { ApiError } from "./http/errors";

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

export type ToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type ChatFn = (messages: ChatMessage[], tools: ToolDefinition[]) => Promise<ChatMessage>;

export const RETRIEVE_ACTIVITY_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "retrieve_activity",
    description: "Retrieve relevant activity log entries for a question about account activity. Returns entries with timestamps, users, amounts, and a summary with totals.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "The user's original question" },
        window: { type: "string", enum: ["24h", "today", "hour"], description: "Time window: 24h (default), today (since midnight), hour (last 60 min)" },
        userName: { type: "string", description: "Filter by exact user name (uppercase)" },
        kind: { type: "string", enum: ["deposit", "withdraw"], description: "Filter by transaction kind" },
        amountCents: { type: "integer", description: "Filter by exact amount in cents" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Max entries to return (newest N)" },
      },
      required: ["question"],
    },
  },
};

function assistantUnavailable(err: unknown): ApiError {
  const status = err instanceof Error ? (err as Error & { status?: number }).status : undefined;
  if (typeof status === "number") console.error(status);
  return new ApiError(503, "ASSISTANT_UNAVAILABLE", "The assistant is unavailable right now.");
}

export const chat: ChatFn = async (messages, _tools) => {
  const response = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      messages,
      tools: [RETRIEVE_ACTIVITY_TOOL],
      tool_choice: "auto",
      stream: false,
      options: { temperature: 0, num_predict: 220 },
    }),
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
  }).catch((err: unknown) => {
    throw assistantUnavailable(err);
  });

  if (!response.ok) {
    throw assistantUnavailable(Object.assign(new Error(`HTTP ${response.status}`), { status: response.status }));
  }

  const json = (await response.json().catch(() => null)) as { message?: ChatMessage } | null;
  const message = json?.message;
  if (message && (message.tool_calls || message.content)) {
    return message;
  }
  throw assistantUnavailable(new Error("Ollama returned no assistant message"));
};
