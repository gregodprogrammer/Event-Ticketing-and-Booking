# AI log

Every time you give an AI tool a significant prompt, add an entry. Three lines each.

"Nothing was wrong" is allowed, but it is rarely true. Your instructor will read this.

## Build 2

### Prompt 1: Build 2 prompt (docs/build-2.md)

- **What I asked:** Implement stable merge sort, event publishing, public event summaries, event searching, filtering and sorting. Add automated tests covering the Build 2 acceptance criteria, including validation errors and protection against modifying the original event list.
- **What came back:** `src/domain/sorting.js`, updates to `src/domain/inventory.js`, `src/domain/eventSearch.js`, and tests in `test/sorting.test.js` and `test/eventSearch.test.js`.
- **What was wrong (or "nothing"):** The S04 acceptance criteria remained a placeholder in `docs/build-2.md`. The Build 2 domain implementation did not provide an unpublish function. The tests also lacked explicit coverage for price filtering when events have no ticket tiers and for ensuring that filtering does not mutate the original list.

## Build 3

### Prompt 1: Build 3 prompt (docs/build-3.md)

- **What I asked:** Add the architecture diagrams, booking state machine, Node HTTP router/server, configuration, startup script and tests.
- **What came back:** A layered architecture document, explicit booking transitions, static-file HTTP server, `/health` route, startup configuration and `node:test` coverage.
- **What was wrong (or "nothing"):** The first server draft relied on an implicit response/request property for HEAD handling and had redundant error-status logic; both were simplified. A regression test was added to prove static requests cannot escape `public/`.

## Build 4

### Prompt 1: Build 4 prompt (docs/build-4.md)

- **What I asked:** Implement the Build 4 requirements: an in-memory repository, event and booking services, a mock payment gateway, API routes, `docs/api-examples.md` and API tests that start the real server.
- **What came back:** `src/repositories/memory.js`, `src/services/eventService.js`, `src/services/bookingService.js`, `src/lib/mockPaymentGateway.js`, `src/http/routes.js`, wiring in `src/server.js`, an error-code-to-status map in `src/http/app.js`, `docs/api-examples.md` and `test/api.test.js`.
- **What was wrong (or "nothing"):** The in-memory repository does not persist data after a server restart. The event and booking services rely on the `x-user-id` header, which does not securely establish user identity. The booking service also lacked a booking-list operation, and simultaneous cancellations could potentially release the same seats twice. The persistence limitation was addressed in Build 5, while authentication and authorization were identified for Build 7 and the cancellation issue for Build 8.

## Build 5

### Prompt 1: Move to SQLite and reproduce the problem (docs/build-5.md)

- **What I asked:** Implement `src/db/schema.sql` and `src/db/connection.js` using `node:sqlite`, a SQLite repository with the same methods as `memory.js`, `scripts/seed.js`, and `scripts/oversell-demo.js` firing 50 bookings at the last seat with `Promise.all`.
- **What came back:** The schema containing users, events, ticket tiers and bookings with PRIMARY KEY, FOREIGN KEY, UNIQUE and CHECK constraints, including `CHECK (sold >= 0 AND sold <= capacity)`. Also created `src/repositories/sqlite.js` with prepared `?` statements, the seed and oversell scripts, and `seed`/`oversell` scripts in `package.json`.
- **What was wrong (or "nothing"):** The CHECK constraint on `sold` did not catch the overselling bug: racing requests could all read 9 and save 10, while 50 bookings existed for 1 seat. The demo therefore had to count booking rows, not just read `sold`. SQLite foreign-key enforcement also required `PRAGMA foreign_keys = ON` on every connection. Since signup was not implemented yet, the repository inserted a bare user row the first time an ID was seen using `INSERT OR IGNORE`.

### Prompt 2: Fix the overselling problem

- **What I asked:** Reserve seats with one atomic UPDATE and use the changed-row count; add `test/oversell.test.js`; show the demo before and after the correction.
- **What came back:** `reserveSeats` and `releaseSeats` in both repositories, `bookingService.book` using `reserveSeats` instead of read-check-write, `cancel` using `releaseSeats`, and the oversell test. Demo before: 50 succeeded, 59 bookings for 10 seats. After: 1 succeeded, 49 `SOLD_OUT`, 10 bookings for 10 seats.
- **What was wrong (or "nothing"):** The original implementation allowed concurrent requests to read the same stale seat count. A second check would not solve the race, and a process-level lock would not protect against other server processes. Also, if saving the booking failed after reserving seats, the seats remained taken. This was corrected by releasing the seats in a `catch` block. The test was checked against the original implementation, where all four oversell tests failed, and passed again after the correction. A cancellation race was identified as a remaining Build 8 concern.

## Backend Integration — 3 December 2026

### Prompt 1: Investigate and correct SQLite database connection cleanup

