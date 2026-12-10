# Build 3 architecture

## Layers

```mermaid
flowchart TB
  routes[HTTP routes] --> services[Services]
  services --> rules[Domain rules]
  services --> repositories[Repositories]
  repositories --> data[(Data store)]
```

- **Routes** may translate HTTP requests and responses; they may not contain business rules or access data directly.
- **Services** may coordinate domain rules and repositories; they may not depend on HTTP details or call routes.
- **Domain rules** may validate and apply business rules; they may not perform I/O or depend on services, repositories, or routes.
- **Repositories** may read and write data; they may not make business decisions or call services, rules, or routes.
- **Data store** holds persisted data; it may not call application layers.

## Data model

```mermaid
erDiagram
  USERS ||--o{ EVENTS : organizes
  USERS ||--o{ BOOKINGS : makes
  EVENTS ||--o{ TICKET_TIERS : offers
  TICKET_TIERS ||--o{ BOOKINGS : reserves

  USERS {
    string id PK
    string name
    string email
    string role
  }
  EVENTS {
    string id PK
    string organizer_id FK
    string title
    string city
    string venue
    datetime starts_at
    string status
  }
  TICKET_TIERS {
    string id PK
    string event_id FK
    string name
    integer price_cents
    integer capacity
    integer sold
  }
  BOOKINGS {
    string id PK
    string user_id FK
    string tier_id FK
    string reference
    integer quantity
    integer amount_cents
    string status
    datetime created_at
  }
```

## Booking life cycle

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> paid
  pending --> cancelled
  paid --> checked_in
  paid --> refunded
  paid --> cancelled
  cancelled --> [*]
  refunded --> [*]
  checked_in --> [*]
```

## Roles and authorization (Build 10)

The authenticated user is always resolved from the database on every request:
`src/http/guards.js` verifies the token, then loads the account and reads its
persisted role and status. A role claim in the token can never grant more than
the database row already allows.

| Role | What it may do |
|---|---|
| Attendee | Book, pay, cancel, join waitlists, read a single owned booking, and list **their own** bookings. |
| Organizer | Create and publish events, manage Staff, and list bookings for **events they own**. |
| Staff | Check in tickets for events they are assigned to. Nothing else. |
| Admin | Read **platform-wide** bookings with filters and pagination. Nothing else. |

The role allowlist exists in two code places plus one schema constraint and
one documentation enum, and all of them list the same four values:

- `src/http/guards.js` — which roles a route accepts
- `src/lib/token.js` — which roles a token may carry
- `src/db/schema.sql` — the `users.role` CHECK constraint
- `src/http/openapi.js` — the documented enum

There is no HTTP route that creates an admin. `scripts/create-admin.js` is the
only code path that writes `role = 'admin'`, and it refuses to run unless
`NODE_ENV=development` or `ADMIN_PROVISIONING_ENABLED=true`.

## Booking dashboards (Build 10)

```mermaid
flowchart LR
  client[Client] -->|Bearer token| guard[requireRole]
  guard --> service[bookingQueryService]
  service --> rules[bookingQuery: parse, filter, sort]
  service --> repository[Repository]
  repository --> store[(SQLite or memory)]
```

- **Routes** (`src/http/routes.js`) choose the role and pass only the verified
  `user.id` plus the raw query string.
- **Service** (`src/services/bookingQueryService.js`) validates the query,
  checks event ownership for the per-event endpoint, and shapes the response.
  It performs no writes.
- **Domain** (`src/domain/bookingQuery.js`) owns the pagination limits, the
  sort whitelist, the filter rule and the tie-break ordering.
- **Repositories** apply the scope and filters. For an organizer the ownership
  condition (`events.organizer_id = ?`) is part of the SQL `WHERE` clause, not a
  filter applied afterwards in JavaScript.

Every list returns `{ bookings, page, pageSize, hasMore }`. `page` starts at 1,
`pageSize` defaults to 20 and is capped at 100. The repository fetches
`pageSize + 1` rows so `hasMore` needs no second count query.

Dashboard rate limiting is deliberately **not** part of Build 10. The existing
limiters cover login and check-in only. A per-account or per-IP limiter for the
admin and organizer listings is recorded as a future security enhancement.

Listing order is `<sort column> <direction>, reference ASC`. Rows with a missing
value (an unpaid booking has no `paidAt`) sort last in both directions, and the
reference tie-break keeps pages stable.

Response fields are deliberately narrow. No dashboard returns the internal
booking row `id`, `organizerId`, `chargeId`, `operation`, `checkedInBy`,
password material or signing secrets. Organizer and admin rows add
`attendeeName` and `attendeeEmail` only. The admin route still accepts an
`organizerId` filter; the filter is applied in SQL and the id is never echoed.

### Indexes and the admin migration

Build 10 adds `bookings.event_id`, `(user_id, created_at)`,
`(event_id, created_at)` and `created_at` indexes. They are declared with
`CREATE INDEX IF NOT EXISTS`, so the existing startup migration adds them to an
older database without touching data.

The admin role is the one change SQLite cannot express with `ALTER TABLE`,
because `users.role` has a `CHECK` constraint. `src/db/connection.js` runs the
Build 9 start-up sequence first (`migrateSchema`: booking columns, then
`schema.sql`, then user columns, in one transaction) and only then rebuilds
`users`. The rebuild runs in its own transaction with foreign keys temporarily
disabled, copies every row in its original order, recreates any custom index or
trigger that belonged to `users`, renames the replacement, and runs
`PRAGMA foreign_key_check` before committing. A failure rolls back and leaves
the original table untouched.

The rebuild is only attempted when the existing `users` table is a real users
table whose role `CHECK` constraint does not list `admin`. That decision reads
the role constraint itself rather than searching the statement, because `admin`
can legitimately appear elsewhere — another column's default, or a comment
SQLite keeps in the stored definition — without the role being allowed; a
rebuild skipped for that reason would leave an admin that can never be
provisioned.

The rebuild copies a fixed list of the eight Build 9 columns, so it can neither
repair a table that is missing a required column nor keep a column it does not
know about. Both cases stop startup with an error that names the columns
(missing, or unknown) and states that nothing was changed. A table that is
missing information the rebuild needs cannot be migrated, and a table with an
extra column would lose that column and its data, so neither is silently
skipped or silently repaired.

This preflight runs before any persistent setting or schema change — before
`PRAGMA journal_mode = WAL`, which rewrites the database header, and before
`schema.sql`, which adds the Build 10 indexes. A refused database therefore
keeps its journal mode, its schema objects, its rows and its bytes. Once the
preflight passes, startup enables WAL and then runs the schema step; if the
users rebuild itself fails after that, its own transaction rolls back and leaves
the users table untouched (the additive Build 10 indexes from the schema step
remain, and they are harmless to Build 9).

**Operational precondition:** take a verified backup of the SQLite file before
opening an existing development database with Build 10 for the first time. The
migration is transactional and verified, but the backup is the recovery path if
the process is interrupted by the operating system. Build 10 was never run
against an existing local database during development; every migration test used
a temporary copy.
