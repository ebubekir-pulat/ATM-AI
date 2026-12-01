# Beads

Issues deferred from a slice to be handled in a later spec.

## Open

(None)

## Resolved

### Broadcast-before-response ordering in transaction routes

- **Status:** resolved
- **Filed from:** slice 06 (deposit and withdraw)
- **Area:** `src/server/http/routes/transactions.ts`

**Resolution.** All `broadcast*` calls in `transactionHandler` (`broadcastAccount`, `broadcastActivity` on both success and failure paths, and `broadcastLockState` in `finally`) are wrapped in `try/catch` that logs the error via `console.error` and does not rethrow. The ordering (broadcast first, then `res.json`) is preserved. A comment at the top of the file documents the contract: *"Broadcasts are best-effort; the HTTP response is the source of truth."*

A committed transaction now returns `200` even if a broadcast throws. Three tests verify this: post-commit broadcast failure, post-response lock-state broadcast failure, and failure-path broadcast failure.

### Pre-login tabs are invisible to socket presence

- **Status:** resolved
- **Filed from:** slice 07 (plan review)
- **Area:** `src/client/main.ts`, `src/client/realtime.ts`

**Resolution.** Option 1 from the plan was implemented. `realtime.ts` creates a `BroadcastChannel("atm-session")`, listens for `session-changed` messages and calls `refreshSession()` (which disconnects and re-opens the socket so the handshake picks up the session cookie). `main.ts` calls `broadcastSessionChanged()` after `handleLoginEnter()` succeeds and after `handleSignOut()` succeeds, so every tab of the same session re-handshakes with the cookie. Socket presence now counts all tabs of a session; closing one tab no longer wrongly releases the lock while another tab is still open.

One test verifies cross-tab delivery of `session-changed` on the `atm-session` channel.