- **What I asked:** Investigate why the SQLite persistence test failed with `EBUSY` when deleting its temporary database directory. Identify the cause and correct it.
- **What came back:** The investigation identified that Node.js v22.13.0 `DatabaseSync` does not expose an `isOpen` property. The repository's `close()` method was checking this nonexistent property instead of closing the connection directly.
- **What was wrong (or "nothing"):** The original `close()` implementation never closed the database connection. This prevented Windows from deleting the temporary database directory. Replacing the conditional check with `db.close()` corrected the problem. Verification produced 8 passing tests and 0 failures.

### Prompt 2: Backend Integration — Build 7 Review

- **What I asked:** Review the existing user stories, API examples, SQLite schema, configuration, domain errors, HTTP routes and booking service to establish the changes needed for authentication and authorization.
- **What came back:** Identified the existing ownership checks, three-role database constraint, current `x-user-id` identity mechanism, missing password storage and authentication services, and the need for a safe database migration.
- **What was wrong (or "nothing"):** The existing API trusts the `x-user-id` header, which does not establish identity securely. The Build 7 prompt also conflicts with S13 and the API examples on whether unauthorized booking access returns `NOT_FOUND` or `FORBIDDEN`. Public selection of privileged roles also needs to be reconciled with the team's account-management decisions.

## Build 7 — Prompt 2: Database User Persistence

**Date:** 3 December 2026

**What I asked Copilot:** Inspect the existing database schema, connection, SQLite repository, memory repository and tests. Implement registered-user persistence, safe migration of `password_hash`, duplicate-email handling and matching repository methods without breaking existing placeholder-user behaviour.

**What Copilot produced:** Added user creation and lookup methods to both repositories, added the password-hash column and an idempotent migration, and created `test/userRepository.test.js`.

**What was wrong or missing:** The full test suite still reports two HTTP static-file failures because the expected frontend `public/` directory is absent. The complete edited source files still require independent review.

**What changed:** Database user persistence was implemented while preserving the existing event and booking records and the legacy placeholder-user mechanism.

**Verification reported by Copilot:** 9 user repository tests passed; 8 SQLite repository tests passed; full suite reported 154 passed and 2 failed.

**Outstanding:** Independently inspect the edited source files and confirm the two static-file failures remain outside backend scope.

### Build 7 — Task 2 Correction and Review

**Purpose:** Correct duplicate user-ID handling so the memory and SQLite repositories enforce consistent behavior.

**AI implementation:** Copilot inspected the existing DomainError convention and both repository implementations. It added duplicate-ID detection to the memory repository and mapped SQLite primary-key constraint errors to `USER_ID_TAKEN`.

**Validation:** Added regression tests covering duplicate registered-user IDs and placeholder-user IDs. Existing duplicate-email behavior remains unchanged.

**Test results:**
- `node --test test/userRepository.test.js`: 11 passed.
- `node --test test/sqliteRepository.test.js`: 8 passed.
- `npm test`: 156 passed, 2 failed due to missing frontend static files.

**Review outcome:** Reviewed the final `createUser()` implementations, duplicate-ID tests, and DomainError definition. Approved Task 2.

### Build 7 — Task 3: JWT Implementation

**AI tool:** GitHub Copilot.

**Objective:** Implement standalone JWT creation and verification without external packages.

**Prompt scope:** Create `src/lib/token.js` and `test/token.test.js`; use Node.js built-in crypto; implement HS256 signing, Base64URL encoding, signature verification, expiry validation, required claims and consistent authentication errors.

**Implementation review:** Reviewed complete token utility, automated tests and database role definitions. Confirmed the implementation uses HS256, timing-safe signature comparison, expiry validation and the established project roles.

**Testing:** `node --test test/token.test.js` — 12 passed, 0 failed.

**Outcome:** Approved. Task 3 complete.

### Build 7 — Task 4: Authentication Services and Routes

**Purpose:** Implement secure attendee registration and login.

**AI tool:** GitHub Copilot

**Significant implementation work:**
- Generated the authentication service using existing password and JWT utilities.
- Integrated registration and login routes into the existing HTTP application.
- Updated server dependency wiring.
- Added authentication service and route tests.
- Updated OpenAPI documentation.
- Corrected the login error code after comparing implementation against `docs/build-7.md`.

**Specification correction:**
The initial implementation returned `UNAUTHENTICATED` for invalid login credentials. Review of S01 established that the required code is `INVALID_CREDENTIALS`. Copilot corrected the service, HTTP mapping, tests and OpenAPI documentation.

**Review findings:**
- Public registration cannot create Organizer or Staff accounts.
- Passwords are hashed before storage.
- Authentication responses exclude password hashes.
- Login failures use the same generic message.
- Protected-request authentication remains a separate outstanding task.

**Verification:** Copilot reported 10/10 focused authentication tests passing and 178/180 full-suite tests passing. Two failures remained associated with missing frontend static files.

**Human review decision:** Task 4 approved after read-only source inspection and comparison against S01.

**Learning outcome:** Authentication services, password security, JWT integration, HTTP error mapping, API documentation and automated authentication testing.

## AI Development Log – Build 7, Task 5

**AI tool:** GitHub Copilot

**Task:** Implement Authentication and Authorization Guards.

**Objective:** Create reusable HTTP handler wrappers for Bearer JWT authentication and explicit role-based authorization without changing the existing router or application routes.

