import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chat, RETRIEVE_ACTIVITY_TOOL } from "../../src/server/ollama";
import { ApiError } from "../../src/server/http/errors";
import { OLLAMA_URL, OLLAMA_MODEL } from "../../src/server/config";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const fetchMock = () => vi.mocked(globalThis.fetch);

describe("ollama chat client", () => {
  it("POSTs the tool-calling chat request to /api/chat", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, { message: { role: "assistant", content: "hi" } }));

    await chat([], [RETRIEVE_ACTIVITY_TOOL]);

    const [url, init] = fetchMock().mock.calls[0];
    expect(String(url)).toBe(`${OLLAMA_URL}/api/chat`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({
      model: OLLAMA_MODEL,
      messages: [],
      tools: [RETRIEVE_ACTIVITY_TOOL],
      tool_choice: "auto",
      stream: false,
      options: { temperature: 0, num_predict: 220 },
    });
  });

  it("returns the assistant message untouched when it carries tool_calls", async () => {
    const message = {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "retrieve_activity", arguments: "{}" } }],
    };
    fetchMock().mockResolvedValue(jsonResponse(200, { message }));

    await expect(chat([], [RETRIEVE_ACTIVITY_TOOL])).resolves.toEqual(message);
  });

  it("returns the assistant message untouched when it carries content", async () => {
    const message = { role: "assistant", content: "You withdrew $5,000." };
    fetchMock().mockResolvedValue(jsonResponse(200, { message }));

    await expect(chat([], [RETRIEVE_ACTIVITY_TOOL])).resolves.toEqual(message);
  });

  it("throws the assistant-unavailable error when there is no content and no tool_calls", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, { message: { role: "assistant", content: "" } }));

    await expect(chat([], [RETRIEVE_ACTIVITY_TOOL])).rejects.toMatchObject({
      status: 503,
      code: "ASSISTANT_UNAVAILABLE",
      message: "The assistant is unavailable right now.",
    });
  });

  it("maps a failed request to the assistant-unavailable error", async () => {
    fetchMock().mockResolvedValue(jsonResponse(500, { error: { message: "boom" } }));

    await expect(chat([], [RETRIEVE_ACTIVITY_TOOL])).rejects.toBeInstanceOf(ApiError);
  });
});
