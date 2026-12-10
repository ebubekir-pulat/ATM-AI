import type Database from "better-sqlite3";
import { retrieve, type RetrieveFilters } from "./retrieval";
import { RETRIEVE_ACTIVITY_TOOL, chat, type ChatFn, type ChatMessage } from "./ollama";
import { ApiError } from "./http/errors";
import { listEntries } from "./activity";
import type { ActivityEntry } from "../shared/types";

const FALLBACK_REPLY = "I could not find that in the activity log.";
const MAX_QUESTION_LENGTH = 500;
const MAX_REPLY_LENGTH = 600;
const MAX_ITERATIONS = 3;

const SYSTEM_PROMPT = `You are an AI assistant for a shared bank account. You answer questions by calling the retrieve_activity tool to get relevant log entries, then using ONLY those entries to answer.

Rules:
- ALWAYS call retrieve_activity first — never answer from memory.
- Use only the entries and totals returned by the tool. Never invent a user, amount, time, or transaction.
- If the entries do not answer the question, say you do not have enough information and state what is missing.
- Answer in at most three sentences. No lists, no markdown.
- Quote amounts and times exactly as they appear in the entries.
- Amounts in amountCents and balanceAfterCents are integer cents (50000 = $500.00); divide by 100 to read dollars. Quote formatted amounts from each entry's message field (e.g. $500.00), never the raw cents integer.
- You cannot perform transactions, change the balance, or take the lock. If asked to, say you are read-only.
`;

export async function answerQuestion(
  db: Database.Database,
  question: string,
  opts?: { nowMs?: number; chatFn?: ChatFn },
): Promise<{ reply: string; evidence: ActivityEntry[] }> {
  const trimmed = question.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_LENGTH) {
    throw new ApiError(400, "INVALID_QUESTION", "Ask a question about the account activity.");
  }

  if (listEntries(db, {}).length === 0) {
    return { reply: FALLBACK_REPLY, evidence: [] };
  }

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: trimmed },
  ];

  let evidence: ActivityEntry[] = [];

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
    const response = await (opts?.chatFn ?? chat)(messages, [RETRIEVE_ACTIVITY_TOOL]);

    if (response.tool_calls && response.tool_calls.length > 0) {
      // Ollama's tool-call protocol needs the assistant message carrying the
      // calls in the history, immediately ahead of the tool result messages.
      messages.push(response);
      for (const call of response.tool_calls) {
        if (call.function?.name !== "retrieve_activity") {
          throw new ApiError(503, "ASSISTANT_UNAVAILABLE", "The assistant is unavailable right now.");
        }
        const filters = parseFilters(call.function.arguments);
        if (filters === null) {
          throw new ApiError(503, "ASSISTANT_UNAVAILABLE", "The assistant is unavailable right now.");
        }
        const result = retrieve(db, trimmed, filters, opts?.nowMs);
        evidence = result.entries;
        messages.push({
          role: "tool",
          content: JSON.stringify({ ...result.summary, entries: result.entries }),
          tool_name: call.function.name,
        });
        if (result.entries.length === 0) {
          return { reply: FALLBACK_REPLY, evidence: [] };
        }
      }
      continue;
    }

    const reply = postProcessReply(response.content);
    return { reply, evidence };
  }

  return { reply: FALLBACK_REPLY, evidence };
}

function parseFilters(argumentsValue: unknown): RetrieveFilters | null {
  if (typeof argumentsValue === "object" && argumentsValue !== null) {
    return argumentsValue as RetrieveFilters;
  }
  if (typeof argumentsValue !== "string") {
    return null;
  }
  try {
    const parsed = JSON.parse(argumentsValue);
    return typeof parsed === "object" && parsed !== null ? (parsed as RetrieveFilters) : null;
  } catch {
    return null;
  }
}

function postProcessReply(content: string): string {
  const collapsed = content.replace(/\s+/g, " ").trim();
  const capped = collapsed.slice(0, MAX_REPLY_LENGTH);
  return capped.length > 0 ? capped : FALLBACK_REPLY;
}
