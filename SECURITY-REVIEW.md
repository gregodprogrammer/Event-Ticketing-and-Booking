# Build 7 Task 7 Step 3F Security Review

## Assessment

The Step 3F activation service and repository transition are safe to approve within the requested service-level scope. This was a static review; tests were not run as part of the audit.

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | src/http/guards.js | 34-43 | A previously issued JWT remains usable after its account is disabled because the guard trusts verified token claims without reloading current account status. | 8/10 |

This is a pre-existing account-disablement concern, not a defect introduced by Step 3F. Login rejects inactive accounts, but an already issued token remains usable until expiry if the guard continues to accept it. If immediate disablement is required, the guard should check current persisted status or the system should add token revocation/versioning.

## Step 3F findings

- `activateStaff(input)` accepts the invitation token and password, hashes the token with SHA-256, uses the existing password hasher, and calls the atomic repository method once with a single ISO timestamp.
- Unknown, expired, used, and ineligible invitations produce the generic invalid-invitation error. Operational repository failures propagate.
- The service returns a safe user projection and does not issue a JWT.
- SQLite performs invitation validation, Staff activation, and invitation consumption inside one transaction; failed updates roll back. The memory repository performs the checks and mutations synchronously.
- Login checks persisted status and returns the same generic invalid-credentials error for unknown, inactive, or wrong-password cases. Public registration continues to create Attendee accounts only.
- No activation route exists. That is consistent with Step 3F's restriction against adding routes; the activation service is not yet exposed over HTTP.
- The service test verifies the repository arguments but does not explicitly assert a one-call count. The implementation itself has one call, and repository tests cover one-time activation.

## Scope and verification

This audit did not run tests, migrations, or inspect Git history. The follow-up commit contains only this review document; it does not include application source changes.
