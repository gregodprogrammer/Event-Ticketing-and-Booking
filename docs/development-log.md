# Backend Development Log
## Event Ticketing and Booking Application

**Developer responsibility:** Backend Development

**Development start:** 3 December 2026

**Technology stack:**
- Runtime: Node.js v22.13.0
- Backend: Native Node.js HTTP server
- Database: SQLite (`node:sqlite`)
- Testing: Node.js built-in test runner
- Architecture: Layered architecture (HTTP, Services, Domain, Repositories)

---

## 1. Backend Foundation Integration

**Date:** 3 December 2026

**Objective:** Integrate the existing Event Ticketing and Booking application backend into the group working repository.

**Work completed:**
- Copied the existing backend source code into the group repository.
- Integrated the test suite, scripts, documentation and package configuration.
- Retained the existing layered architecture and SQLite implementation.
- Preserved the original application as the foundation rather than rewriting it.

**Verification:** Initial `npm test` execution.

**Initial test results:** 138 passed, 3 failed out of 141 tests.

**Failure classification:**
- 2 static-file tests: outside the backend deliverable.
- 1 SQLite persistence cleanup test: backend defect, subsequently corrected in Section 2.

**Outcome:** Existing event management, ticket booking, payment simulation, SQLite persistence and overselling protection functionality were available in the group repository.

---

## 2. SQLite Database Connection Cleanup

**Date:** 3 December 2026

**Problem:** The SQLite persistence test failed during temporary database cleanup on Windows with an `EBUSY` error.

**Investigation:** Node.js v22.13.0 `DatabaseSync` does not expose an `isOpen` property. The existing repository checked this unavailable property before closing the connection.

**File modified:** `src/repositories/sqlite.js`

**Change made:** Replaced the conditional connection close with a direct `db.close()` call.

**Verification command:**

```powershell
node --test --test-reporter=spec .\test\sqliteRepository.test.js
```

**Test result:** 8 passed, 0 failed.

**Outcome:** Database connections now close correctly, and the persistence test completes successfully.

---

## 3. Backend Integration — Full Test Verification

**Date:** 3 December 2026

**Verification command:**

```powershell
npm test
```

**Test results:**
- Total tests: 141
- Passed: 139
- Failed: 2
- Test suites: 34

**Successful test areas:**
- Event creation and management.
- Ticket tier management.
- Event publishing and discovery.
- Booking and cancellation.
- Mock payment processing.
- Booking state machine.
- SQLite persistence and database constraints.
- Atomic seat reservation and overselling protection.
- Merge sort, queue and routing.

**Outstanding failures:**

Two tests in `test/httpApp.test.js` failed:

1. `serves the public index` — returned 404 instead of the expected 200.
2. `serves an extensionless path as its .html page` — returned 404 instead of the expected 200.

**Failure classification:** Both failures relate to frontend static-file integration. The required `public/` files were not present in the group repository.

**Outcome:** The backend integration test suite recorded 139 passing tests and 2 outstanding frontend integration dependencies. No frontend changes were made as part of the backend work.

---

## 4. Current Backend Status

**Completed foundation:**
- Event creation and management.
- Ticket tier management.
- Event publishing and discovery API.
- Booking and cancellation.
- Mock payment processing.
- SQLite persistence.
- Atomic seat reservation to prevent overselling.
- Database constraints and repository tests.
- Backend integration and test verification.

**Next implementation priorities:**
1. User registration and authentication.
2. Password security and session management.
3. Role-based access control.
4. Staff account management and event assignments.
5. Payment verification and ticket issuance.
6. QR code generation and check-in.
7. Backend integration testing and documentation.

**Current status:** Backend foundation integrated and verified. Authentication and authorization implementation pending.

## Build 7 — Task 1: Password Security Utility

**Date:** 3 December 2026

**Objective:** Establish secure password hashing and verification using Node.js built-in cryptographic functionality.

**Implementation:**
- Created `src/lib/password.js`.
- Created `test/password.test.js`.
- Implemented asynchronous password hashing using scrypt.
- Generated a cryptographically random salt for each password.
- Introduced a versioned password-hash storage format.
- Implemented password verification using `timingSafeEqual`.
- Added handling for malformed and unsupported hash formats.
- No external npm dependencies were introduced.

**Verification:**
Command: `node --test test/password.test.js`

Result reported by Copilot: 6 tests passed, 0 failed.

**Outcome:** Password security utility implemented and initial tests passed. Ready for integration with user persistence and authentication services.

## Build 7 — Task 2: Database User Persistence

**Status:** In progress — implementation prompt issued to GitHub Copilot.

**Objective:** Extend the existing SQLite and memory repositories to support registered user records.

