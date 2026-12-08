import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentSession, getAccount, login, logout, deposit, withdraw, HttpError, getLock, acquireLock, renewLock, releaseLock, getActivity, askAssistant } from "../../src/client/api";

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

describe("api", () => {
  it("login unwraps { session } and sends credentials", async () => {
    fetchMock().mockResolvedValue(jsonResponse(201, { session: { userName: "SIMON" } }));
    expect(await login("SIMON")).toEqual({ userName: "SIMON" });

    const [, init] = fetchMock().mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("same-origin");
    expect(init?.body).toBe(JSON.stringify({ name: "SIMON" }));
  });

  it("currentSession unwraps { session } and returns null on 401", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, { session: { userName: "SIMON" } }));
    expect(await currentSession()).toEqual({ userName: "SIMON" });

    fetchMock().mockResolvedValue(jsonResponse(401, { error: { code: "NOT_AUTHENTICATED", message: "nope" } }));
    expect(await currentSession()).toBeNull();
  });

  it("getAccount unwraps { account }", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, {
      account: { balanceCents: 100000, balanceFormatted: "$1,000.00", updatedAtMs: 1 },
    }));
    expect(await getAccount()).toEqual({ balanceCents: 100000, balanceFormatted: "$1,000.00", updatedAtMs: 1 });
  });

  it("withdraw posts amountCents and unwraps { account }", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, {
      account: { balanceCents: 50000, balanceFormatted: "$500.00", updatedAtMs: 1 },
    }));
    expect(await withdraw(50000)).toEqual({
      balanceCents: 50000, balanceFormatted: "$500.00", updatedAtMs: 1,
    });
    const [url, init] = fetchMock().mock.calls[0];
    expect(url).toBe("/api/transactions/withdraw");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ amountCents: 50000 }));
  });

  it("deposit uses the deposit endpoint", async () => {
    fetchMock().mockResolvedValue(jsonResponse(200, {
      account: { balanceCents: 110000, balanceFormatted: "$1,100.00", updatedAtMs: 1 },
    }));
    await deposit(10000);
    expect(fetchMock().mock.calls[0][0]).toBe("/api/transactions/deposit");
  });

  it("a refused transaction becomes an HttpError with the server message", async () => {
    fetchMock().mockResolvedValue(jsonResponse(400, {
      error: { code: "INSUFFICIENT_FUNDS", message: "That is more than the balance." },
    }));
    await expect(withdraw(100001)).rejects.toMatchObject({
      status: 400,
      code: "INSUFFICIENT_FUNDS",
      message: "That is more than the balance.",
    });
  });

  it("maps a thrown fetch to HttpError NETWORK", async () => {
    fetchMock().mockRejectedValue(new TypeError("failed"));
    await expect(logout()).rejects.toMatchObject({ status: 0, code: "NETWORK" });
  });

  it("maps an error body to HttpError with the server's code", async () => {
    fetchMock().mockResolvedValue(jsonResponse(409, {
      error: { code: "NAME_TAKEN", message: "That name is already in use. Try another name." },
    }));
    const err = await login("SIMON").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).code).toBe("NAME_TAKEN");
    expect((err as HttpError).status).toBe(409);
  });

  it("getLock unwraps { lock }", async () => {
    const lock = { locked: true, ownerName: "ALICE", isMine: false, expiresAtMs: 1 };
    fetchMock().mockResolvedValue(jsonResponse(200, { lock }));
    expect(await getLock()).toEqual(lock);
    expect(fetchMock().mock.calls[0][0]).toBe("/api/lock");
  });

  it("acquireLock POSTs /api/lock", async () => {
    const lock = { locked: true, ownerName: "ALICE", isMine: true, expiresAtMs: 1 };
    fetchMock().mockResolvedValue(jsonResponse(201, { lock }));
    expect(await acquireLock()).toEqual(lock);
    expect(fetchMock().mock.calls[0][0]).toBe("/api/lock");
    expect(fetchMock().mock.calls[0][1]?.method).toBe("POST");
  });

  it("renewLock POSTs /api/lock/renew", async () => {
    const lock = { locked: true, ownerName: "ALICE", isMine: true, expiresAtMs: 2 };
    fetchMock().mockResolvedValue(jsonResponse(200, { lock }));
    expect(await renewLock()).toEqual(lock);
    expect(fetchMock().mock.calls[0][0]).toBe("/api/lock/renew");
    expect(fetchMock().mock.calls[0][1]?.method).toBe("POST");
  });

  it("releaseLock DELETEs /api/lock and passes the cancel mode", async () => {
    fetchMock().mockResolvedValue(new Response(null, { status: 204 }));

    await releaseLock();
    expect(fetchMock().mock.calls[0][0]).toBe("/api/lock");
    expect(fetchMock().mock.calls[0][1]?.method).toBe("DELETE");

    fetchMock().mockClear();
    await releaseLock("deposit");
    expect(fetchMock().mock.calls[0][0]).toBe("/api/lock?cancelled=deposit");
    expect(fetchMock().mock.calls[0][1]?.method).toBe("DELETE");
  });

  it("getActivity unwraps { entries } from GET /api/activity", async () => {
    const entries = [{
      id: 1,
      eventType: "login" as const,
      userName: "SIMON",
      amountCents: null,
      balanceAfterCents: 100000,
      reason: null,
      timestampMs: 1763200000000,
      localDate: "2026-11-15",
      localTime: "12:40:00",
      message: "SIMON: Logged in at 12:40:00",
    }];
    fetchMock().mockResolvedValue(jsonResponse(200, { entries }));
    expect(await getActivity()).toEqual(entries);
    expect(fetchMock().mock.calls[0][0]).toBe("/api/activity");
  });

  it("askAssistant POSTs /api/assistant/chat with { message } and unwraps { reply, evidence }", async () => {
    const evidence = [{
      id: 1,
      eventType: "withdraw" as const,
      userName: "CHLOE",
      amountCents: 500000,
      balanceAfterCents: 100000,
      reason: null,
      timestampMs: 1763200000000,
      localDate: "2026-11-15",
      localTime: "12:40:36",
      message: "CHLOE: Withdrew $5,000.00 at 12:40:36",
    }];
    fetchMock().mockResolvedValue(jsonResponse(200, { reply: "The last withdrawal was CHLOE's.", evidence }));
    expect(await askAssistant("Who withdrew?")).toEqual({ reply: "The last withdrawal was CHLOE's.", evidence });
    const [url, init] = fetchMock().mock.calls[0];
    expect(url).toBe("/api/assistant/chat");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ message: "Who withdrew?" }));
  });
});
