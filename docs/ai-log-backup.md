# AI log

Every time you give an AI tool a significant prompt, add an entry. Three lines each.
"Nothing was wrong" is allowed, but it is rarely true. Your instructor will read this.

## Build 2

### Prompt 1: Build 2 prompt (docs/build-2.md)

- **What I asked:** Implement stable merge sort, event publishing, public event summaries, event searching, filtering and sorting. Add automated tests covering the Build 2 acceptance criteria, including validation errors and protection against modifying the original event list.
- **What came back:** `src/domain/sorting.js`, updates to `src/domain/inventory.js`, `src/domain/eventSearch.js`, and tests in `test/sorting.test.js` and `test/eventSearch.test.js`.
- **What was wrong (or "nothing"):** The S04 acceptance criteria remained a placeholder in `docs/build-2.md`. The Build 2 domain implementation did not provide an unpublish function. The tests also lacked explicit coverage for price filtering when events have no ticket tiers and for ensuring that filtering does not mutate the original list.

### Prompt 2:
- **What I asked:**
- **What came back:**
- **What was wrong (or "nothing"):**

## Build 3

### Prompt 1: Build 3 prompt (docs/build-3.md)
- **What I asked:** Add the architecture diagrams, booking state machine, Node HTTP router/server, configuration, startup script, and tests.
- **What came back:** A layered architecture document, explicit booking transitions, static-file HTTP server, `/health` route, startup configuration, and `node:test` coverage.
- **What was wrong (or "nothing"):** The first server draft relied on an implicit response/request property for HEAD handling and had redundant error-status logic; both were simplified. Added a regression test proving static requests cannot escape `public/`.

## Build 4

### Prompt 1: Build 4 prompt (docs/build-4.md)
- **What I asked:** The Build 4 prompt: an in-memory repository, event and booking services, a mock payment gateway, the API routes, `docs/api-examples.md` and API tests that start the real server.
- **What came back:** `src/repositories/memory.js`, `src/services/eventService.js`, `src/services/bookingService.js`, `src/lib/mockPaymentGateway.js`, `src/http/routes.js`, wiring in `src/server.js`, an error-code-to-status map in `src/http/app.js`, `docs/api-examples.md` and `test/api.test.js`.
- **What was wrong (or "nothing"):** In the Build 3 code, every DomainError came back as 400, so `SOLD_OUT` and `NOT_FOUND` would have had the wrong status; added one code-to-status map in `app.js`. The validation helpers lived privately inside `inventory.js`, so reusing them meant moving them to `src/domain/validation.js` rather than copying. Known gap left on purpose: two bookings at the same moment can both take the last seat (Build 5). *(My own review: add what you find when you read the code.)*
- **Rules I was unsure about:** whether `venue` is required (kept optional, as in Build 2); whether a stranger paying someone else's booking should get 403 or 404 (chose 403 `FORBIDDEN`); added `unpublish`, `GET /api/events/:id` and `GET /api/bookings/:reference`, which the prompt did not list but S04 and the curl examples need.

## Build 5

### Prompt 1: move to SQLite and reproduce the problem (docs/build-5.md)
- **What I asked:** `src/db/schema.sql` and `src/db/connection.js` on `node:sqlite`, a SQLite repository with the same methods as `memory.js`, `scripts/seed.js`, and `scripts/oversell-demo.js` firing 50 bookings at the last seat with `Promise.all`.
- **What came back:** The schema (users, events, ticket_tiers, bookings with PRIMARY KEY, FOREIGN KEY, UNIQUE and CHECK, including `CHECK (sold >= 0 AND sold <= capacity)`), `src/repositories/sqlite.js` with prepared `?` statements, the seed and oversell scripts, and `seed`/`oversell` in `package.json`.
- **What was wrong (or "nothing"):** The CHECK on `sold` did **not** catch the bug: every racing request saved `sold = 9 + 1 = 10`, so the column looked right while 50 bookings existed for 1 seat (a lost update). The demo had to count rows in `bookings`, not just read `sold`. SQLite also ignores FOREIGN KEY unless `PRAGMA foreign_keys = ON` is set on every connection. There is no signup yet, so bookings would fail their FOREIGN KEY on `users`; the repository inserts a bare user row the first time an id is seen (`INSERT OR IGNORE`).
- **Rules I was unsure about:** whether `users` should exist before Build 7 (kept it, with name, email and role empty for now).

### Prompt 2: fix it
- **What I asked:** Reserve seats with one atomic UPDATE and use the changed-row count; add `test/oversell.test.js`; show the demo before and after.
- **What came back:** `reserveSeats` and `releaseSeats` in both repositories, `bookingService.book` using `reserveSeats` instead of read-check-write, `cancel` using `releaseSeats`, and the oversell test. Demo before: 50 succeeded, 59 bookings for 10 seats. After: 1 succeeded, 49 `SOLD_OUT`, 10 bookings for 10 seats.
- **Why a lock variable or a second check does not work:** A second check reads the same stale number, because every request can read before any of them writes; checking twice only makes the gap smaller, not gone. A lock variable lives in one Node process, so a second server process (or a script writing to the same database) never sees it, and a forgotten unlock after an error blocks every later booking.
- **What was wrong (or "nothing"):** If saving the booking failed after the seat was taken, the seat stayed taken forever; added a `releaseSeats` in a `catch`. I checked that the test fails without the fix by putting the Build 4 lines back: all 4 oversell tests failed, then passed again with the fix. Known gap for Build 8: two cancel requests at the same moment could both pass the status check (refunds must release seats exactly once).

## Backend Integration — 3 December 2026

### Prompt 1: Investigate and correct SQLite database connection cleanup

- **What I asked:** Investigate why the SQLite persistence test failed with `EBUSY` when deleting its temporary database directory. Identify the cause and correct it.
- **What came back:** The investigation identified that Node.js v22.13.0 `DatabaseSync` does not expose an `isOpen` property. The repository's `close()` method was checking this nonexistent property instead of closing the connection directly.
- **What was wrong (or "nothing"):** The original `close()` implementation never closed the database connection. This prevented Windows from deleting the temporary database directory. Replacing the conditional check with `db.close()` corrected the problem. Verification produced 8 passing tests and 0 failures.

### Prompt 2: Backend Integration — Build 7 Review

- **What I asked:** Review the existing user stories, API examples, SQLite schema, configuration, domain errors, HTTP routes and booking service to establish the changes needed for authentication and authorization.
- **What came back:** Identified the existing ownership checks, three-role database constraint, current `x-user-id` identity mechanism, missing password storage and authentication services, and the need for a safe database migration.
- **What was wrong (or "nothing"):** The existing API trusts the `x-user-id` header, which does not establish identity securely. The Build 7 prompt also conflicts with S13 and the API examples on whether unauthorized booking access returns `NOT_FOUND` or `FORBIDDEN`. Public selection of privileged roles also needs to be reconciled with the team's account-management decisions.