**Planned changes:**
- Add `password_hash` to the existing users table through a safe migration.
- Implement user creation and lookup by email and ID.
- Add equivalent user repository methods to SQLite and memory repositories.
- Preserve existing events, bookings and database records.
- Retain existing application functionality.
- Add repository and migration tests.

**Verification:** Pending Copilot implementation and test execution.

**Outstanding:** Task 2 must pass its focused tests and full regression tests before JWT implementation begins.

## Build 7 — Task 2: Database User Persistence

**Date:** 3 December 2026

**Objective:** Extend the existing database and repository layer to support registered user records while preserving existing application data and compatibility with earlier builds.

**Files modified:**
- `src/db/schema.sql`
- `src/db/connection.js`
- `src/repositories/sqlite.js`
- `src/repositories/memory.js`

**File added:**
- `test/userRepository.test.js`

**Implementation:**
- Added nullable `password_hash` to the users table.
- Implemented an idempotent migration using SQLite table metadata to detect whether the column already exists.
- Added `createUser`, `findUserByEmail` and `findUserById` to the SQLite repository.
- Added equivalent operations to the memory repository.
- Added duplicate-email handling through `DomainError('EMAIL_TAKEN', ...)`.
- Preserved legacy placeholder-user creation for existing event and booking operations.
- Ensured placeholder users remain distinguishable from registered accounts.

**Verification reported by Copilot:**
- User repository tests: 9 passed, 0 failed.
- SQLite repository tests: 8 passed, 0 failed.
- Full suite: 154 passed, 2 failed, out of 156.

**Outstanding issue:** Two HTTP static-file tests fail because the current repository checkout does not contain the expected `public/` directory. These are frontend integration dependencies and were not modified as part of backend work.

**Status:** Implementation and focused tests reported successful. Full source review and regression follow-up remain outstanding.

### Build 7 — Task 2: Database User Persistence

**Status: COMPLETE**

Implemented persistent user-management support in both SQLite and memory repositories.

Changes:
- Added `password_hash` to the users database schema.
- Implemented an idempotent migration for existing databases.
- Added `createUser()`, `findUserByEmail()`, and `findUserById()` to both repositories.
- Added duplicate-email protection using `EMAIL_TAKEN`.
- Added duplicate-ID protection using `USER_ID_TAKEN`.
- Preserved existing placeholder-user records and verified that rejected duplicate-ID operations do not modify existing records.

**Verification:**
- User repository tests: 11 passed.
- SQLite repository tests: 8 passed.
- Full test suite: 156 passed, 2 failed.

The two remaining full-suite failures concern missing frontend static files in `public/`. They are outside the current backend implementation scope and remain an integration dependency.

Source review completed. Task 2 approved.

### Build 7 — Task 3: JWT Token Creation and Verification

**Status: COMPLETE**

Implemented a standalone JWT utility using Node.js built-in cryptography.

Files created:
- `src/lib/token.js`
- `test/token.test.js`

Implemented:
- HS256 token signing using HMAC-SHA256.
- Base64URL JWT encoding and decoding.
- User ID (`sub`) and role claims.
- Issued-at (`iat`) and expiration (`exp`) claims.
- Signature verification using `crypto.timingSafeEqual`.
- Rejection of malformed, expired, incorrectly signed and unsupported-algorithm tokens.
- DomainError handling using `UNAUTHENTICATED`.

The implementation supports the project roles: organizer, attendee and staff.

**Verification:** `node --test test/token.test.js` — 12 passed, 0 failed.

Security review completed. No external dependencies introduced. Task 3 approved.

### Build 7 — Task 4: Signup and Login Services and Routes

**Status:** APPROVED

**Implementation completed:**
- Created `src/services/authService.js`.
- Implemented attendee registration and login.
- Normalized email addresses before persistence and authentication.
- Integrated password hashing and verification using the Task 1 utility.
- Generated signed access tokens using the Task 3 JWT utility.
- Prevented public users from assigning privileged roles during registration.
- Added `POST /api/auth/register` and `POST /api/auth/login`.
- Integrated authentication services into server wiring.
- Updated HTTP error handling and OpenAPI documentation.
- Added service and HTTP route tests.

**Security and business rules:**
- Public registration always assigns the `attendee` role.
- Passwords are stored as hashes.
- Password hashes are excluded from API responses.
- Duplicate emails return `EMAIL_TAKEN` with HTTP 409.
- Unknown email and incorrect password return the same generic `INVALID_CREDENTIALS` error with HTTP 401.
- `UNAUTHENTICATED` remains reserved for protected-request authentication failures.

**Verification evidence:**
- Focused authentication tests: 10 passed, 0 failed (Copilot-reported).
- Full test suite: 180 total, 178 passed, 2 failed (Copilot-reported).
- Remaining failures concern missing frontend static files in the `public/` directory and are outside the backend implementation scope.

**Review decision:** Approved following source review against Build 7 S01.