**Implementation produced:**
- `src/http/guards.js`
- `test/authGuards.test.js`

**Review:** The reported implementation reuses the existing JWT verification utility, derives identity and role from verified claims, supports explicit role allowlists, and rejects unauthorized requests before invoking protected handlers.

**Testing evidence reported:**
- Focused tests: 19/19 passed.
- Full suite: 197/199 passed.
- Two outstanding failures are the previously identified frontend static-file tests.

**Human review decision:** Approved for Task 5, subject to source-level inspection during the next integration review.

**Learning outcome:** Authentication establishes the identity of a request, while authorization determines whether that authenticated identity may perform a particular action. These concerns are handled at the HTTP boundary without moving business ownership rules out of the services.

## AI Development Log – Build 7, Task 6

**AI tool:** GitHub Copilot

**Task:** Integrate Bearer authentication and role guards with the existing API routes.

**Implementation produced:** Added optional authentication for event details, injected guards through the existing server composition, replaced active route identity reads from `x-user-id` with verified JWT principals, and documented Bearer security and endpoint policies. Existing service ownership checks were retained; draft visibility now also requires the Organizer role.

**Verification:** Focused tests passed 124/124. The full suite passed 213/215; the two remaining failures are the known static-file tests requiring the absent `public/` frontend directory. The regenerated OpenAPI JSON was verified against its source.

**Human review decision:** Task 6 implementation authorized and completed within the approved file scope.

**Learning outcome:** Authentication establishes a verified principal at the HTTP boundary. Role checks control which route handlers can run, while ownership and draft visibility rules continue to be enforced by the relevant service.

### Build 7 — Task 6: Replace x-user-id with Bearer Authentication

**AI tool:** GitHub Copilot

**Task objective:** Replace client-supplied `x-user-id` identity with verified JWT Bearer authentication across protected API routes, while enforcing role-based access and preserving public event discovery.

**Prompt summary:** Implement Task 6 using the existing authentication guards and service architecture. Protect Organizer event-management routes and Attendee booking routes with role-specific authorization. Add optional authentication for event details so published events remain public while unpublished events are visible only to their owning Organizer. Update route wiring, OpenAPI documentation, integration tests, API examples and generated OpenAPI JSON. Preserve service-level ownership checks and do not introduce unrelated functionality.

**Implementation produced:**
- Updated `src/http/guards.js` with optional authentication support.
- Updated `src/http/routes.js` to enforce Organizer and Attendee roles.
- Updated `src/server.js` to inject authentication guards.
- Updated `src/services/eventService.js` to enforce Organizer ownership for draft-event access.
- Updated OpenAPI source and generated documentation.
- Updated API integration tests and API examples.

**Human review and corrections:** A read-only source audit was performed after implementation. It confirmed that protected routes use verified JWT identity, forged `x-user-id` values cannot override the token subject, role restrictions are enforced, and ownership checks are preserved.

**Test evidence reported by Copilot:**
- Focused tests: 124 passed, 0 failed.
- Full test suite: 213 passed, 2 failed.
- The two failures concern missing frontend static files and were identified as outside the backend scope.

**Audit observations:**
- Add an end-to-end expired-token test for the optional event-detail route.
- Add individual role-denial integration tests for booking retrieval, payment and cancellation.

**Outcome:** Task 6 approved after source audit. No Git staging, commits or pushes were performed.

**Reflection:** Authentication now establishes identity through signed tokens rather than trusting a user ID supplied in request headers. Authorization is enforced separately through role restrictions and service-level ownership checks.

## Build 7 — Task 7, Step 2: AI-Assisted Repository Implementation

**Date:** 4 December 2026  
**AI tool:** GitHub Copilot  
**Status:** Completed and approved

### Prompt 1 — Repository implementation
Copilot was instructed to inspect the existing repository, schema, database connection, domain errors, ID utilities, and repository tests before implementing the Staff repository functionality.

The authorized scope was limited to:
- `src/repositories/sqlite.js`
- `src/repositories/memory.js`
- `test/userRepository.test.js`
- `test/sqliteRepository.test.js`

Copilot implemented Staff ownership and status persistence, creator-scoped Staff listing, account status updates, invitation persistence and replacement, atomic invitation activation, and event assignment operations.

### Prompt 2 — Read-only implementation audit
Copilot was instructed to inspect the implementation without modifying files or running tests.

The audit identified a defect in SQLite invitation replacement: the implementation deleted outstanding unused invitations before checking whether the replacement token hash already existed.

This could allow the same invitation hash to be reused for the same Staff account.

### Prompt 3 — Defect correction
Copilot was instructed to:
- Check for duplicate invitation hashes before deleting existing unused invitations.
- Perform the check inside the SQLite transaction.
- Raise `INVITATION_TOKEN_TAKEN` on duplicate hashes.
- Preserve the original invitation when a duplicate attempt is rejected.
- Add a shared regression test covering same-account hash reuse.
- Keep the correction within the authorized repository and test files.

The correction was implemented in `src/repositories/sqlite.js`, with the regression test added to `test/userRepository.test.js`.

