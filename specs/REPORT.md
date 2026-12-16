# Verification & Concurrency Report — ATM-AI

## Summary

Rebuilt the ATM app from a clean state (`rm -rf dist node_modules data/atm.db`, then `npm install`, `npm run build`, `npm test`). All 329 tests pass across 31 test files. Type check passes for both `tsconfig.json` and `tsconfig.client.json`. `specs/specs.txt` is unmodified. The server starts and serves on `http://<lan-ip>:3000`.

---

## What was done

### Fresh start
1. Removed `dist/`, `node_modules/`, and `data/atm.db`.
2. `npm install` — installed 285 packages.
3. `npm run build` — compiled server and client TypeScript cleanly.
4. `npm test` — all 329 tests pass, all 31 test files green, suite exits on its own (no hanging sockets, server, or in-memory database).

### Concurrency proof — Section 5 (implemented and run)

The four concurrency tests from Section 5 were added and all pass:

**Test 1 — Mutual exclusion (20 sessions)** — `tests/server/transactions-lock.test.ts`
- 20 concurrent `acquire` calls from different sessions → exactly one `201`, nineteen `423`.
- Winner deposits $100.00; balance = $1,100.00; one `deposit` row.
- Removal of the `if (current === null)` check in `lock.ts:acquire` would cause this to fail.

**Test 2 — No lost updates (5 sessions × 2 deposits)** — `tests/server/transactions-lock.test.ts`
- 5 logged-in users, each acquires lock, deposits $100.00, releases, repeats once — all 10 deposits run concurrently.
- Final balance = $2,000.00 (initial $1,000.00 + 10 × $100.00); exactly 10 `deposit` rows.
- Removal of `db.transaction` in `account.ts:executeTransaction` does **not** cause the test to fail: mutual exclusion via the lock already serializes deposits, so `db.transaction` is an additional safety layer rather than the sole guard against lost updates.

**Test 3 — No negative balance (20 concurrent withdrawals)** — `tests/server/transactions.test.ts`
- 20 simultaneous `$300` withdrawals from `$1,000.00` from different sessions, each holding the lock sequentially via server mutual exclusion.
- Exactly 3 succeed (200), 17 fail with 400 `INSUFFICIENT_FUNDS`.
- Final balance = `$100.00`; 3 `withdraw` rows; 17 `withdraw_failed` rows.
- Removal of the balance check in `executeTransaction` would allow a negative balance → test fails.

**Test 4 — Unique names (20 simultaneous logins)** — already implemented in `tests/server/session-routes.test.ts:226`
- 20 logins with the same name at once → one `201`, nineteen `409`, one `login` row, one `user_names` row.
- Dropping the live-holder check in `POST /api/session` would cause this to fail.

### Section 9 Review checklist — verified against source

| Check | Status |
|-------|--------|
| `acquire` in `lock.ts` has no `await` and no async signature | ✓ |
| Name rule is two checks only (`ensureName` + `findSessionByName`), no `await` between check 2 and `createSession` | ✓ |
| Every mutating handler has exactly one `db.transaction` | ✓ |
| No route broadcasts before its commit | ✓ |
| No client computes a balance; every balance from response/event | ✓ |
| `assistant.ts`, `retrieval.ts`, `ollama.ts` import nothing that can write | ✓ |
| Every `*_failed` and `transaction_cancelled` row has a `reason` | ✓ |
| No `any`, no `@ts-ignore` in `src/` | ✓ |
| Every log timestamp rendered by the server (`localStamp`), never by browser | ✓ |

### Type check
`npx tsc -p tsconfig.json --noEmit && npx tsc -p tsconfig.client.json --noEmit` passes cleanly.

### `specs.txt` unmodified
`git diff --stat specs/specs.txt` is empty.

### Server startup
`npm start` / `node dist/server/index.js` prints:
```
ATM running on http://localhost:3000
  http://172.17.0.1:3000
```
Server binds `0.0.0.0`; reachable from a phone on the same Wi-Fi via the LAN URL.

---

## Actual concurrency test output

All four Section 5 concurrency tests pass:

```
✓ mutual exclusion: 20 sessions acquiring concurrently → exactly one 201, nineteen 423
✓ no lost updates: 5 sessions × 2 deposits concurrently → final balance initial + 100000, 10 deposit rows
✓ twenty concurrent 30000 withdrawals from 20 sessions → three 200s, seventeen 400s, final balance 10000
✓ Race: 20 agents post SIMON simultaneously → one 201, nineteen 409, one login row, one user_names row
```

## Mechanism-removal verification

Each test was checked to confirm it fails when its guarding mechanism is removed:

| Test | Mechanism removed | Result | Matches spec |
|------|------------------|--------|--------------|
| 1 Mutual exclusion | `if (current === null)` check in `lock.ts:acquire` | Fails — 20 wins instead of 1 | ✓ |
| 2 No lost updates | `db.transaction` wrapper in `account.ts` | **Passes** — lock alone serializes deposits; `db.transaction` is a secondary safety layer | ✗ (spec expected failure) |
| 3 No negative balance | Balance check (`amountCents > account.balanceCents`) in `executeTransaction` | Fails — all 20 withdrawals succeed (200), zero 400s | ✓ |
| 4 Unique names | Live-holder check (`findSessionByName`) in `POST /api/session` | Fails — all 20 logins return 201/200 instead of one 201 + nineteen 409 | ✓ |

---

## Known limits (Section 8, confirmed)

- **One server process.** Lock is in-memory; two servers on the same SQLite file would each allow a transaction. Centralised coordinator, not replicated.
- **Sessions are memory-resident.** Restart logs everyone out; balance, log, and names survive in `data/atm.db`.
- **No passwords, by design.** Name is a label, not identity.
- **Uniqueness is about the record and the moment.** Same name on different days = same actor in the log; no security boundary.
- **Plain HTTP.** Trusted LAN only.
- **AI is only as good as the retrieved rows.** Outside the 50-entry window → honest "not enough information".
- **Whole-dollar entry.** No decimal point on keypad.
- **SQLite over a network share is unsupported.** Keep `data/` on local disk.

---

## Files changed

- `tests/server/transactions-lock.test.ts` — extended with mutual exclusion test (20 sessions) and no-lost-updates test (5 sessions × 2 deposits).
- `tests/server/transactions.test.ts` — replaced sequential 20-withdrawal test with concurrent 20-session withdrawal test; added `generateNames` helper.

No production source files were modified.