**Outstanding integration dependency:** Bearer-token enforcement on protected routes remains for Task 5.

## Build 7 – Task 5: Authentication and Authorization Guards

**Status:** Completed – implementation and reported tests passed.

**Files created:**
- `src/http/guards.js`
- `test/authGuards.test.js`

Implemented a reusable HTTP authentication and authorization guard factory using the existing JWT verification utility.

The factory exposes `requireUser(handler)` and `requireRole(allowedRoles, handler)`. Authentication extracts and verifies Bearer access tokens, then supplies a trusted principal containing the verified user ID and role to protected handlers.

Authorization uses explicit role allowlists without automatic role inheritance. Authentication failures return `UNAUTHENTICATED`, while insufficient permissions return `FORBIDDEN`.

**Verification reported by GitHub Copilot:**
- Focused guard tests: 19 passed, 0 failed.
- Full suite: 197 passed, 2 failed out of 199.
- The two remaining failures concern frontend static-file serving and the unavailable `public/` directory.

No files outside the approved Task 5 scope were modified. No Git staging, commits, or pushes were performed.

**Outstanding work:** Connect the guards to application routes in Task 6 and replace the existing `x-user-id` identity mechanism.

## Build 7 – Task 6: Bearer Authentication and Route Integration

**Status:** Completed.

**Implementation:** The server now creates the authentication guards from the configured access-token secret and injects them into route registration. Organizer-only event writes and Attendee-only booking operations use verified JWT principals. Event details remain public for published events and use optional authentication to reveal a draft only to its Organizer owner. Service ownership checks remain active.

**Documentation:** OpenAPI now describes HTTP Bearer JWT authentication, endpoint access policies and authentication/authorization errors. `docs/openapi.json` was regenerated and compared against the source specification. API examples now use Bearer tokens.

**Legacy-data limitation:** Existing event and booking ownership identifiers created through the former `x-user-id` placeholder mechanism were not migrated or reassigned. Some legacy identities may not have corresponding login accounts.

**Verification:** Focused authentication/API/OpenAPI tests passed 124/124. The full suite passed 213/215; the two failures remain the known missing-`public/` static-file tests for the root index and extensionless HTML path.

No files outside the approved Task 6 scope were modified. No Git staging, commits, or pushes were performed.

### Build 7 — Task 6 Final Security Audit and Approval

**Status:** Approved following read-only source audit.

Reviewed the authentication guards, route integration, server wiring, event and booking services, OpenAPI specification, generated OpenAPI document, integration tests and project documentation.

The audit confirmed that protected routes use verified JWT identity, Organizer and Attendee role restrictions are applied, `x-user-id` cannot override authenticated identity, event and booking ownership checks are preserved, and public event discovery remains available.

Published event details remain public. Unpublished event details are restricted to the owning Organizer. Booking ownership violations return `FORBIDDEN`.

**Test evidence previously reported by Copilot:**
- Focused suite: 124 passed, 0 failed.
- Full suite: 213 passed, 2 failed.
- The two failures concern missing frontend static files and are outside the backend implementation scope.

**Follow-up test improvements:**
1. Exercise expired-token rejection through the event-detail HTTP endpoint.
2. Add individual role-denial integration tests for booking retrieval, payment and cancellation.

No files were modified during the final audit. No Git staging, commits or pushes were performed.

**Decision:** Task 6 approved. Proceed to Task 7.

## Build 7 — Task 7, Step 2: Staff Repository Implementation

**Date:** 4 December 2026  
**Status:** Completed and approved

### Objective
Extend the existing SQLite and in-memory repositories to support Staff provisioning, invitation management, account activation, and event assignment persistence.

### Implementation
Extended `src/repositories/sqlite.js` and `src/repositories/memory.js` with:

- Staff user ownership through `createdByOrganizerId`.
- Account status management (`active`, `pending`, `disabled`).
- Organizer-scoped Staff listing.
- Staff account status updates.
- Invitation creation and lookup using token hashes.
- Invalidation of previous unused invitations while retaining used invitation records.
- Atomic invitation activation, including password hash storage and invitation usage tracking.
- Staff-to-event assignment, removal, membership checks, and lookups.

Updated repository tests to verify consistent behaviour between SQLite and memory implementations.

### Defect identified and corrected
A read-only audit identified a defect in SQLite invitation replacement: an existing unused invitation could be deleted before checking whether its token hash was already in use.

The implementation was corrected to check for duplicate hashes inside the transaction before invalidating existing invitations. A regression test was added to verify that a duplicate attempt raises `INVITATION_TOKEN_TAKEN` and preserves the original invitation.

### Verification
- Focused repository tests after the initial implementation: 38 passed, 0 failed.
- Focused repository tests after the correction: 38 passed, 0 failed.
- Full test suite after the correction: 234 tests; 232 passed and 2 failed.
- The two failures are the known frontend static-file tests involving missing public files. No new repository failures were reported.

