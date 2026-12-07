import { Router, type Request, type Response, type NextFunction } from "express";
import type Database from "better-sqlite3";
import { answerQuestion } from "../../assistant";
import { ApiError } from "../errors";
import { requireSession } from "../requireSession";
import { type ChatFn } from "../../ollama";

export function createAssistantRouter(db: Database.Database, chatFn: ChatFn): Router {
  const router = Router();

  router.post("/assistant/chat", requireSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const message = req.body?.message;
      if (typeof message !== "string") {
        throw new ApiError(400, "INVALID_QUESTION", "Ask a question about the account activity.");
      }
      const { reply, evidence } = await answerQuestion(db, message, { chatFn });
      res.json({ reply, evidence });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
