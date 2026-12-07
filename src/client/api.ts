import type { Account, ActivityEntry, LockState, Session } from "../shared/types.js";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...options.headers,
      },
      credentials: "same-origin",
    });
  } catch {
    // fetch throws TypeError on network failure
    throw new HttpError(0, "NETWORK", "Cannot reach the ATM server.");
  }

  if (!res.ok) {
    let code = `HTTP_${res.status}`;
    let message = res.statusText;
    try {
      const body = await res.json();
      code = body.error?.code || code;
      message = body.error?.message || message;
    } catch {
      // non-JSON error body; keep the defaults above
    }
    throw new HttpError(res.status, code, message);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return res.json() as Promise<T>;
}

// The server wraps payloads: { session: {...} } and { account: {...} }.
// Every caller gets the unwrapped object.
export async function login(name: string): Promise<Session> {
  const body = await request<{ session: Session }>("/api/session", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  return body.session;
}

export async function nameAvailable(name: string): Promise<boolean> {
  const res = await request<{ available: boolean }>(`/api/session/availability?name=${encodeURIComponent(name)}`);
  return res.available;
}

export async function currentSession(): Promise<Session | null> {
  try {
    const body = await request<{ session: Session }>("/api/session");
    return body.session;
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      return null;
    }
    throw e;
  }
}

// Slice 05: the socket re-opens after the cookie changes so `isMine` and
// presence follow the new session.
export async function logout(): Promise<void> {
  await request("/api/session", { method: "DELETE" });
}

export async function getAccount(): Promise<Account> {
  const body = await request<{ account: Account }>("/api/account");
  return body.account;
}

export async function withdraw(amountCents: number): Promise<Account> {
  const body = await request<{ account: Account }>("/api/transactions/withdraw", {
    method: "POST",
    body: JSON.stringify({ amountCents }),
  });
  return body.account;
}

export async function deposit(amountCents: number): Promise<Account> {
  const body = await request<{ account: Account }>("/api/transactions/deposit", {
    method: "POST",
    body: JSON.stringify({ amountCents }),
  });
  return body.account;
}

// Slice 07: transaction lock. The server wraps payloads: { lock: {...} }.
export async function getLock(): Promise<LockState> {
  const body = await request<{ lock: LockState }>("/api/lock");
  return body.lock;
}

export async function acquireLock(): Promise<LockState> {
  const body = await request<{ lock: LockState }>("/api/lock", { method: "POST" });
  return body.lock;
}

export async function renewLock(): Promise<LockState> {
  const body = await request<{ lock: LockState }>("/api/lock/renew", { method: "POST" });
  return body.lock;
}

export async function releaseLock(cancelled?: "withdraw" | "deposit"): Promise<void> {
  const query = cancelled ? `?cancelled=${cancelled}` : "";
  await request(`/api/lock${query}`, { method: "DELETE" });
}

export async function getActivity(): Promise<ActivityEntry[]> {
  const body = await request<{ entries: ActivityEntry[] }>("/api/activity");
  return body.entries;
}

export async function askAssistant(message: string): Promise<{ reply: string; evidence: ActivityEntry[] }> {
  const body = await request<{ reply: string; evidence: ActivityEntry[] }>("/api/assistant/chat", {
    method: "POST",
    body: JSON.stringify({ message }),
  });
  return { reply: body.reply, evidence: body.evidence };
}