### Scope and outcome
Only the repository implementation and associated tests were changed for this step. No service, route, authentication, schema, frontend, or QR/check-in implementation was undertaken.

No Git staging, commit, or push was performed.

**Outcome:** Repository implementation completed, audited, corrected, and approved. Ready to proceed to Task 7 Step 3: Staff Provisioning and Invitation Service.

### Build 7 — Task 7, Step 3C: Controlled Organizer Provisioning

**Status:** Completed and approved

**Objective:** Implement a secure, development-only mechanism for creating Organizer accounts without exposing Organizer registration publicly.

**Implementation:**
- Created `scripts/create-organizer.js`.
- Added the `create:organizer` npm command.
- Required operator-supplied name, email and password through environment variables.
- Reused the existing email normalization and validation conventions.
- Reused the existing scrypt password hashing utility.
- Generated unique account IDs using the existing ID utility.
- Created Organizer accounts with `role: 'organizer'`, `status: 'active'` and `createdByOrganizerId: null`.
- Restricted execution in the production environment.
- Ensured successful output contains only safe account information.
- Preserved existing public Attendee registration and event seeding behavior.

**Correction following implementation audit:**
The initial implementation had a connection cleanup gap if repository construction failed after the database was opened. The script was corrected to open the database connection explicitly and transfer it to the repository. Cleanup now closes the repository when construction succeeds, or the database handle when construction fails.

A regression test was added using an incompatible temporary database schema. It verifies that the connection is closed after repository construction fails.

**Verification:**
- Focused tests: 30 passed, 0 failed.
- Full test suite: 237 passed, 2 failed, out of 239.
- The two failures are the previously identified frontend static-file tests caused by the absent `public/` assets.

**Scope:** No public registration changes, event seed changes, schema changes, migrations, frontend implementation or Staff provisioning were included.

**Approval:** Step 3C approved following the connection cleanup correction and read-only implementation audit.

### Build 7 — Task 7, Step 3D: Atomic Staff Provisioning Repository Operation

**Status:** Implemented, audited and approved.

**Scope**
Implemented `createStaffWithInvitation` in both the SQLite and in-memory repositories.

**Files modified**
- `src/repositories/sqlite.js`
- `src/repositories/memory.js`
- `test/userRepository.test.js`
- `test/sqliteRepository.test.js`

**Implementation**
- Added an atomic repository operation to create a pending Staff account and its invitation.
- SQLite performs the Staff insertion, applicable unused-invitation invalidation and invitation insertion within one transaction.
- The in-memory repository validates all inputs and uniqueness constraints before mutating its data structures.
- Both implementations validate that the creator is an Organizer.
- Both implementations enforce the required Staff role, pending status and null initial password hash.
- Repository results exclude password and invitation hashes.
- Used invitations are preserved.
- Duplicate token hashes are checked before invitation invalidation.

**Verification**
Copilot reported 54 passing focused repository tests and 253 passing tests in the full suite. Two known frontend static-file tests remain failing because the expected `public/` files are absent.

A subsequent read-only audit confirmed the normal transaction and repository-parity behaviour. It identified two documented boundaries: the SQLite method owns its transaction and does not support nesting; safe-result reads occur after commit.

**Approval**
Step 3D approved. Additional edge-case tests, including duplicate invitation-ID coverage, are deferred to final Task 7 regression testing.

**Scope exclusions**
No schema or migration changes, services, routes, frontend changes or Git operations were performed.

### Build 7 — Task 7, Step 3E: Staff Provisioning Service

**Status:** Implemented, audited and approved.

**Files created**
- `src/services/staffService.js`
- `test/staffService.test.js`

**Implementation**
- Implemented `createStaff(organizerId, input)` to validate the persisted Organizer account, normalize Staff details and provision a pending Staff account.
- Implemented secure invitation token generation using Node.js cryptography.
- Generated a SHA-256 digest and persisted only the digest through the atomic `createStaffWithInvitation` repository operation.
- Returned the raw invitation token separately from the safe Staff summary for the trusted calling layer.
- Set invitation expiry to 24 hours after creation.
- Implemented `listStaff(organizerId)` with active-Organizer validation and creator-scoped Staff listing.
- Preserved existing service and repository conventions.

**Verification**
Copilot reported 9/9 focused Staff service tests passing. The full suite reported 262 passing tests and two previously known frontend static-file failures.

A read-only audit confirmed the authorization checks, token generation and hashing, atomic repository integration, expiry calculation, safe result projection and Staff listing scope. No implementation correction was required.

**Security requirement for route integration**
Future routes must obtain the Organizer ID from the authenticated principal, never from user-controlled request data.

**Scope exclusions**
No routes, activation endpoint, email delivery, frontend, repository, schema or migration changes were made. No Git operations were performed.