### Verification
Copilot reported:
- Initial focused repository tests: 38 passed, 0 failed.
- Corrected focused repository tests: 38 passed, 0 failed.
- Corrected full test suite: 232 passed, 2 failed out of 234 tests.

The two remaining failures were the known frontend static-file tests caused by missing public frontend files.

### Human review and decision
The implementation was reviewed against the repository contract. The first audit identified a genuine defect, which was corrected and retested.

The corrected implementation was subsequently approved.

### AI contribution assessment
Copilot implemented the repository changes and tests. The architectural decisions, scope restrictions, review requirements, defect identification, and approval remained subject to project review.

No Git staging, commit, or push was performed.

### Build 7 — Task 7, Step 3C: AI-Assisted Organizer Provisioning

**AI tool:** GitHub Copilot Free, with ChatGPT architectural review.

**Objective:** Implement a controlled development-only Organizer account provisioning mechanism.

**AI-assisted implementation:**
GitHub Copilot inspected the existing configuration, database connection, SQLite repository, password utility, ID utility, authentication service and user repository tests before implementation.

It created the Organizer provisioning script, npm command and focused tests.

**Human/architectural review:**
ChatGPT reviewed the implementation requirements and security boundaries. A subsequent read-only audit identified a database connection cleanup gap: repository construction occurred before the cleanup `try/finally` block.

GitHub Copilot corrected the implementation by explicitly opening the database connection and ensuring the correct connection owner closes it on every applicable path.

A regression test was added to verify connection closure when repository construction fails.

**Verification reported by Copilot:**
- Focused tests: 30 passed.
- Full test suite: 237 passed, 2 failed.
- The two failures concern the known missing frontend static assets.

**AI contribution:** Code inspection, implementation, test creation and correction.

**Human oversight:** Scope definition, security requirements, architectural decisions, audit review and approval.

**Outcome:** Step 3C approved. No Git staging, commits or pushes were performed as part of this task.

### Build 7 — Task 7, Step 3D: AI-Assisted Repository Implementation and Audit

**AI tool:** GitHub Copilot (implementation and reported test execution); ChatGPT (implementation planning, review and audit guidance).

**Objective**
Implement an atomic repository operation for creating a pending Staff account and its invitation, consistently across SQLite and in-memory persistence.

**AI-assisted implementation**
Copilot implemented `createStaffWithInvitation` in both repositories and added shared and SQLite-specific tests.

The implementation validates Staff and invitation inputs, checks the creator's Organizer role, enforces uniqueness, creates the Staff record and invitation, invalidates applicable unused invitations, and returns safe result objects.

**Testing reported by Copilot**
- Focused repository tests: 54 passed, 0 failed.
- Full suite: 253 passed, 2 failed.
- The two failures were the previously identified frontend static-file tests.

**Independent review and audit**
A read-only audit examined transaction ordering, rollback behaviour, memory-repository mutation safety, repository parity, role validation, hash handling, result exposure, test coverage and scope.

The audit found the normal persistence path safe to approve. It documented that the SQLite method owns its transaction and cannot be nested, and that result lookups happen after commit. It also confirmed that the future service must hash invitation tokens before repository persistence.

Additional edge-case tests were identified for final regression testing.

**Outcome**
Step 3D approved with the documented boundaries and follow-up test requirements.

**Human review**
Implementation and test results were reviewed before approval. No Git operations were performed.

### Build 7 — Task 7, Step 3E: AI-Assisted Staff Service Implementation

**AI tools:** GitHub Copilot for implementation and reported test execution; ChatGPT for implementation planning, review and audit guidance.

**Objective**
Implement the business-logic service for Organizer-controlled Staff provisioning and Staff listing.

**Implementation**
Copilot created `staffService.js` and its focused test file. The service validates the persisted active Organizer, validates and normalizes Staff details, generates a secure random invitation token, hashes it with SHA-256, and calls the approved atomic repository method.

The service returns a safe Staff summary and the raw invitation token separately for the trusted calling layer. It also implements Organizer-scoped Staff listing.

**Testing reported by Copilot**
- Focused Staff service tests: 9 passed, 0 failed.
- Full test suite: 262 passed, 2 failed.
- The two failures were the previously known frontend static-file tests.

**Review and audit**
A read-only audit examined Organizer authorization, token generation and hashing, repository integration, expiry, error propagation, safe result projection, listing scope, architecture and test coverage.

The audit found no implementation defect requiring correction and approved Step 3E.

A key integration requirement was recorded: future HTTP routes must pass the authenticated principal's ID to the service, never an Organizer ID supplied by request data.

**Outcome**
Step 3E approved. No Git operations were performed.

### Build 7 — Task 7, Step 3F: Staff Invitation Activation and Authentication Integration

**Date:** 4 December 2026  
**AI Tool:** GitHub Copilot  
**Status:** Completed and approved

**AI-assisted work:**
GitHub Copilot implemented Staff invitation activation in `authService.js` and added corresponding authentication service tests.

