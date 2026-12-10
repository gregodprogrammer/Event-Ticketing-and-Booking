# Build 10: booking dashboards for attendees, organizers and admins

*Starts from the finished state of Build 9.*

**You deliver:** three read-only booking dashboards and a real platform admin
role: an attendee sees their own history, an organizer sees bookings for the
events they own, and an admin sees the whole platform with filters and
pagination. Existing booking, payment, refund, waitlist, ticket and QR check-in
behaviour is unchanged.

**You practise:** authorization by tenant, pagination and stable ordering,
query validation, additive SQL indexes, and a careful SQLite table rebuild.

**Done when**
- `npm test` passes, including regression tests for Build 8 refunds and waitlists
  and Build 9 QR and check-in.
- An attendee cannot see another attendee's booking through any dashboard.
- An organizer cannot see another organizer's event bookings (`FORBIDDEN`).
- An attendee or organizer receives `FORBIDDEN` from `/api/admin/bookings`.
- No route and no request body can grant the admin role.
- An existing Build 9 database opens, keeps all users, bookings and foreign
  keys, and then accepts an admin row.

## User stories in this build

### S17: As an attendee, I want my booking history, so that I can see everything I have booked

- **Given** attendee A has bookings and attendee B has bookings
  **When** A asks for `GET /api/bookings`
  **Then** only A's bookings are returned.
- **Given** A's bookings have different states and dates
  **When** A filters by `status`, `eventId`, a date range or a reference prefix
  **Then** only matching bookings come back.
- **Given** more bookings than one page
  **When** A asks for page 2 with `pageSize=2`
  **Then** the next two rows come back in the same order, with no gap and no duplicate.
- **Given** a bad or unsupported query parameter
  **When** A calls the endpoint
  **Then** it is rejected with `VALIDATION`.

### S18: As an organizer, I want the bookings for my events, so that I can run them

- **Given** organizer A owns an event with bookings
  **When** A asks for `GET /api/organizer/bookings`
  **Then** only bookings for A's events are returned, with attendee name and email.
- **Given** organizer B owns a different event
  **When** A asks for `GET /api/organizer/events/{B's event}/bookings`
  **Then** it is rejected with `FORBIDDEN`.
- **Given** an event id that does not exist
  **Then** the request is `NOT_FOUND`.
- **Given** an attendee
  **When** it calls either organizer route
  **Then** it is rejected with `FORBIDDEN`.

### S19: As an admin, I want platform-wide bookings, so that I can support attendees and organizers

- **Given** bookings from more than one organizer
  **When** an admin asks for `GET /api/admin/bookings`
  **Then** every booking is returned, newest first, in pages.
- **Given** an admin filters by organizer, attendee, event, status or date
  **Then** only matching bookings are returned.
- **Given** an attendee, organizer or staff account
  **When** it calls the admin route
  **Then** it is rejected with `FORBIDDEN`.
- **Given** no request path or body
  **Then** it can create an admin; administrators come from `npm run create:admin`.

## Design notes

- Identity always comes from the verified token and the database row, never from
  `userId`, `organizerId` or a role in the query or body. The admin route accepts
  an `organizerId` filter but never returns the organizer id.
- Ownership is part of the SQL `WHERE` clause, so pagination can never leak a row
  from another organizer.
- All four endpoints return `{ bookings, page, pageSize, hasMore }`; `pageSize`
  defaults to 20 and is capped at 100.
- Sorting is whitelisted, filters are parameterised, and the reference breaks
  every tie so pages are stable.
- The `users.role` CHECK constraint needs a table rebuild to admit `admin`; it is
  transactional, preserves row order, and verifies foreign keys before commit.

## Definition of done

The Definition of done in [user-stories.md](user-stories.md) applies. Build 10
also requires a migration test built from a copy of a Build 9 database.

[All milestones](milestones.md) · [Build 9](build-9.md)