### Build 7 — Task 7, Step 3F: Staff Invitation Activation and Authentication Integration

**Date:** 4 December 2026  
**AI Tool:** GitHub Copilot  
**Status:** Completed and approved

**Files modified:**
- `src/services/authService.js`
- `test/authService.test.js`

**Implementation:**
- Added Staff invitation activation to the authentication service.
- Validated the invitation token and password.
- Hashed invitation tokens using SHA-256 before repository lookup.
- Reused the existing password-hashing utility.
- Integrated the atomic repository activation operation.
- Added generic handling for invalid, expired, used, and ineligible invitations.
- Ensured successful activation returns a safe user projection without issuing a JWT.
- Updated login to reject accounts whose persisted status is not `active`.
- Preserved Attendee-only public registration.

**Verification:**
- Copilot-reported focused tests: 38 passed, 0 failed.
- Copilot-reported full test suite: 268 passed, 2 failed.
- The two failures were the previously identified frontend static-file tests involving missing public files.
- A read-only audit reviewed the service, repository activation contracts, authentication tests, and registration/login behavior.

**Approval:** Step 3F approved within its service-level scope.

**Outstanding security observation:** Existing JWTs may remain usable after an account is disabled because the authentication guard does not reload current persisted account status. This is a pre-existing concern and is reserved for a separate authentication-guard task.

### Build 7 — Task 7, Step 3G: Current Account Status Enforcement

**Date:** 5 December 2026  
**AI Tool:** GitHub Copilot  
**Status:** Completed and approved

**Files modified:**
- `src/http/guards.js`
- `src/server.js`
- `test/authGuards.test.js`
- `test/api.test.js`
- `test/openapi.test.js`

**Implementation:**
- Updated authentication guards to retrieve the current account from the repository after JWT verification.
- Enforced persisted account status on every authenticated request.
- Rejected missing, pending, disabled, and unsupported-role accounts.
- Used the persisted account role as the authoritative authorization source.
- Restricted downstream authenticated context to safe identity fields.
- Injected the repository into authentication guard construction through the server.
- Preserved existing role restrictions and error-handling behavior.

**Security regression testing:**
- Verified that active Staff, Organizer, and Attendee accounts can access protected resources using valid JWTs.
- Disabled each account and reused the same unexpired JWT.
- Confirmed that subsequent requests are rejected immediately.
- Tested repository lookup failures through HTTP and confirmed generic `500 INTERNAL_ERROR` responses without exposing internal error details.

**Final verification:**
- Focused guard tests: 33 passed.
- API and OpenAPI tests: 99 passed.
- Full suite: 280 passed, 2 failed.
- The two remaining failures are the previously known frontend static-file tests involving missing public files.

**Approval:** Step 3G approved following implementation review and read-only security audit.

### Task 7 — Final HTTP Integration, OpenAPI Documentation and Security Regression (Blocks A, B and C)

**Date:** 5 December 2026

**Scope:** Final integration testing, API documentation and security regression review for Organizer and Staff provisioning and Staff account activation.

#### Block A — HTTP Integration Tests

- Added an HTTP integration test for unexpected failures during Staff persistence.
- Verified that a Staff-persistence failure produces a generic `500 INTERNAL_ERROR` response without exposing internal exception details.
- Added a regression test confirming that `GET /api/staff` returns 404 because no Staff listing endpoint has been approved.
- Confirmed existing tests cover Staff provisioning with memory and SQLite repositories.
- Confirmed SQLite-backed Staff activation coverage, including invitation reuse rejection.

#### Block B — OpenAPI Documentation

Documented the following endpoints in the OpenAPI specification:

**1. POST /api/staff**
- Requires Organizer Bearer authentication.
- Documents the `name` and `email` request fields.
- Documents the safe Staff response and invitation information.
- Documents relevant 400, 401, 403, 409 and 500 responses.

**2. POST /api/auth/activate**
- Public endpoint; does not require authentication.
- Documents invitation-token and password inputs.
- Documents the safe user response.
- Confirms that activation does not return an access token.
- Documents relevant 400 and 500 responses.

Added OpenAPI contract tests covering paths, request and response schemas, security requirements, error responses and the exclusion of sensitive hash fields.

#### Block C — Security and Regression Review

The review reported no production security defect.

The following security properties were reviewed:
- Persisted account status and role determine authorization.
- Only active Organizers can provision Staff accounts.
- Invitation tokens are hashed before persistence.
- Staff activation is atomic.
- Activation does not issue a JWT.
- No unapproved Staff listing endpoint was introduced.
- Error responses do not expose internal exception details.

#### Test Results

Reported focused test results:

| Test suite | Passed |
|---|---:|
| API integration | 112 |
| Auth routes | 9 |
| Staff service | 9 |
| Auth service | 12 |
| Auth guards | 33 |
| User and SQLite repositories | 54 |
| OpenAPI | 5 |

**Full regression result reported by Copilot:** 305 tests, 303 passed and 2 failed.

The two reported failures concern existing static-file checks in `test/httpApp.test.js`:
- `/` returned 404 instead of the expected 200.
- `/docs` returned 404 instead of the expected 200.

These failures remain outstanding and are to be investigated separately from Task 7.

#### Outcome

Task 7's Organizer and Staff provisioning, activation, HTTP integration and OpenAPI work reached the final review checkpoint. Focused tests were reported passing. The overall backend regression suite is not yet fully green because of the two static-file failures.

**Git status:** No staging, commit or push operations performed.

## Backend Completion and Submission Readiness Review

**Date:** 5 December 2026

### Work completed

- Confirmed the two HTTP static-file failures are caused by missing project assets: the repository has no `public/` directory, while the tests request `/` (`index.html`) and `/docs` (`docs.html`). The static-file resolver points to the expected project-level `public/` path. No placeholder or frontend files were created.
- Tightened the controlled Organizer provisioning script to run only when `NODE_ENV=development`. Previously it only refused the exact `production` value, allowing provisioning when the environment was unset or set to another value.
- Updated Organizer provisioning tests to cover `production`, `test`, and unset environments, while retaining successful development provisioning, duplicate-email handling, safe output and database cleanup coverage.
- Regenerated `docs/openapi.json` from `src/http/openapi.js`; the downloadable specification now includes the Staff provisioning and activation endpoints.
- Ran runtime smoke checks against a temporary SQLite database: health and OpenAPI endpoints, public event search, attendee registration/login, Organizer login and event creation/publication, Staff provisioning/activation/login, booking, and mock payment. The test database and temporary files were removed.
- Ran `npm run seed` twice against a temporary database: the first invocation seeded four events, and the second detected the existing events and made no changes.
- Ran `npm run oversell`: the intentionally unsafe demonstration admitted 50 bookings for 10 seats; the atomic repository path admitted one additional booking for the final seat and rejected 49 with `SOLD_OUT`.
- Verified the current free-tier path: a zero-price booking is created as `pending` and only becomes `paid` after the mock `tok_success` payment call. There is no separate no-payment free-checkout flow.

### Security and requirements findings

- **Unresolved MEDIUM-severity defect — booking/inventory race:** `bookingService.cancel()` (`src/services/bookingService.js`) reads a pending booking, awaits `releaseSeats()`, then calls the unconditional `updateBooking()`. Two concurrent cancels can both read `pending` and release the same quantity twice, while another booking still holds seats. `bookingService.pay()` similarly reads `pending`, awaits the gateway, then unconditionally writes `paid`; a cancellation during that await can release inventory before payment marks the booking paid. Both interleavings were reproduced against SQLite; the observed states were a pending second booking with `sold=0`, and a paid booking with `sold=0`.
- A complete correction must coordinate payment and cancellation with a durable conditional payment claim and atomic booking/inventory state transitions. The `bookings.status` CHECK in `src/db/schema.sql` currently has no payment-in-progress state, so this needs a compatible SQLite migration and recovery semantics for interrupted/declined payments. Holding a database transaction open while awaiting an external provider is not a safe substitute. **The race remains unresolved; booking and payment implementation and schema were left unchanged.**
- Existing safeguards are limited: `reserveSeats()` atomically prevents overselling during booking; the service checks the state-machine transition before the asynchronous operation; and the mock gateway deduplicates successful charges by booking reference in its in-memory map. These do not prevent stale booking reads, serialize cancellation with payment, survive mock-gateway process restarts, or atomically update inventory and booking state.
- Staff assignment persistence exists in both repositories, but assignment management, assignment-scoped Staff routes/services and ticket scanning are not implemented.
- No ticket issuance, QR validation, check-in, refund, waitlist-offer or unpaid-booking-expiry workflow is connected to the HTTP/SQLite application. The waitlist queue remains domain-only.
- Payments use the in-process mock gateway; no external provider or webhook verification exists.
- There is no `.env.example` or CORS configuration. Production deployment must set `NODE_ENV=production` and a sufficiently long `ACCESS_TOKEN_SECRET`; otherwise the local development fallback is used.

### Files changed during this review

- `scripts/create-organizer.js`
- `test/createOrganizer.test.js`
- `docs/openapi.json`
- `docs/development-log.md`
- `docs/ai-log.md`

No booking/payment implementation, database schema, static assets or frontend files were changed.

### Verification