The implementation:
1. Accepts an invitation token and password.
2. Hashes the invitation token using SHA-256.
3. Hashes the password using the existing password utility.
4. Calls the repository's atomic activation operation.
5. Handles invalid invitations through a generic error.
6. Returns a safe user object after successful activation.
7. Enforces persisted active-account status during login.

**AI-assisted verification:**
- Focused tests reported: 38 passed.
- Full test suite reported: 268 passed, 2 failed.
- The two failures were the known frontend static-file failures.
- A separate read-only audit reviewed activation, login, registration, repository behavior, and test coverage.

**Human review and approval:**
The implementation and audit findings were reviewed. Step 3F was approved within its stated scope.

**Security observation:**
The audit identified that previously issued JWTs may remain usable after an account is disabled. This issue was not introduced by Step 3F. It requires a separate authentication-guard correction.

**Limitations:**
The audit was static; it did not independently execute tests or migrations. No Git commit was made as part of the audit.

### Build 7 — Task 7, Step 3G: Current Account Status Enforcement

**Date:** 5 December 2026  
**AI Tool:** GitHub Copilot  
**Status:** Completed and approved

**AI-assisted implementation:**
GitHub Copilot inspected and updated the authentication guard implementation to enforce current persisted account status and role.

The implementation required repository injection into the guard construction and corresponding test fixture updates.

**AI-assisted security review:**
An independent read-only audit identified two test coverage gaps:
1. The original tests did not demonstrate a successful request followed by immediate rejection using the same JWT.
2. Repository failure propagation had not been verified through the HTTP response.

**Follow-up work:**
GitHub Copilot added regression tests for:
- Staff active-to-disabled transitions.
- Organizer active-to-disabled transitions.
- Attendee active-to-disabled transitions.
- Reuse of the same unexpired JWT after disablement.
- Sanitized HTTP 500 responses following repository lookup failures.

No additional production code changes were necessary during this follow-up.

**Verification reported by Copilot:**
- Guard tests: 33 passed.
- API and OpenAPI tests: 99 passed.
- Full suite: 280 passed, 2 failed.
- Remaining failures are the previously known frontend static-file tests.

**Human review and approval:**
The implementation and additional tests were reviewed. Step 3G was approved.

**Git status:** No staging, commit, or push was performed.

### Task 7 — Final AI-Assisted Integration, Documentation and Security Review

**Date:** 5 December 2026

**AI tool:** GitHub Copilot in Visual Studio Code

**Purpose:** Complete the final integration and verification activities for Task 7, covering Organizer/Staff provisioning, Staff activation, API documentation and security regression testing.

#### AI-Assisted Activities

**Block A — HTTP Integration Testing**
- Reviewed existing Staff provisioning and activation test coverage.
- Added an HTTP integration test simulating an unexpected Staff-persistence failure.
- Verified that the API returns a sanitized generic internal error.
- Added a regression test confirming that an unapproved Staff listing endpoint is not exposed.
- Reviewed existing memory and SQLite provisioning tests and SQLite-backed activation tests.

**Block B — OpenAPI Documentation**
- Updated the OpenAPI specification for `POST /api/staff`.
- Updated the OpenAPI specification for `POST /api/auth/activate`.
- Documented authentication requirements, request schemas, response schemas and error responses.
- Added contract tests for endpoint documentation and security declarations.
- Verified that sensitive password and invitation hash fields are not exposed in documented response schemas.

**Block C — Security Review**
- Reviewed Organizer authorization and persisted account status checks.
- Reviewed Staff provisioning and invitation-token handling.
- Reviewed atomic Staff activation and invitation reuse protection.
- Reviewed the absence of JWT issuance during Staff activation.
- Reviewed error sanitization and the absence of an unapproved Staff listing endpoint.

#### Files Reported as Changed in Blocks A and B

- `test/api.test.js`
- `src/http/openapi.js`
- `test/openapi.test.js`

No production application files were reported as changed during this consolidated final activity.

#### Verification Report

GitHub Copilot reported the following focused test results:

- API integration: 112 passed.
- Authentication routes: 9 passed.
- Staff service: 9 passed.
- Authentication service: 12 passed.
- Authentication guards: 33 passed.
- User and SQLite repositories: 54 passed.
- OpenAPI: 5 passed.

Full regression result reported by Copilot: 305 tests, 303 passed and 2 failed.

The two failures were reported in `test/httpApp.test.js`, involving static-file requests to `/` and `/docs` returning 404 instead of 200.

#### AI Review Conclusion

The security review reported no production security defect in the reviewed Task 7 implementation.

The work was assessed as conditionally ready because the focused Task 7 tests passed, but the full regression suite still contained two outstanding static-file failures.

#### Human Oversight and Verification Note

GitHub Copilot performed the implementation assistance, code inspection and reported test execution. The reported results were reviewed as part of the development process. The full regression result remains subject to independent verification.

No Git staging, commit or push operations were performed.

### Backend Completion and Submission Readiness Review

**Date:** 5 December 2026  
**AI tool:** Copilot SDK in Visual Studio Code, including a read-only security-review agent.

**What was asked:** Investigate the known static-file failures, audit the actual backend workflows against the requested business requirements, verify runtime startup and smoke-test workflows, run focused and full regressions, and prepare accurate handover documentation without adding unsupported product features.

