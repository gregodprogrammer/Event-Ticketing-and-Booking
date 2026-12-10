# Build 9 security checklist

- [x] Ticket tokens use HMAC-SHA256 with a dedicated `TICKET_TOKEN_SECRET`.
- [x] Access-token and ticket-token secrets are separate.
- [x] Startup rejects identical configured access-token and ticket-token secrets.
- [x] Production startup rejects missing or short ticket secrets.
- [x] QR payloads contain only the booking reference and issued-at timestamp.
- [x] QR codes are generated only for paid, owned bookings by the backend.
- [x] Ticket verification requires strict encoding and a constant-time signature check.
- [x] Database booking status, event ID and paid state remain the authority for validity.
- [x] Staff-only check-in uses the existing access-token role guard.
- [x] Staff assignment to the actual booking event is checked.
- [x] SQLite check-in is a conditional `UPDATE`; the affected-row count decides the winner.
- [x] Memory and SQLite repositories use equivalent single-winner check-in behavior.
- [x] Cancelled, refunded and already checked-in bookings are rejected.
- [x] Security headers are applied to API and static responses.
- [x] CSP allows only same-origin scripts, styles and connections.
- [x] Login and check-in rate limits use socket IP addresses, not spoofable forwarded headers.
- [x] Rate-limit state is process-local and bounded.
- [x] CI runs `npm test` on pushes and pull requests.

## Secret generation and rotation

Generate a separate secret with `openssl rand -base64 48`. Set it as
`TICKET_TOKEN_SECRET` outside Git. Rotate it during a maintenance window: old
ticket codes become invalid as soon as the application verifies against the new
secret, so operators should drain or reissue tickets during rotation.

## Deployment considerations

The in-memory limiter is process-local and cannot coordinate multiple instances;
use a shared limiter at the load balancer or application layer in a scaled
deployment. Terminate TLS at the reverse proxy and do not trust proxy forwarding
headers unless trusted-proxy settings are implemented explicitly.

`public/checkin.html` uses the browser camera only to capture pixels and decode
the QR token with jsQR. The backend remains the authority for ticket validity.
Manual paste entry remains available. Camera permission requires HTTPS or
localhost. The QR generation package is server-side and no signing secret is
delivered to the browser.

## Build 10 additions

- [x] Admin is a real role in the schema, the guard allowlist and the token allowlist.
- [x] No HTTP route and no request body can create an admin or change a role.
- [x] Admin accounts are provisioned out of band with `npm run create:admin`, which
      refuses to run unless `NODE_ENV=development` or `ADMIN_PROVISIONING_ENABLED=true`.
- [x] Public registration always writes `role = 'attendee'`, even when the body asks for admin.
- [x] Dashboard identity comes from the verified token and the database row, never
      from `userId`, `organizerId`, a role claim in the query, or the request body.
- [x] Organizer ownership (`events.organizer_id = ?`) is part of the SQL `WHERE`
      clause, so pagination cannot return another organizer's rows.
- [x] Per-event access returns `FORBIDDEN` for another organizer's event and
      `NOT_FOUND` for an event that does not exist.
- [x] Every query parameter is validated; unknown and unsupported parameters are
      rejected instead of ignored.
- [x] Sorting is a server-side whitelist; SQL is fully parameterised.
- [x] Pagination is capped (`pageSize` 20 by default, maximum 100) with a combined
      page cap, so a deep offset cannot be used to exhaust the server.
- [x] Dashboard responses never include the internal booking row id, `organizerId`,
      `chargeId`, `operation`, `checkedInBy`, password material or signing secrets.
      The admin `organizerId` filter is applied in SQL and is never echoed back.
- [x] Attendee identity (name, email) is returned only to organizer and admin
      listings; attendees never see it about each other.
- [x] The admin role migration is transactional, preserves every row, preserves
      row order and any custom `users` index or trigger, re-checks foreign keys
      before commit, and rolls back safely.
- [x] The migration refuses to rebuild a malformed table, so startup keeps failing
      as loudly as it did before instead of silently repairing it.
- [x] The migration refuses to rebuild a `users` table that carries a column outside
      the Build 9 contract, names the column, and changes nothing — the rebuild copies
      a fixed column list, so continuing would drop that column and its data.
- [x] A `users` table that is missing a required Build 9 column fails startup with an
      error naming the missing columns. It is never silently skipped, because skipping
      would leave an admin that can never be provisioned.
- [x] That preflight runs before `PRAGMA journal_mode = WAL` and before `schema.sql`,
      so a refused database keeps its journal mode, schema objects and rows.
- [x] "Does the role constraint already allow admin?" is answered by reading the role
      `CHECK` constraint itself, so `admin` in a comment or in another column's default
      cannot mask a missing rebuild.
- [x] Build 9 ticket signing, verification and atomic check-in are untouched by
      the dashboard code, which performs no writes.

## Future security enhancements (not in Build 10)

- Add a per-account or per-IP rate limiter for the organizer and admin booking
  listings. Build 10 deliberately adds no dashboard rate limiting; only login and
  check-in are limited today.
- Add an automated pre-migration backup step (or a hard preflight gate) around the
  one-time `users` table rebuild, beyond the documented operator backup.

## Migration runbook (Build 10)

1. Stop the server so no other process holds the database.
2. Copy `data/ticketing.db` (and, if present, `ticketing.db-wal`) to a verified
   backup location and confirm the copy opens with `PRAGMA integrity_check`.
3. Start the server once. Startup rebuilds the `users` table to admit `admin`,
   re-checks every foreign key and commits; a failure rolls back and leaves the
   original table intact.
4. Confirm an admin can be provisioned with `npm run create:admin`, then delete or
   move the backup according to your retention policy.

Build 10 was never applied to an existing local development database during
development. All migration verification used temporary copies.
