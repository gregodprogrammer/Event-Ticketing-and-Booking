# API examples (Build 10)

Every call the API supports, with `curl`, in the order you would use them:
create, publish, book, pay. Start the server first:

```bash
npm start          # listens on http://localhost:3000
```

The full reference, where you can also try each call, is at http://localhost:3000/docs.html.

Since Build 5 the data is stored in SQLite (`data/ticketing.db`), so it survives
a restart. Run `npm run seed` once for a few sample events, or delete the
`data/` folder to start empty. Ids and booking references are new for every
event and booking: copy them from each response into the variables below.

Registration and login are public and return a JWT access token. Public
registration always creates an Attendee. Organizer tokens are not issued by a
public endpoint; they must come from an approved trusted provisioning process.
Existing events and bookings created under the old `x-user-id` placeholder
identity may not have corresponding login accounts. Their ownership was not
migrated or reassigned by this change.

```bash
ATTENDEE_TOKEN=paste-access-token-from-registration-or-login
ORGANIZER_TOKEN=paste-access-token-for-an-organizer-account
ADMIN_TOKEN=paste-access-token-for-a-provisioned-admin
```

Send protected requests with `Authorization: Bearer <token>`. Event creation,
tiers and publishing require an Organizer token. Booking operations require an
Attendee token. A supplied invalid token is rejected even on event details.

## Errors

Every error has the same shape:

```json
{ "error": { "code": "SOLD_OUT", "message": "Only 1 ticket(s) left in General" } }
```

| Code | Status | When |
|---|---|---|
| `VALIDATION`, `INVALID_JSON` | 400 | The input is missing or wrong |
| `INVALID_CREDENTIALS`, `UNAUTHENTICATED` | 401 | Invalid login credentials or missing/invalid Bearer token |
| `PAYMENT_DECLINED` | 402 | The mock card was declined. The booking stays pending |
| `FORBIDDEN` | 403 | Wrong role, not your event, or not your booking |
| `NOT_FOUND` | 404 | No such event, tier, booking or route |
| `SOLD_OUT`, `NOT_SOLD_OUT`, `ALREADY_ON_WAITLIST`, `BOOKING_EXPIRED`, `OFFER_EXPIRED`, `EVENT_STARTED`, `INVALID_STATE`, `INVALID_TRANSITION` | 409 | The request clashes with the current state |
| `REFUND_PENDING` | 503 | The refund provider did not confirm yet; retry cancellation to resume the same idempotent refund |

## 1. Create an event (organizer)

```bash
curl -s -X POST http://localhost:3000/api/events \
  -H 'content-type: application/json' -H "Authorization: Bearer $ORGANIZER_TOKEN" \
  -d '{"title":"Lagos Tech Meetup","city":"Lagos","venue":"Landmark Centre","startsAt":"2026-12-05T17:00:00Z"}'
```

`201` with the new draft event. Copy its id:

```bash
EVENT_ID=paste-the-id-here
```

## 2. Add a ticket tier (organizer)

`priceCents` is whole cents (or kobo): 500000 is 5,000.00.

```bash
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/tiers \
  -H 'content-type: application/json' -H "Authorization: Bearer $ORGANIZER_TOKEN" \
  -d '{"name":"General","priceCents":500000,"capacity":100}'
```

`201` with the tier, `sold: 0` and `seatsLeft: 100`. Copy its id:

```bash
TIER_ID=paste-the-id-here
```

## 3. Publish the event (organizer)

```bash
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/publish -H "Authorization: Bearer $ORGANIZER_TOKEN"
```

`200` with `"status":"published"`. An event with no tiers gets `409 INVALID_STATE`.

To take it off the public list again:

```bash
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/unpublish -H "Authorization: Bearer $ORGANIZER_TOKEN"
```

(Publish it again before you carry on.)

## 4. Search published events (anyone)

All query parameters are optional: `q` (title or venue), `city`, `from`, `to`
(a date-only `to` includes the whole day), `maxPriceCents`, `onlyAvailable=true`,
and `sort` = `date` (default), `price` or `availability`.

```bash
curl -s 'http://localhost:3000/api/events?city=lagos&maxPriceCents=600000&sort=price'
```

`200` with `{"events":[...]}`. Drafts are never listed.

## 5. View one event (published events are public)

```bash
curl -s http://localhost:3000/api/events/$EVENT_ID
```

`200` with the event and its tiers, including `seatsLeft` for each.
An Organizer may also send their Bearer token to view their own draft. Drafts
remain `404 NOT_FOUND` to attendees and other organizers.

## 6. Book tickets (attendee)

```bash
curl -s -X POST http://localhost:3000/api/bookings \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":2}"
```

`201` with a `pending` booking, its `amountCents` and its `reference`. Copy the reference:

```bash
REF=paste-the-reference-here
```

## 7. View a booking (the attendee who made it)

