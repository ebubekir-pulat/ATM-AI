import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import request from "supertest";
import { createApp } from "../../src/server/app";
import { openDatabase } from "../../src/server/db";
import { clearSessions } from "../../src/server/sessions";
import { recordEvent } from "../../src/server/activity";
import { chat, type ChatFn } from "../../src/server/ollama";
import { ApiError } from "../../src/server/http/errors";

let db: Database.Database;
let app: ReturnType<typeof createApp>;
let chatFn: ChatFn;

beforeEach(() => {
  clearSessions();
  db = openDatabase(":memory:");
  chatFn = async () => ({ role: "assistant", content: "The last withdrawal was CHLOE's." });
  app = createApp({ db, chatFn });
});

afterEach(() => {
  db.close();
});

async function loginCookie(): Promise<string> {
  const login = await request(app).post("/api/session").send({ name: "SIMON" }).expect(201);
  return login.headers["set-cookie"][0].split(";")[0];
}

describe("POST /api/assistant/chat", () => {
  it("401 without a session cookie", async () => {
    const res = await request(app).post("/api/assistant/chat").send({ message: "What happened?" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("NOT_AUTHENTICATED");
  });

  it("400 INVALID_QUESTION for an empty message", async () => {
    const cookie = await loginCookie();
    const res = await request(app).post("/api/assistant/chat").set("Cookie", cookie).send({ message: "" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_QUESTION");
  });

  it("400 INVALID_QUESTION when the message is missing or not a string", async () => {
    const cookie = await loginCookie();
    const missing = await request(app).post("/api/assistant/chat").set("Cookie", cookie).send({});
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("INVALID_QUESTION");

    const notString = await request(app).post("/api/assistant/chat").set("Cookie", cookie).send({ message: 42 });
    expect(notString.status).toBe(400);
    expect(notString.body.error.code).toBe("INVALID_QUESTION");
  });

  it("400 INVALID_QUESTION for a question longer than 500 characters", async () => {
    const cookie = await loginCookie();
    const res = await request(app).post("/api/assistant/chat").set("Cookie", cookie).send({ message: "a".repeat(501) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_QUESTION");
  });

  it("200 with the reply and evidence for a valid question", async () => {
    recordEvent(db, { eventType: "withdraw", userName: "CHLOE", amountCents: 500000, balanceAfterCents: 100000 });
    const cookie = await loginCookie();

    const res = await request(app).post("/api/assistant/chat").set("Cookie", cookie).send({ message: "Who withdrew?" });
    expect(res.status).toBe(200);
    expect(res.body.reply).toBe("The last withdrawal was CHLOE's.");
    expect(res.body.evidence).toEqual([]);
  });

  it("returns evidence that is a subset of GET /api/activity", async () => {
    const entry = recordEvent(db, { eventType: "withdraw", userName: "CHLOE", amountCents: 500000, balanceAfterCents: 100000 });
    const cookie = await loginCookie();
    let callIndex = 0;
    const scriptedChat: ChatFn = async () => {
      callIndex += 1;
      if (callIndex === 1) {
        return {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "retrieve_activity", arguments: JSON.stringify({ question: "Who withdrew?" }) } }],
        };
      }
      return { role: "assistant", content: "The last withdrawal was CHLOE's." };
    };
    app = createApp({ db, chatFn: scriptedChat });

    const chatRes = await request(app).post("/api/assistant/chat").set("Cookie", cookie).send({ message: "Who withdrew?" });
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.evidence).toContainEqual(entry);

    const listRes = await request(app).get("/api/activity").set("Cookie", cookie);
    expect(listRes.status).toBe(200);
    expect(listRes.body.entries).toContainEqual(entry);
  });

  it("503 ASSISTANT_UNAVAILABLE when the chat function fails", async () => {
    app = createApp({
      db,
      chatFn: async () => {
        throw new ApiError(503, "ASSISTANT_UNAVAILABLE", "The assistant is unavailable right now.");
      },
    });
    const cookie = await loginCookie();

    const res = await request(app).post("/api/assistant/chat").set("Cookie", cookie).send({ message: "Who withdrew?" });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: { code: "ASSISTANT_UNAVAILABLE", message: "The assistant is unavailable right now." } });
  });
});

describe("GET /api/activity", () => {
  it("401 without a session cookie", async () => {
    const res = await request(app).get("/api/activity");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("NOT_AUTHENTICATED");
  });

  it("returns the entries from the log", async () => {
    const entry = recordEvent(db, { eventType: "deposit", userName: "SIMON", amountCents: 20000, balanceAfterCents: 120000 });
    const cookie = await loginCookie();

    const res = await request(app).get("/api/activity").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.entries).toContainEqual(entry);
  });

  it("ignores empty query filters", async () => {
    const entry = recordEvent(db, { eventType: "deposit", userName: "SIMON", amountCents: 20000, balanceAfterCents: 120000 });
    const cookie = await loginCookie();

    const res = await request(app)
      .get("/api/activity?eventType=&userName=&fromMs=&toMs=&limit=")
      .set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body.entries).toContainEqual(entry);
  });
});