- Node.js `v22.13.0`; npm `10.9.2`.
- Organizer provisioning tests: 5 passed.
- Authentication and security suites: 72 passed.
- User/repository/Organizer suites: 59 passed.
- Booking, inventory and event-domain suites: 40 passed.
- HTTP/API/OpenAPI/router/static-file suites: 125 tests; 123 passed and the same two static-file tests failed.
- Full `npm test`: 305 tests, 303 passed, 2 failed, 0 skipped; exit code 1.
- The two full-suite failures are `test/httpApp.test.js` checks for `/` and `/docs`, both returning 404 instead of 200 because the required public assets are absent.

### Readiness

**CONDITIONALLY READY for integration of the implemented API subset; not production-ready or ready for complete capstone sign-off.** Implemented authentication, event discovery/creation, Staff provisioning/activation and mock booking/payment flows were exercised. The confirmed booking/payment concurrency defect remains unresolved. Staff assignment enforcement and ticket/QR workflows are not implemented, the public assets are absent, and the full suite remains non-zero.

No Git staging, commit, push or branch operations were performed. Test execution and code review were AI-assisted; no independent human verification is claimed.

### Backend Completion and Technical Handover — Builds 1–7

**Date:** 5 December 2026

**Project:** Event Ticketing and Booking Application

**Scope:** Backend implementation, authentication and authorization, Organizer and Staff management, API documentation, integration testing, runtime verification and requirements audit.

#### 1. Backend architecture

The backend uses Node.js 22.13+, JavaScript ES modules, SQLite and Node's built-in test runner.

The architecture separates:
- HTTP routing and request handling.
- Application services.
- Domain rules and state transitions.
- Memory and SQLite repositories.
- Database initialization and persistence.

#### 2. Implemented backend capabilities

**Authentication and user management**
- Attendee registration and login.
- Password hashing using scrypt.
- Signed JWT authentication.
- Persisted user-role and account-status authorization.
- Disabled-account access revocation.
- Controlled development-only Organizer provisioning.

**Organizer and Staff management**
- Organizer-controlled Staff provisioning.
- Pending Staff accounts.
- Secure invitation-token generation and hashed persistence.
- Invitation expiry and one-time activation.
- Staff activation without automatic JWT issuance.
- Authorization checks based on persisted user status and role.

**Event management**
- Organizer event creation.
- Ticket-tier creation.
- Event publishing and unpublishing.
- Public event discovery.
- Event filtering and sorting.
- Organizer ownership enforcement.

**Booking and inventory**
- Booking creation.
- Booking ownership enforcement.
- SQLite-backed persistence.
- Atomic seat reservation to prevent the demonstrated overselling scenario.
- Mock payment processing.
- Pending booking cancellation.

#### 3. Staff provisioning and activation endpoints

Implemented and documented:
- `POST /api/staff`
- `POST /api/auth/activate`

The OpenAPI specification documents authentication requirements, request and response schemas, and error responses.

#### 4. Final integration and security review

Added HTTP integration coverage for unexpected Staff-persistence failures and verified that internal exception details are not exposed.

Added regression coverage confirming that an unapproved Staff listing endpoint is not available.

The security review reported:
- Persisted account status and role control authorization.
- Only active Organizers can provision Staff.
- Invitation tokens are hashed before persistence.
- Staff activation is atomic.
- Activation does not issue a JWT.

#### 5. Runtime and test verification

Reported full regression result:
- 305 tests.
- 303 passed.
- 2 failed.
- 0 skipped.

The two failures concern missing static assets for `/` and `/docs`. The working repository has no `public/` directory. The original Build 6 repository contains the frontend assets that should be reviewed for restoration and integration.

A temporary SQLite runtime smoke test exercised health and OpenAPI endpoints, and a free-tier booking flow was exercised through the existing mock-payment service.

#### 6. Outstanding backend requirements

The following are not yet complete:

- Durable coordination of concurrent booking cancellation and payment.
- Refund processing and refund-policy enforcement.
- Persistent waitlists and timed offers.
- Unpaid booking expiry and maintenance job.
- Real payment-provider integration; the existing payment gateway is a mock.
- Ticket issuance and signed QR payloads.
- Staff ticket scanning and check-in.
- Event-assignment-limited Staff authorization workflow.
- Security headers and rate limiting.
- CORS configuration.
- `.env.example`.
- Build 9 GitHub Actions CI workflow.
- Restoration and verification of the original frontend static assets.

A MEDIUM-severity booking/payment concurrency race was reproduced against SQLite and remains unresolved. The booking/payment implementation was deliberately left unchanged during the final verification exercise because a safe correction requires durable payment-claim state, atomic transitions, recovery handling and a compatible database migration.

A separate deployment configuration risk was identified: production must explicitly set `NODE_ENV=production` and a sufficiently strong `ACCESS_TOKEN_SECRET`.

#### 7. Handover status

The existing backend provides a working foundation for authentication, Organizer event management, booking and mock-payment integration.