```bash
curl -s http://localhost:3000/api/bookings/$REF -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

## 8. Pay for a booking (the attendee who made it)

The mock gateway never sees a card number. It takes a payment token instead:
`tok_success` pays, `tok_declined` is declined.

A declined card (`402 PAYMENT_DECLINED`, the booking stays pending):

```bash
curl -s -X POST http://localhost:3000/api/bookings/$REF/pay \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d '{"paymentToken":"tok_declined"}'
```

A valid card (`200`, `"status":"paid"`):

```bash
curl -s -X POST http://localhost:3000/api/bookings/$REF/pay \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d '{"paymentToken":"tok_success"}'
```

Paying again gets `409 INVALID_TRANSITION`, and the card is not charged a second time.

## 9. Preview and cancel a paid booking (the attendee who made it)

For a paid booking, preview the policy result before confirming:

```bash
curl -s http://localhost:3000/api/bookings/$REF/refund-preview \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

`200` includes `refundAmountCents`, `percentage` and `policyTier`. The policy
returns 100% at least seven days before the event, 50% from two days to under
seven days, and 0% under two days. An event that has started returns
`409 EVENT_STARTED`.

Confirm cancellation:

```bash
curl -s -X POST http://localhost:3000/api/bookings/$REF/cancel -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

`200` returns the booking with `refundAmountCents`, `refundStatus`,
`refundReference` (when the gateway refunded money), and `refundedAt`. A
positive refund results in `"status":"refunded"`; a zero refund results in
`"status":"cancelled"`. The booking's seats are released once in either case.
Pending bookings can also be cancelled and return `"status":"cancelled"`.
Repeating a completed cancellation returns `409 INVALID_TRANSITION`.

## 10. Join a sold-out tier waitlist

```bash
curl -s -X POST http://localhost:3000/api/waitlist \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":1}"
```

`201` returns the entry id, queue position and status. An available tier
returns `409 NOT_SOLD_OUT`; a repeated active entry returns
`409 ALREADY_ON_WAITLIST`.

## 11. Retrieve and accept waitlist offers

Poll for active offers belonging to the authenticated attendee:

```bash
curl -s http://localhost:3000/api/waitlist/offers \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

The response is `{"offers":[...]}`; each offer includes `id`, `tierId`,
`quantity`, `status` and `expiresAt`. Retrieve one offer with
`GET /api/waitlist/offers/<id>`. Accept it before `expiresAt`:

```bash
curl -s -X POST http://localhost:3000/api/waitlist/offers/OFFER_ID/accept \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

`201` returns a pending booking. The offer's held seats are converted to that
booking without releasing and re-reserving the inventory. An expired offer
returns `409 OFFER_EXPIRED`; an offer belonging to another attendee returns
`403 FORBIDDEN`.

## Maintenance settings

The server runs the maintenance job on an unreferenced interval and stops it
when the server closes. Override these millisecond values with environment
variables when needed:

- `BOOKING_HOLD_DURATION_MS` (default 900000)
- `WAITLIST_OFFER_DURATION_MS` (default 600000)
- `MAINTENANCE_INTERVAL_MS` (default 30000)

## Health check

```bash
curl -s http://localhost:3000/health
```

## 12. Booking dashboards (Build 10)

Three read-only lists. Each returns the same envelope:

```json
{ "bookings": [], "page": 1, "pageSize": 20, "hasMore": false }
```

`page` starts at 1. `pageSize` defaults to 20 and is capped at 100. Filters:
`status`, `eventId`, `from`, `to`, `q` (reference prefix), `sort`
(`createdAt`, `paidAt`, `amountCents`), `order` (`asc`, `desc`). Unknown or
unsupported parameters are rejected with `VALIDATION`; they are never ignored.

### 12a. The attendee's own history

```bash
curl -s 'http://localhost:3000/api/bookings?status=paid&pageSize=20' \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

Only bookings made by that attendee are returned. `userId` and `organizerId`
are not accepted parameters on this route.

### 12b. An organizer's own events

```bash
curl -s 'http://localhost:3000/api/organizer/bookings' \
  -H "Authorization: Bearer $ORGANIZER_TOKEN"

curl -s "http://localhost:3000/api/organizer/events/$EVENT_ID/bookings" \
  -H "Authorization: Bearer $ORGANIZER_TOKEN"
```

The organizer comes from the token. Another organizer's event is rejected with
`403 FORBIDDEN`; an event that does not exist is `404 NOT_FOUND`. Rows include
`attendeeName` and `attendeeEmail` for event administration.

### 12c. Platform-wide, admin only

Provision an admin once, out of band:

```bash
NODE_ENV=development \
ADMIN_NAME='Platform Admin' \
ADMIN_EMAIL='admin@example.test' \
ADMIN_PASSWORD='a-long-admin-password' \
npm run create:admin
```

Then log in with that account and use the token:

```bash
curl -s 'http://localhost:3000/api/admin/bookings?organizerId=ORG_ID&status=paid&page=1' \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Admin rows add `attendeeName` and `attendeeEmail`. The `organizerId` filter is
accepted, but the organizer id is never returned. No dashboard returns
`organizerId`, `chargeId`, `operation`, the internal booking row id, passwords or
signing secrets. Attendee and organizer accounts receive `403 FORBIDDEN` here.
