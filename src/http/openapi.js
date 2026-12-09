// The API description in OpenAPI 3.1 format, served at GET /openapi.json.
// public/docs.html turns it into the readable docs at /docs.html.
// When you add or change a route in routes.js, change it here too:
// test/openapi.test.js fails if a documented route does not exist.

const json = (schema) => ({ content: { 'application/json': { schema } } });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

const errorResponse = (description, codes) => ({
  description: `${description} Possible codes: ${codes.map((code) => `\`${code}\``).join(', ')}.`,
  ...json(ref('Error')),
});

const asOrganizer = [{ BearerAuth: [] }];
const asAttendee = [{ BearerAuth: [] }];
const anyone = [];
const optionallyAuthenticated = [{}, { BearerAuth: [] }];
const eventIdParam = { name: 'id', in: 'path', required: true, description: 'Event id', schema: { type: 'string' } };
const referenceParam = {
  name: 'reference',
  in: 'path',
  required: true,
  description: 'Booking reference, for example `A4WMMBBT`',
  schema: { type: 'string' },
};

const errors = {
  validation: errorResponse('The input is missing or wrong.', ['VALIDATION', 'INVALID_JSON']),
  unauthenticated: errorResponse('The Bearer access token is missing or invalid.', ['UNAUTHENTICATED']),
  invalidCredentials: errorResponse('The email or password is incorrect.', ['INVALID_CREDENTIALS']),
  forbidden: errorResponse('You do not have the required role or ownership permission.', ['FORBIDDEN']),
  notFound: errorResponse('It does not exist (or is a draft you cannot see).', ['NOT_FOUND']),
  internal: errorResponse('An unexpected internal error occurred.', ['INTERNAL_ERROR']),
};

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Event Ticketing API',
    version: '0.9.0',
    description: [
      'Create accounts, log in, create events and ticket tiers, publish them, search, book, pay with a mock card, cancel with refunds, and join timed waitlists.',
      '',
      'Since Build 5, data is stored in **SQLite** (`data/ticketing.db`) and survives a restart. When many people book the last seats at the same moment, exactly enough of them succeed and the rest get `SOLD_OUT`.',
      '',
      '**Authentication.** Register or log in to receive a JWT access token. Protected event operations require the Organizer role; booking operations require the Attendee role. Public registration creates Attendee accounts only.',
      '',
      '**Money** is always a whole number of the smallest unit (kobo or cents): `500000` is 5,000.00.',
      '',
      '**Errors** always have the same shape: `{ "error": { "code": "SOLD_OUT", "message": "..." } }`.',
    ].join('\n'),
  },
  servers: [{ url: '/', description: 'This server' }],
  tags: [
    { name: 'Authentication', description: 'Register attendee accounts and log in.' },
    { name: 'Staff', description: 'Organizer-controlled Staff provisioning.' },
    { name: 'Events', description: 'Organizers create and publish events. Anyone can search published ones.' },
    { name: 'Bookings', description: 'Attendees book, pay and cancel. Only the person who made a booking can see or change it.' },
    { name: 'Waitlist', description: 'Attendees join FIFO waitlists and accept time-limited seat offers.' },
    { name: 'System' },
  ],
  paths: {
    '/api/auth/register': {
      post: {
        tags: ['Authentication'],
        summary: 'Register an attendee account',
        operationId: 'register',
        security: anyone,
        requestBody: { required: true, ...json(ref('RegisterRequest')) },
        responses: {
          201: { description: 'The new account and access token.', ...json(ref('AuthResponse')) },
          400: errors.validation,
          409: errorResponse('The email is already registered.', ['EMAIL_TAKEN']),
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Authentication'],
        summary: 'Log in',
        operationId: 'login',
        security: anyone,
        requestBody: { required: true, ...json(ref('LoginRequest')) },
        responses: {
          200: { description: 'The account and access token.', ...json(ref('AuthResponse')) },
          400: errors.validation,
          401: errors.invalidCredentials,
        },
      },
    },
    '/api/auth/activate': {
      post: {
        tags: ['Authentication'],
        summary: 'Activate an invited Staff account',
        description: 'Public endpoint. A valid invitation token activates the Staff account. Activation does not log the Staff member in or issue an access token.',
        operationId: 'activateStaff',
        security: anyone,
        requestBody: { required: true, ...json(ref('ActivateStaffRequest')) },
        responses: {
          200: { description: 'The activated Staff user, without an access token.', ...json(ref('ActivationResponse')) },
          400: errorResponse('The input is invalid or the invitation cannot be used.', ['VALIDATION', 'INVALID_INVITATION']),
          500: errors.internal,
        },
      },
    },
    '/api/staff': {
      post: {
        tags: ['Staff'],
        summary: 'Provision a Staff account',
        description: 'Requires an authenticated, active Organizer. Creates a pending Staff account and returns its invitation token once.',
        operationId: 'createStaff',
        security: asOrganizer,
        requestBody: { required: true, ...json(ref('NewStaff')) },
        responses: {
          201: { description: 'The pending Staff summary, invitation token, and expiry time.', ...json(ref('StaffProvisionResponse')) },
          400: errors.validation,
          401: errors.unauthenticated,
          403: errors.forbidden,
          409: errorResponse('The email is already registered.', ['EMAIL_TAKEN']),
          500: errors.internal,
        },
      },
    },
    '/api/staff/{staffId}/events/{eventId}': {
      post: {
        tags: ['Staff'],
        summary: 'Assign Staff to an event',
        description: 'Requires an authenticated, active Organizer. The Organizer can assign only an active Staff account they created to an event they own.',
        operationId: 'assignStaffToEvent',
        security: asOrganizer,
        parameters: [
          {
            name: 'staffId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'eventId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          201: {
            description: 'Staff successfully assigned to the event.',
            ...json(ref('StaffEventAssignment')),
          },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errorResponse('Staff account or event was not found.', ['NOT_FOUND']),
          409: errorResponse('Staff is already assigned to this event.', ['ASSIGNMENT_EXISTS']),
          500: errors.internal,
        },
      },
    },
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Health check',
        operationId: 'health',
        security: anyone,
        responses: { 200: { description: 'The server is up.', ...json({ type: 'object', properties: { status: { const: 'ok' } } }) } },
      },
    },
    '/openapi.json': {
      get: {
        tags: ['System'],
        summary: 'OpenAPI document',
        operationId: 'getOpenApiDocument',
        security: anyone,
        responses: {
          200: { description: 'The OpenAPI 3.1 document.', ...json({ type: 'object' }) },
        },
      },
    },
    '/api/events': {
      post: {
        tags: ['Events'],
        summary: 'Create an event',
        description: 'Requires the Organizer role. Creates a **draft** event owned by the authenticated organizer. Drafts are not on the public list. (S02)',
        operationId: 'createEvent',
        security: asOrganizer,
        requestBody: { required: true, ...json(ref('NewEvent')) },
        responses: {
          201: { description: 'The new draft event.', ...json(ref('EventDetail')) },
          400: errors.validation,
          401: errors.unauthenticated,
          403: errors.forbidden,
        },
      },
      get: {
        tags: ['Events'],
        summary: 'Search published events',
        description: 'Search, filter and sort **published** events. Every parameter is optional. (S05)',
        operationId: 'searchEvents',
        security: anyone,
        parameters: [
          { name: 'q', in: 'query', description: 'Text in the title or venue, ignoring case.', schema: { type: 'string' } },
          { name: 'city', in: 'query', description: 'Exact city, ignoring case.', schema: { type: 'string' }, example: 'lagos' },
          { name: 'from', in: 'query', description: 'Earliest start, inclusive.', schema: { type: 'string', format: 'date' } },
          {
            name: 'to',
            in: 'query',
            description: 'Latest start, inclusive. A date-only value includes the whole day.',
            schema: { type: 'string', format: 'date' },
          },
          {
            name: 'maxPriceCents',
            in: 'query',
            description: 'Cheapest tier must cost at most this. Events with no tiers are left out.',
            schema: { type: 'integer', minimum: 0 },
          },
          { name: 'onlyAvailable', in: 'query', description: 'Only events with seats left.', schema: { type: 'boolean' } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['date', 'price', 'availability'], default: 'date' } },
        ],
        responses: {
          200: {
            description: 'Matching events. Ties are broken by title, then id.',
            ...json({ type: 'object', properties: { events: { type: 'array', items: ref('EventSummary') } } }),
          },
          400: errors.validation,
        },
      },
    },
    '/api/events/{id}': {
      get: {
        tags: ['Events'],
        summary: 'View an event',
        description: 'Published events are public. An authenticated Organizer can view their own draft; other users cannot view drafts. Supplying an invalid Bearer token returns 401. Includes each tier with its seats left.',
        operationId: 'getEvent',
        security: optionallyAuthenticated,
        parameters: [eventIdParam],
        responses: {
          200: { description: 'The event and its tiers.', ...json(ref('EventDetail')) },
          401: errors.unauthenticated,
          404: errors.notFound,
        },
      },
    },
    '/api/events/{id}/tiers': {
      post: {
        tags: ['Events'],
        summary: 'Add a ticket tier',
        description: 'Requires the Organizer role. Only the event owner can add tiers. (S03)',
        operationId: 'addTier',
        security: asOrganizer,
        parameters: [eventIdParam],
        requestBody: { required: true, ...json(ref('NewTier')) },
        responses: {
          201: { description: 'The new tier, with 0 sold.', ...json(ref('Tier')) },
          400: errors.validation,
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
        },
      },
    },
    '/api/events/{id}/publish': {
      post: {
        tags: ['Events'],
        summary: 'Publish an event',
        description: 'Requires the Organizer role. Puts the event on the public list. It needs at least one tier. (S04)',
        operationId: 'publishEvent',
        security: asOrganizer,
        parameters: [eventIdParam],
        responses: {
          200: { description: 'The published event.', ...json(ref('EventDetail')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The event has no tiers.', ['INVALID_STATE']),
        },
      },
    },
    '/api/events/{id}/unpublish': {
      post: {
        tags: ['Events'],
        summary: 'Unpublish an event',
        description: 'Requires the Organizer role. Takes the event off the public list and makes it a draft again. (S04)',
        operationId: 'unpublishEvent',
        security: asOrganizer,
        parameters: [eventIdParam],
        responses: {
          200: { description: 'The event, now a draft.', ...json(ref('EventDetail')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
        },
      },
    },
    '/api/bookings': {
      post: {
        tags: ['Bookings'],
        summary: 'Book tickets',
        description: 'Requires the Attendee role. Holds seats in a tier of a published event. The booking starts as `pending`. (S06)',
        operationId: 'book',
        security: asAttendee,
        requestBody: { required: true, ...json(ref('NewBooking')) },
        responses: {
          201: { description: 'The pending booking.', ...json(ref('Booking')) },
          400: errors.validation,
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('Not enough seats left, or the event is not published.', ['SOLD_OUT', 'INVALID_STATE']),
        },
      },
    },
    '/api/bookings/{reference}': {
      get: {
        tags: ['Bookings'],
        summary: 'View a booking',
        description: 'Requires the Attendee role. Only the attendee who made the booking can view it.',
        operationId: 'getBooking',
        security: asAttendee,
        parameters: [referenceParam],
        responses: {
          200: { description: 'The booking.', ...json(ref('Booking')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
        },
      },
    },
    '/api/bookings/{reference}/pay': {
      post: {
        tags: ['Bookings'],
        summary: 'Pay for a booking (mock)',
        description: [
          'Requires the Attendee role. Pays a `pending` booking with a mock payment token. No card number is ever sent. (S07)',
          '',
          '- `tok_success` pays.',
          '- `tok_declined` is declined: you get `402 PAYMENT_DECLINED`, the booking stays pending, and you can try again.',
          '',
          'Paying a paid or cancelled booking is refused with `INVALID_TRANSITION`, and the card is never charged twice.',
        ].join('\n'),
        operationId: 'pay',
        security: asAttendee,
        parameters: [referenceParam],
        requestBody: {
          required: true,
          ...json({
            type: 'object',
            required: ['paymentToken'],
            properties: { paymentToken: { type: 'string', enum: ['tok_success', 'tok_declined'] } },
          }),
        },
        responses: {
          200: { description: 'The booking, now paid.', ...json(ref('Booking')) },
          400: errors.validation,
          401: errors.unauthenticated,
          402: errorResponse('The mock card was declined.', ['PAYMENT_DECLINED']),
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The booking is already paid, cancelled, or expired.', ['BOOKING_EXPIRED', 'INVALID_TRANSITION']),
        },
      },
    },
    '/api/bookings/{reference}/ticket': {
        get: {
          tags: ['Bookings'],
          summary: 'Retrieve a signed ticket',
          description: 'Requires the booking owner and Attendee role. Usable tickets are returned only for paid bookings. The signing secret is never returned or accepted from the browser.',
          operationId: 'getTicket',
          security: asAttendee,
          parameters: [referenceParam],
          responses: {
            200: {
              description: 'The stable signed ticket code and a backend-rendered PNG QR image.',
              ...json({
                type: 'object',
                required: ['reference', 'eventId', 'quantity', 'status', 'ticketCode', 'qrDataUrl'],
                properties: {
                  reference: { type: 'string' },
                  eventId: { type: 'string' },
                  eventTitle: { type: 'string' },
                  quantity: { type: 'integer' },
                  status: { type: 'string', enum: ['paid'] },
                  paidAt: { type: 'string' },
                  ticketCode: { type: 'string' },
                  qrDataUrl: { type: 'string', format: 'data-url' },
                },
              }),
            },
            401: errors.unauthenticated,
            403: errors.forbidden,
            404: errors.notFound,
            409: errorResponse('The booking is not paid.', ['INVALID_STATE']),
          },
        },
    },
    '/api/checkin': {
        post: {
          tags: ['Staff'],
          summary: 'Check in a ticket',
          description: 'Requires an active Staff account assigned to the supplied event.',
          operationId: 'checkIn',
          security: [{ BearerAuth: [] }],
          requestBody: {
            required: true,
            ...json({
              type: 'object',
              required: ['ticketCode', 'eventId'],
              properties: {
                ticketCode: { type: 'string', description: 'Signed ticket code from the attendee ticket page.' },
                eventId: { type: 'string' },
              },
            }),
          },
          responses: {
            200: {
              description: 'The booking was admitted.',
              ...json({
                type: 'object',
                properties: {
                  status: { const: 'checked_in' },
                  reference: { type: 'string' },
                  eventId: { type: 'string' },
                  checkedInAt: { type: 'string' },
                  checkedInBy: { type: 'string' },
                },
              }),
            },
            400: errorResponse('The ticket code is malformed or forged.', ['INVALID_TICKET', 'VALIDATION']),
            401: errors.unauthenticated,
            403: errors.forbidden,
            429: errorResponse('Too many check-in attempts.', ['RATE_LIMITED']),
            409: errorResponse('The ticket cannot be admitted.', ['WRONG_EVENT', 'ALREADY_CHECKED_IN', 'INVALID_STATE']),
          },
        },
    },
    '/api/bookings/{reference}/cancel': {
      post: {
        tags: ['Bookings'],
        summary: 'Cancel a booking',
        description: 'Requires the Attendee role. Cancels a pending booking or cancels a paid booking using the time-based refund policy. Seats are released once and newly available seats may be offered to the waitlist.',
        operationId: 'cancel',
        security: asAttendee,
        parameters: [referenceParam],
        responses: {
          200: { description: 'The booking, now cancelled or refunded.', ...json(ref('CancellationResult')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The booking cannot be cancelled or the event has started.', ['EVENT_STARTED', 'INVALID_STATE', 'INVALID_TRANSITION']),
          503: errorResponse('The refund provider could not confirm the refund. Retry to resume the same idempotent refund.', ['REFUND_PENDING']),
        },
      },
    },
    '/api/bookings/{reference}/refund-preview': {
      get: {
        tags: ['Bookings'],
        summary: 'Preview a booking cancellation refund',
        description: 'Requires the Attendee role and booking ownership. Returns the current time-based refund calculation without changing the booking.',
        operationId: 'previewCancellation',
        security: asAttendee,
        parameters: [referenceParam],
        responses: {
          200: { description: 'The calculated refund preview.', ...json(ref('RefundPreview')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('Only a paid booking that has not entered cancellation can be previewed.', ['INVALID_STATE']),
        },
      },
    },
    '/api/waitlist': {
      post: {
        tags: ['Waitlist'],
        summary: 'Join a sold-out ticket tier waitlist',
        description: 'Requires the Attendee role. Entries are ordered FIFO. Only one active entry per attendee and tier is allowed.',
        operationId: 'joinWaitlist',
        security: asAttendee,
        requestBody: { required: true, ...json(ref('NewWaitlistEntry')) },
        responses: {
          201: { description: 'The new waitlist entry.', ...json(ref('WaitlistEntry')) },
          400: errors.validation,
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The tier is not sold out, the entry is a duplicate, or the event is not open.', ['ALREADY_ON_WAITLIST', 'INVALID_STATE', 'NOT_SOLD_OUT']),
        },
      },
    },
    '/api/waitlist/offers/{id}': {
      get: {
        tags: ['Waitlist'],
        summary: 'Retrieve a waitlist offer',
        description: 'Requires the Attendee role and ownership of the offer.',
        operationId: 'getWaitlistOffer',
        security: asAttendee,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'The offer status and acceptance deadline.', ...json(ref('WaitlistOffer')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
        },
      },
    },
    '/api/waitlist/offers': {
      get: {
        tags: ['Waitlist'],
        summary: 'List the attendee’s active waitlist offers',
        description: 'Requires the Attendee role. Only active offers belonging to the authenticated attendee are returned.',
        operationId: 'listWaitlistOffers',
        security: asAttendee,
        responses: {
          200: {
            description: 'The attendee’s active offers.',
            ...json({
              type: 'object',
              required: ['offers'],
              properties: { offers: { type: 'array', items: ref('WaitlistOffer') } },
            }),
          },
          401: errors.unauthenticated,
          403: errors.forbidden,
        },
      },
    },
    '/api/waitlist/offers/{id}/accept': {
      post: {
        tags: ['Waitlist'],
        summary: 'Accept a waitlist offer',
        description: 'Requires the Attendee role and ownership of an active, unexpired offer. Creates a pending booking using the already-held seats.',
        operationId: 'acceptWaitlistOffer',
        security: asAttendee,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          201: { description: 'The pending booking created from the offer.', ...json(ref('Booking')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The offer has expired or is no longer active.', ['INVALID_STATE', 'OFFER_EXPIRED']),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'JWT access token returned by registration or login. The token determines the authenticated user and role.',
      },
    },
    schemas: {
      RegisterRequest: {
        type: 'object',
        required: ['name', 'email', 'password'],
        properties: {
          name: { type: 'string', maxLength: 100 },
          email: { type: 'string', format: 'email', maxLength: 254 },
          password: { type: 'string', minLength: 8, maxLength: 1024 },
        },
      },
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email', maxLength: 254 },
          password: { type: 'string', minLength: 8, maxLength: 1024 },
        },
      },
      AuthResponse: {
        type: 'object',
        required: ['user', 'accessToken'],
        properties: {
          user: {
            type: 'object',
            required: ['id', 'name', 'email', 'role', 'createdAt'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              email: { type: 'string', format: 'email' },
              role: { type: 'string', enum: ['attendee', 'organizer', 'staff'] },
              createdAt: { type: 'string', format: 'date-time' },
            },
          },
          accessToken: { type: 'string' },
        },
      },
      ActivateStaffRequest: {
        type: 'object',
        required: ['invitationToken', 'password'],
        properties: {
          invitationToken: { type: 'string' },
          password: { type: 'string', minLength: 8, maxLength: 1024 },
        },
      },
      ActivationResponse: {
        type: 'object',
        required: ['user'],
        properties: { user: ref('ActivatedStaffUser') },
      },
      ActivatedStaffUser: {
        type: 'object',
        required: ['id', 'name', 'email', 'role', 'createdAt'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string', format: 'email' },
          role: { const: 'staff' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      NewStaff: {
        type: 'object',
        required: ['name', 'email'],
        properties: {
          name: { type: 'string', maxLength: 100 },
          email: { type: 'string', format: 'email', maxLength: 254 },
        },
      },
      StaffProvisionResponse: {
        type: 'object',
        required: ['staff', 'invitationToken', 'expiresAt'],
        properties: {
          staff: ref('StaffSummary'),
          invitationToken: { type: 'string' },
          expiresAt: { type: 'string', format: 'date-time' },
        },
      },
      StaffSummary: {
        type: 'object',
        required: ['id', 'name', 'email', 'role', 'status', 'createdAt'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string', format: 'email' },
          role: { const: 'staff' },
          status: { const: 'pending' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      StaffEventAssignment: {
        type: 'object',
        required: ['staffUserId', 'eventId', 'assignedAt'],
        properties: {
          staffUserId: { type: 'string' },
          eventId: { type: 'string' },
          assignedAt: { type: 'string', format: 'date-time' },
        },
      },
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'SOLD_OUT' },
              message: { type: 'string', example: 'Only 1 ticket(s) left in General' },
            },
          },
        },
      },
      NewEvent: {
        type: 'object',
        required: ['title', 'city', 'startsAt'],
        properties: {
          title: { type: 'string', example: 'Lagos Tech Meetup' },
          city: { type: 'string', example: 'Lagos' },
          venue: { type: 'string', example: 'Landmark Centre' },
          startsAt: { type: 'string', format: 'date-time', example: '2026-12-05T17:00:00Z' },
        },
      },
      EventSummary: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          city: { type: 'string' },
          venue: { type: 'string' },
          startsAt: { type: 'string', format: 'date-time' },
          status: { type: 'string', enum: ['draft', 'published'] },
          tierCount: { type: 'integer' },
          minPriceCents: { type: ['integer', 'null'], description: 'Price of the cheapest tier, or null with no tiers.' },
          seatsLeft: { type: 'integer', description: 'Seats left across all tiers.' },
        },
      },
      EventDetail: {
        allOf: [
          ref('EventSummary'),
          {
            type: 'object',
            properties: { organizerId: { type: 'string' }, tiers: { type: 'array', items: ref('Tier') } },
          },
        ],
      },
      NewTier: {
        type: 'object',
        required: ['name', 'priceCents', 'capacity'],
        properties: {
          name: { type: 'string', example: 'General' },
          priceCents: { type: 'integer', minimum: 0, example: 500000 },
          capacity: { type: 'integer', minimum: 1, example: 100 },
        },
      },
      Tier: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          eventId: { type: 'string' },
          name: { type: 'string' },
          priceCents: { type: 'integer' },
          capacity: { type: 'integer' },
          sold: { type: 'integer' },
          seatsLeft: { type: 'integer' },
        },
      },
      NewBooking: {
        type: 'object',
        required: ['tierId', 'quantity'],
        properties: { tierId: { type: 'string' }, quantity: { type: 'integer', minimum: 1, maximum: 10, example: 2 } },
      },
      Booking: {
        type: 'object',
        properties: {
          reference: { type: 'string', example: 'A4WMMBBT' },
          eventId: { type: 'string' },
          tierId: { type: 'string' },
          quantity: { type: 'integer' },
          amountCents: { type: 'integer', description: 'Tier price times quantity.' },
          status: { type: 'string', enum: ['pending', 'paid', 'cancelled', 'refunded', 'checked_in'] },
          createdAt: { type: 'string', format: 'date-time' },
          paidAt: { type: 'string', format: 'date-time' },
          cancelledAt: { type: 'string', format: 'date-time' },
          expiredAt: { type: 'string', format: 'date-time' },
        },
      },
      CancellationResult: {
        allOf: [
          ref('Booking'),
          {
            type: 'object',
            properties: {
              refundAmountCents: { type: 'integer', minimum: 0 },
              refundStatus: { type: 'string', enum: ['succeeded'] },
              refundReference: { type: ['string', 'null'] },
              refundedAt: { type: ['string', 'null'], format: 'date-time' },
            },
          },
        ],
      },
      RefundPreview: {
        type: 'object',
        required: ['reference', 'amountCents', 'startsAt', 'refundAmountCents', 'percentage', 'policyTier'],
        properties: {
          reference: { type: 'string' },
          amountCents: { type: 'integer', minimum: 0 },
          startsAt: { type: 'string', format: 'date-time' },
          refundAmountCents: { type: 'integer', minimum: 0 },
          percentage: { type: 'integer', enum: [0, 50, 100] },
          policyTier: { type: 'string', enum: ['none', 'partial', 'full'] },
        },
      },
      NewWaitlistEntry: {
        type: 'object',
        required: ['tierId', 'quantity'],
        properties: {
          tierId: { type: 'string' },
          quantity: { type: 'integer', minimum: 1, maximum: 10 },
        },
      },
      WaitlistEntry: {
        type: 'object',
        required: ['waitlistEntryId', 'tierId', 'quantity', 'position', 'status'],
        properties: {
          waitlistEntryId: { type: 'string' },
          tierId: { type: 'string' },
          quantity: { type: 'integer' },
          position: { type: 'integer' },
          status: { type: 'string', enum: ['waiting', 'offered'] },
        },
      },
      WaitlistOffer: {
        type: 'object',
        required: ['id', 'tierId', 'quantity', 'status', 'createdAt', 'expiresAt'],
        properties: {
          id: { type: 'string' },
          tierId: { type: 'string' },
          quantity: { type: 'integer' },
          status: { type: 'string', enum: ['offered', 'accepted', 'expired'] },
          createdAt: { type: 'string', format: 'date-time' },
          expiresAt: { type: 'string', format: 'date-time' },
          acceptedAt: { type: 'string', format: 'date-time' },
          expiredAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
};
