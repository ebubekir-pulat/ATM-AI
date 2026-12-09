import type Database from "better-sqlite3";
import { AI_CONTEXT_LIMIT } from "./config";
import { localMidnight } from "./time";
import { listEntries } from "./activity";
import type { ActivityEntry } from "../shared/types";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const FALLBACK_LIMIT = 10;
const SCOPED_FETCH_LIMIT = 200;

const KIND_EVENTS: Record<"deposit" | "withdraw", ActivityEntry["eventType"][]> = {
  deposit: ["deposit", "deposit_failed"],
  withdraw: ["withdraw", "withdraw_failed"],
};

export type RetrievalWindow = "24h" | "today" | "hour";

export interface RetrievalSummary {
  currentBalanceCents: number | null;
  periodFromMs: number;
  periodToMs: number;
  depositCount: number;
  depositsCents: number;
  withdrawalCount: number;
  withdrawalsCents: number;
}

export interface Retrieval {
  entries: ActivityEntry[];
  summary: RetrievalSummary;
}

export interface RetrieveFilters {
  window?: RetrievalWindow;
  userName?: string;
  kind?: "deposit" | "withdraw";
  amountCents?: number;
  limit?: number;
}

// question is kept for logging/debugging; filters come from the tool call
export function retrieve(db: Database.Database, question: string, filters: RetrieveFilters, nowMs: number = Date.now()): Retrieval {
  const window: RetrievalWindow = filters.window ?? "24h";
  const periodFromMs = window === "today" ? localMidnight(nowMs) : window === "hour" ? nowMs - HOUR_MS : nowMs - DAY_MS;
  const periodToMs = nowMs;

  const scopedEntries = listEntries(db, { userName: filters.userName, fromMs: periodFromMs, toMs: periodToMs, limit: SCOPED_FETCH_LIMIT });

  const kindEvents = filters.kind ? KIND_EVENTS[filters.kind] : undefined;
  const kindFiltered = kindEvents ? scopedEntries.filter((entry) => kindEvents.includes(entry.eventType)) : scopedEntries;
  const amountFiltered = filters.amountCents === undefined ? kindFiltered : kindFiltered.filter((entry) => entry.amountCents === filters.amountCents);
  const requestedLimit = Number(filters.limit ?? AI_CONTEXT_LIMIT);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(1, Math.trunc(requestedLimit)), AI_CONTEXT_LIMIT)
    : AI_CONTEXT_LIMIT;
  const limited = amountFiltered.slice(-limit);

  // Fallback: an empty filtered set falls back to the last few entries of the
  // window so the model can say what did happen; the summary stays zero.
  const entries = limited.length > 0 ? limited : scopedEntries.length > 0 ? scopedEntries.slice(-FALLBACK_LIMIT).slice(-limit) : [];

  const summarySource = limited.length > 0 ? limited : amountFiltered;
  const deposits = summarySource.filter((entry) => entry.eventType === "deposit");
  const withdrawals = summarySource.filter((entry) => entry.eventType === "withdraw");
  const latestScoped = scopedEntries[scopedEntries.length - 1];

  return {
    entries,
    summary: {
      currentBalanceCents: latestScoped?.balanceAfterCents ?? null,
      periodFromMs,
      periodToMs,
      depositCount: deposits.length,
      depositsCents: deposits.reduce((sum, entry) => sum + (entry.amountCents ?? 0), 0),
      withdrawalCount: withdrawals.length,
      withdrawalsCents: withdrawals.reduce((sum, entry) => sum + (entry.amountCents ?? 0), 0),
    },
  };
}