**What was inspected:** HTTP app/router/server, API routes and OpenAPI, authentication and Staff services, booking service and state machine, memory and SQLite repositories, database schema/initialization, payment mock, Organizer provisioning script, seed/oversell scripts, tests, README, API examples, configuration and project structure.

**What came back / changes made:**
- Confirmed `public/` is absent, explaining the `/` and `/docs` 404 test failures. No placeholder assets were created.
- Tightened `createOrganizerAccount` so Organizer provisioning is permitted only with `NODE_ENV=development`; expanded its tests for production, test and unset environments.
- Regenerated `docs/openapi.json` from the source specification so it includes `POST /api/staff` and `POST /api/auth/activate`.
- Ran a temporary-SQLite runtime smoke flow through health, OpenAPI, public discovery, attendee registration/login, Organizer login, event creation/publication, Staff provisioning/activation/login, booking and mock payment.
- Ran the idempotent seed script twice against a temporary database and ran the oversell demonstration.
- Verified that a zero-price tier still creates a pending booking and requires the mock `tok_success` flow to become paid; no separate free-checkout path exists.

**Security review findings:** The read-only audit found and reproduced two related MEDIUM-severity SQLite booking/inventory races. In `bookingService.cancel()`, two concurrent requests can both read a pending booking, each release its seats, and then each unconditionally update the booking. In `bookingService.pay()`, payment awaits the gateway after reading `pending`; a concurrent cancellation can release seats before the payment handler unconditionally marks the booking `paid`. Reproduced outcomes included `sold=0` while a second booking remained pending, and a paid booking with `sold=0`.

The issue remains unresolved by instruction; no booking/payment production code or schema was changed. A complete correction requires a durable conditional payment claim, atomic booking/inventory transitions, an explicit recovery path for interrupted or declined payments, and a compatible SQLite migration because the current booking status CHECK has no processing state. Holding a database transaction open across an asynchronous provider call is not a safe workaround. Existing safeguards are atomic `reserveSeats`, initial state-transition checks and in-process mock-gateway idempotency by booking reference; none atomically coordinates cancellation with an in-flight payment, and mock idempotency is not durable across process restarts.

The audit also found Staff assignment storage without assignment-management routes/services, and no ticket issuance, QR check-in, refund, connected waitlist, booking-expiry, payment-webhook or real-provider workflow. The existing gateway is a mock. No `.env.example`, CORS configuration or public static assets are present. These gaps are reported rather than represented as implemented.

**Files changed during this activity:**
- `scripts/create-organizer.js`
- `test/createOrganizer.test.js`
- `docs/openapi.json`
- `docs/development-log.md`
- `docs/ai-log.md`

**Verification performed:** Node.js 22.13.0 and npm 10.9.2. Focused suites reported 72 passing authentication/security tests, 59 passing repository/Organizer tests, 40 passing event/domain/inventory tests, and 123 passing HTTP/API/OpenAPI/router/static tests with the two known static-file failures. `npm test` reported 305 total, 303 passed, 2 failed, 0 skipped, exit code 1. Organizer provisioning tests passed 5/5. Runtime smoke and temporary database cleanup completed.

**What remains wrong:** The concurrent cancellation/payment integrity defect was not corrected because its safe resolution crosses payment state, recovery semantics and database migration. The `public/index.html` and `public/docs.html` assets are absent. Staff event assignment enforcement and ticket/QR/check-in workflows are not implemented. Full regression therefore remains non-zero.

**Readiness:** CONDITIONALLY READY only for integrating the implemented API subset. The backend is not production-ready or complete for capstone sign-off until the booking/inventory race is corrected and tested and the stated workflow gaps are addressed.

**Human oversight note:** The AI assistant and security-review agent performed the code inspection and test execution. No independent human verification is claimed. No Git operations were performed.

### Backend Completion, Verification and Handover — Builds 1–7

**Date:** 5 December 2026

**AI tool:** GitHub Copilot in Visual Studio Code, with ChatGPT assisting with planning, review and verification.

#### 1. Objective

Use AI-assisted development to complete and review the backend implementation for the Event Ticketing and Booking Application, while preserving the existing architecture and avoiding unrelated changes.

#### 2. AI-assisted implementation areas

The development work covered:

- Authentication and password hashing.
- JWT creation and verification.
- User roles and persisted account-status enforcement.
- Controlled Organizer provisioning.
- Staff provisioning and invitation activation.
- SQLite repository support and database migration.
- Event management and discovery.
- Booking and inventory reservation.
- Mock payment processing.
- HTTP route integration.
- OpenAPI documentation.
- Automated tests and security review.

#### 3. Final consolidated review activities

GitHub Copilot was instructed to:
- Review Staff provisioning and activation integration tests.
- Add a sanitized HTTP error regression test for Staff persistence failures.
- Confirm that an unapproved Staff listing endpoint was not exposed.
- Document `POST /api/staff` and `POST /api/auth/activate` in OpenAPI.
- Review persisted role and account-status authorization.
- Review invitation-token hashing and one-time activation.
- Run focused test suites and the full regression suite.
- Produce a backend requirements audit and handover report.