The backend is conditionally ready for integration of the implemented API functionality. It is not yet a complete ticketing platform or production-ready payment and check-in system.

No Git staging, commit or push operations were performed during the final verification exercise.


## Build 8 — Refunds, Waitlist, Booking Expiry and Maintenance

**Date:** 6 December 2026

**AI tool:** GitHub Copilot Agent in VS Code. ChatGPT assisted with architecture, review guidance and independent test verification.

**Status:** Implementation completed; independent regression verification completed. Ready for final integration review and pull request.

### Objective

Implement the Build 8 requirements from `docs/build-8.md`:

- Time-based refund policy.
- Safe cancellation and refund of paid bookings.
- Persistent FIFO waitlists.
- Timed seat offers and offer expiry.
- Expiry of unpaid bookings and release of reserved seats.
- Maintenance and recovery jobs.
- Automated tests covering the required business rules.

### Implementation

Implemented the refund policy in `src/domain/refundPolicy.js`.

Implemented paid-booking cancellation and refund processing, including:
- Full refund at seven days or more before the event.
- 50% refund at two days or more but less than seven days.
- Zero refund under two days.
- Rejection when the event has started.
- Idempotent refund processing and protection against repeated seat release.

Implemented waitlist functionality in `src/services/waitlistService.js` and the memory and SQLite repositories.

Implemented:
- Waitlist registration and duplicate-entry rejection.
- FIFO selection of waiting attendees.
- Timed offers that hold available seats.
- Offer acceptance and expiry.
- Passing expired offers to the next attendee.
- Persistence of waitlist entries, offers and refund records in SQLite.

Implemented unpaid-booking expiry and maintenance processing in `src/jobs/maintenance.js`.

Maintenance includes recovery of overdue bookings, expired offers and pending refunds. The server starts maintenance after listening and supports clean shutdown.

### Hardening and corrections

A further implementation audit identified the need to enforce matching attendee, booking, tier, event and quantity details during waitlist-offer acceptance.

Both repositories were hardened to enforce equivalent acceptance invariants. SQLite acceptance and related state changes are protected by a transaction. Acceptance does not reserve the already-held seats a second time.

Additional tests cover invalid acceptance details, duplicate acceptance, rollback, startup recovery, scheduled-run failures and overlapping maintenance executions.

### Files changed

- `docs/api-examples.md`
- `docs/openapi.json`
- `src/config.js`
- `src/db/connection.js`
- `src/db/schema.sql`
- `src/http/app.js`
- `src/http/openapi.js`
- `src/http/routes.js`
- `src/lib/mockPaymentGateway.js`
- `src/repositories/memory.js`
- `src/repositories/sqlite.js`
- `src/server.js`
- `src/services/bookingService.js`
- `src/domain/refundPolicy.js`
- `src/jobs/`
- `src/services/waitlistService.js`
- `test/api.test.js`
- `test/openapi.test.js`
- `test/build8.test.js`
- `test/refundPolicy.test.js`

### Independent verification

**Runtime:**
- Node.js v22.23.5
- npm 10.9.9

**Full test suite:**
- Total tests: 342
- Passed: 340
- Failed: 2
- Test suites: 61

The two outstanding failures are the known frontend static-file tests:
- `serves the public index`: `/` returns 404 because `public/index.html` is absent.
- `serves an extensionless path as its .html page`: `/docs` returns 404 because `public/docs.html` is absent.

These are frontend integration dependencies and were not addressed by creating placeholder frontend assets.

`git diff --check` completed without whitespace errors. Two line-ending warnings were reported.

### Outcome

Build 8 backend implementation and hardening are complete against the reviewed requirements. The refund, waitlist, offer-expiry, booking-expiry and maintenance tests pass.

The full suite is not completely green because of the two known missing frontend static assets. This limitation is recorded rather than concealed.

**Git status at verification:** No commit or push had been performed. Work remained on `feature/build-8-refunds-waitlist-expiry`.

**Next step:** Complete final integration review, commit the Build 8 implementation and documentation on the feature branch, push to GitHub and submit a pull request into `development`.

### Build 8 — Payment Gateway Recovery and Final Verification

Payment recovery hardening:
- Releases the payment claim when the payment gateway throws an exception.
- Returns PAYMENT_UNAVAILABLE so the attendee can retry.
- Uses the booking reference as the stable payment idempotency key.
- Tests cover gateway exceptions, successful charges with lost responses, and safe retries.

Final full regression verification:
- Runtime: Node.js v22.23.5, npm 10.9.9.
- Total tests: 346.
- Passed: 344.
- Failed: 2.
- Test suites: 61.

The two remaining failures are HTTP static-file tests:
- Serving the public index.
- Serving an extensionless path as its .html page.

Both return 404 because the working repository does not contain the expected public HTML files. These remain frontend/static asset integration issues, not Build 8 refund or waitlist service failures.
