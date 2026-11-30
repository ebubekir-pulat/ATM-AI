# Beads

Issues deferred from a slice to be handled in a later spec.

## Open

### Broadcast-before-response ordering in transaction routes

- **Status:** open
- **Filed from:** slice 06 (deposit and withdraw)
- **Area:** `src/server/http/routes/transactions.ts`

**Context.** In slice 06 the transaction routes broadcast `account`/`activity` and *then* send the HTTP response (`res.json`), so peers are notified before the initiating client's request completes:

```ts
broadcastAccount(result.account);
broadcastActivity(result.entry);
res.json({ account: result.account });
```

**Problem.** If a broadcast throws, Express returns `500` even though the transaction already committed, so the caller sees an error for money that did move. The alternative (respond, then broadcast) is worse: a throw after `res.json` is silent to peers and cannot be reported. Socket.IO `emit` is synchronous and does not throw in practice, so the window is theoretical, but the contract is untested and unspecified.

**Options.**

1. Make broadcasts explicitly non-throwing: wrap each `broadcast*` call in `try/catch` and log, so a failure never turns a committed transaction into an HTTP error.
2. Define a documented ordering contract in a later spec (e.g. "broadcasts are best-effort; the response reflects the committed state") and add a test that spies on the realtime module to assert call order relative to `res.json`.
3. Move broadcasts out of the request path entirely (e.g. an async post-commit hook), so the response is always the source of truth for the caller and broadcasts cannot affect status.

**Recommendation.** Option 2 for the spec (document the contract), plus option 1 as a defensive guard. Revisit in slice 07 if lock broadcasts hit the same path.

### Pre-login tabs are invisible to socket presence

- **Status:** open
- **Filed from:** slice 07 (plan review)
- **Area:** `src/client/main.ts`, `src/client/realtime.ts`, `src/server/realtime.ts`

**Context.** A socket's session is resolved only from the cookie during the Socket.IO handshake (`realtime.ts` `connection` handler). After login, `handleLoginEnter()` calls `refreshSession()` only in the tab that signed in, so any tab opened beforehand keeps an anonymous socket: its `socket.data.sessionId` is `null` and it is not in `socketsBySession`, even though the shared session cookie means its HTTP requests act as that session.

**Problem.** Closing the logged-in tab drives the counted socket set to zero and releases the lock immediately, although another tab of the same session is still open. The stale tab also keeps `isMine: false` and never re-fetches the lock as the session. The slice 07 realtime tests connect both sockets after login, so they pass while the guarantee ("closing one tab keeps the lock; closing the last frees it") is false for this case.

**Options.**

1. Signal session changes across tabs with `BroadcastChannel` (or a `storage` event) and call `refreshSession()` in every tab after login/logout, so every socket handshakes with the cookie.
2. Re-resolve the session server-side for already-connected sockets (e.g. a `session:refresh` client message, or re-reading the cookie on HTTP activity) and update `socket.data` / `socketsBySession`; more moving parts because sockets are connection-scoped.
3. Document the limitation: presence counts only sockets bound at handshake, so a pre-login tab is not counted.

**Recommendation.** Option 1 — a few lines, no dependency, and it keeps presence truthful. If cross-tab sessions are out of scope, take option 3 and state it in spec 07 §5.