#### 4. Reported test verification

Focused tests were reported passing across:
- API integration.
- Authentication routes.
- Staff provisioning.
- Authentication services.
- Authentication guards.
- User and SQLite repositories.
- OpenAPI contracts.

The reported full regression result was 303 passed and 2 failed out of 305 tests.

The two failures concerned missing static assets for `/` and `/docs`. These were traced to the absence of the `public/` directory in the working repository, rather than an incorrect static-file resolver.

#### 5. AI review findings and corrections

The final review identified:
- A MEDIUM-severity booking/payment concurrency race.
- A conditional JWT development-secret fallback risk if production configuration is omitted.
- Missing Build 8 refund, waitlist and expiry functionality.
- Missing Build 9 ticket issuance, QR check-in, security controls and CI.
- Missing Staff event-assignment enforcement through the complete service and HTTP workflow.

The development-only Organizer provisioning restriction was corrected and regression tests were added.

The booking/payment race was not modified during this review because the safe correction requires a durable payment-claim state, atomic booking and inventory transitions, recovery handling and a compatible SQLite migration.

#### 6. Human review and engineering decisions

The implementation and test results were reviewed rather than accepted solely because AI reported completion.

Decisions:
- Preserve the existing modular backend architecture.
- Do not weaken tests to obtain a passing result.
- Do not create placeholder frontend files to conceal missing assets.
- Do not represent mock payment as a real payment-provider integration.
- Do not claim ticket issuance or QR check-in is implemented.
- Keep unresolved concurrency and security limitations visible in the handover report.
- Do not perform Git operations before the team has reviewed the final changes.

#### 7. Next implementation scope

The next development work follows the original capstone specification:

**Build 8**
- Refund policy and mock refunds.
- Safe paid-booking cancellation.
- Persistent FIFO waitlists.
- Limited-time seat offers and acceptance.
- Unpaid booking expiry and maintenance.
- Corresponding API, frontend and tests.

**Build 9**
- Signed QR ticket tokens.
- Ticket issuance and display.
- Staff-only check-in.
- Forged, duplicate, cancelled and refunded ticket rejection.
- Atomic concurrent scan protection.
- Security headers and rate limiting.
- Environment example and security checklist.
- GitHub Actions CI on pushes and pull requests.

**AI assistance limitation:** Test execution results recorded here are Copilot-reported results. They are not represented as independently executed by ChatGPT.
## Build 8 — Complete Backend Implementation

### Prompt 1: Build 8 implementation (`docs/build-8.md`)

- **What I asked:** Implement Build 8 across the existing backend: refund policy, paid-booking cancellation, persistent FIFO waitlists, timed offers, unpaid-booking expiry, maintenance jobs, API contracts and comprehensive tests. Preserve the existing architecture, support both memory and SQLite repositories, and do not commit or push.
- **What came back:** Refund calculation, cancellation and refund recovery, waitlist services and persistence, timed offers, booking expiry, maintenance processing, API/OpenAPI updates and Build 8 tests. Copilot reported 329 passing tests and two failures in the initial full-suite run.
- **What was wrong (or missing):** The initial implementation needed further hardening of waitlist acceptance invariants and maintenance startup/recovery. The two HTTP static-file tests remained failing because `public/index.html` and `public/docs.html` were absent.

### Prompt 2: Build 8 final backend hardening

- **What I asked:** Audit and strengthen waitlist acceptance consistency across SQLite and memory repositories, prevent mismatched or duplicate acceptance, preserve held inventory, make acceptance atomic, and improve maintenance startup, recovery, overlap protection and shutdown. Add regression tests without changing frontend assets or performing Git operations.
- **What came back:** Both repositories received matching acceptance validation; SQLite acceptance remained transactional; additional rollback, invalid-acceptance and maintenance-recovery tests were added. Copilot reported 342 total tests, 340 passed and 2 failed.
- **What was wrong (or missing):** Initial hardening test attempts exposed test-fixture and expiry-boundary issues, which were corrected. Independent verification under Node.js v22.23.5 confirmed 340 passing tests and the same two known missing-frontend-static-file failures.

### Independent verification and review

**Verification performed:** Node.js v22.23.5 and npm 10.9.9 were activated through NVM in WSL. The full `npm test` command was executed independently. Result: 342 tests, 340 passed and 2 failed. `git diff --check` completed without whitespace errors; only line-ending warnings were reported.

**Human/architectural oversight:** The Build 8 scope, repository parity requirements, atomicity expectations, test interpretation and frontend/backend failure classification were reviewed separately from Copilot's implementation report.

**AI contribution:** Copilot performed the implementation, code edits and test creation. ChatGPT supported architecture, review and interpretation of verification evidence.

**Outstanding:** The two static-file failures remain an integration dependency. No claim is made that the full test suite is green or that production readiness has been established.

**Git status:** No commit, push or merge was performed during implementation or independent verification.

### Build 8 — Payment Gateway Exception Recovery

