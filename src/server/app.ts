import express from "express";
import type Database from "better-sqlite3";
import { createSessionRouter } from "./http/routes/session";
import { createTransactionsRouter } from "./http/routes/transactions";
import { createLockRouter } from "./http/routes/lock";
import { createActivityRouter } from "./http/routes/activity";
import { createAssistantRouter } from "./http/routes/assistant";
import { requireSession } from "./http/requireSession";
import { getAccount } from "./account";
import { chat, type ChatFn } from "./ollama";
import { errorHandler, notFoundHandler } from "./http/errors";

export function createApp(deps: { db: Database.Database; chatFn?: ChatFn }): express.Express {
  const app = express();

  app.use(express.json());

  // Public routes (no session required)
  app.use("/api", createSessionRouter(deps.db));
  app.use("/api", createTransactionsRouter(deps.db));
  app.use("/api", createLockRouter(deps.db));
  app.get("/api/health", (_req, res) => res.json({ ok: true }));

  // Protected routes (require session)
  app.get("/api/account", requireSession, (_req, res) => {
    res.json({ account: getAccount(deps.db) });
  });

  app.use("/api", createActivityRouter(deps.db));
  app.use("/api", createAssistantRouter(deps.db, deps.chatFn ?? chat));

  app.use(express.static("public"));
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