Additional targeted AI-assisted implementation and review:

Problem identified:
- A payment gateway exception could leave a booking in the `paying` state, preventing a normal retry.

Implementation:
- Updated `bookingService.pay()` to catch gateway exceptions.
- Releases the payment claim through `repository.releasePaymentClaim()`.
- Returns the domain error `PAYMENT_UNAVAILABLE`.
- Retains the booking reference as the stable idempotency key for retries.
- Added tests for gateway exceptions followed by successful retry, and for successful gateway charges whose responses are lost.

Verification:
- Focused payment recovery tests: 4 passed.
- Payment API regression tests: 8 passed.
- Build 8 service tests: 34 passed.
- Full regression suite under Node.js v22.23.5: 346 tests, 344 passed, 2 failed.

The two remaining full-suite failures concern missing public HTML assets and are documented in the development log.

Copilot assisted with implementation; ChatGPT assisted with code review; the developer independently ran the tests and reviewed the results.

### Prompt 3: Build 9 implementation

What I asked:
- Implement signed ticket tokens and ticket QR retrieval, atomic staff check-in,
  security headers and rate limiting, demo frontend assets, CI and documentation.

What came back:
- Core ticket signing, repository and service check-in support, server wiring,
  new frontend pages, security modules, CI and focused tests.

What was wrong or exposed:
- The initial OpenAPI edit accidentally nested the `/ticket` and `/checkin`
  operations inside the `/pay` path object, so route/documentation consistency
  tests identified malformed path structure. The ticket and check-in paths now
  appear as independent top-level OpenAPI paths.
- The first Node 20.20.2 run could not exercise SQLite because `node:sqlite`
  requires the project runtime. Independent verification used Node 22.23.5.

What corrected it:
- Repaired the OpenAPI object structure and reran route consistency tests.
- Used the repository's Node 22 requirement for the final suite.

Prevention:
- OpenAPI's route existence and route coverage tests now include the two new
  endpoints, and the Build 9 suite exercises forgery, duplicate, wrong-event,
  assignment and SQLite concurrency behavior.

### Prompt 4: Build 9 camera-scanning integration

What I asked:
- Add jsQR camera decoding to the existing Staff page, preserve manual entry and
  backend admission checks, stop tracks reliably, and test the browser workflow.

What came back:
- Added jsQR alongside qrcode, a vendored browser bundle with its license,
  camera capture and decode controls, a manual fallback, focused browser-script
  tests, and HTTPS/localhost demo guidance.

What was wrong or exposed:
- The first test harness treated the jsQR UMD browser bundle as if evaluating
  it returned the decoder. The bundle correctly exposes a global instead, so
  the initial tests failed before exercising decoding.
- Backend inspection also found that the two separate secret environment
  variables could still be configured with the same value.

What corrected it:
- The harness now loads the bundle as a browser global and decodes pixel data
  generated from a real QR matrix. Camera tests also mock permission, media
  tracks, repeated frames, API success and duplicate rejection.
- Startup now rejects identical access-token and ticket-token secret values,
  with a regression test.

Prevention:
- The browser-flow tests verify actual QR decoding, single submission while a
  request is pending, permission denial, manual entry and camera-track cleanup.

### Prompt 5: Build 10 booking dashboards and the admin role

What I asked:
- Inspect the Build 9 backend, then add attendee, organizer and admin booking
  dashboards. Verify whether an admin role exists instead of assuming it does.
  Keep the roles consistent across guards, tokens, schema and OpenAPI; keep
  ownership in the database query; paginate with `page`/`pageSize`; test a
  migration from an existing Build 9 database.

What came back:
- A verified inspection report (no admin role existed, and no repository could
  list bookings), then a read-only `bookingQueryService`, a pure
  `bookingQuery` rule module, matching methods in both repositories, additive
  indexes, a transactional users-table rebuild for the admin role, an
  environment-gated `create:admin` script, OpenAPI and documentation updates,
  and three new test suites covering both repositories.

What was wrong or exposed:
- The first organizer-route edit reported success but did not change the file;
  a smoke request caught the 404 before any test was written.
- The new dashboard tests expected a checked-in booking to still match
  `status=paid`; the seed had correctly moved it to `checked_in`.
- Two existing tests broke: the service constructor rejected the minimal
  repository stub used by the HTTP error test, and the admin migration rebuilt a
  malformed legacy `users` table that the organizer-provisioning test relied on
  failing. Both were fixed by matching the existing codebase behaviour instead of
  tightening it in passing.

What corrected it:
- Every new route was smoke-tested against both repositories before the test
  suites were written. The two regressions were fixed by removing an eager
  constructor check and by requiring a real users-table shape before rebuilding.

Prevention:
- `test/bookingDashboards.test.js` runs the whole dashboard surface twice, once
  per repository, so memory and SQLite cannot drift.
- `test/adminRole.test.js` builds a genuine Build 9 schema, proves it rejects an
  admin insert, then proves the migration preserves rows, order and foreign keys.
- `test/openapi.test.js` fails if a documented route has no route or a route is
  undocumented, which would have caught the missing organizer routes.
