// API routes. Each handler only translates HTTP into a service call and the
// result back into HTTP. No business rules here.

import { openApiDocument } from './openapi.js';

// Query strings are always text. Turn the number and flag fields into real
// types, and let the domain rules decide whether they are valid.
function toNumber(value) {
  return value === undefined || value === '' ? undefined : Number(value);
}

function searchCriteria(query) {
  return {
    q: query.q,
    city: query.city,
    from: query.from,
    to: query.to,
    maxPriceCents: toNumber(query.maxPriceCents),
    onlyAvailable: query.onlyAvailable === 'true' || query.onlyAvailable === '1',
  };
}

export function registerApiRoutes(
  router,
  {
    authService,
    authGuards,
    eventService,
    bookingService,
    bookingQueryService,
    staffService,
    waitlistService,
    checkinService,
  },
) {
  const { requireRole, withOptionalUser } = authGuards;
  router.get('/openapi.json', () => ({ status: 200, body: openApiDocument }));

  router.post('/api/auth/register', async ({ body }) => ({
    status: 201,
    body: await authService.register(body),
  }));

  router.post('/api/auth/login', async ({ body }) => ({
    status: 200,
    body: await authService.login(body),
  }));

  router.post('/api/auth/activate', async ({ body }) => ({
    status: 200,
    body: await authService.activateStaff(body),
  }));

  router.post(
    '/api/staff',
    requireRole(['organizer'], async ({ body, user }) => ({
      status: 201,
      body: await staffService.createStaff(user.id, body),
    })),
  );
  router.post(
    '/api/staff/:staffId/invitation',
    requireRole(['organizer'], async ({ params, user }) => ({
      status: 200,
      body: await staffService.renewStaffInvitation(
        user.id,
        params.staffId,
      ),
    })),
  );
  router.post(
    '/api/staff/:staffId/events/:eventId',
    requireRole(['organizer'], async ({ params, user }) => ({
      status: 201,
      body: await staffService.assignStaffToEvent(
        user.id,
        params.staffId,
        params.eventId,
      ),
    })),
  );

  router.post(
    '/api/events',
    requireRole(['organizer'], async ({ body, user }) => ({
      status: 201,
      body: await eventService.createEvent(user.id, body),
    })),
  );

  router.get('/api/events', async ({ query }) => ({
    status: 200,
    body: { events: await eventService.searchPublishedEvents(searchCriteria(query), query.sort || 'date') },
  }));

  router.get(
    '/api/events/:id',
    withOptionalUser(async ({ params, user }) => ({
      status: 200,
      body: await eventService.getEvent(user, params.id),
    })),
  );

  router.post(
    '/api/events/:id/tiers',
    requireRole(['organizer'], async ({ params, body, user }) => ({
      status: 201,
      body: await eventService.addTier(user.id, params.id, body),
    })),
  );

  router.post(
    '/api/events/:id/publish',
    requireRole(['organizer'], async ({ params, user }) => ({
      status: 200,
      body: await eventService.publishEvent(user.id, params.id),
    })),
  );

  router.post(
    '/api/events/:id/unpublish',
    requireRole(['organizer'], async ({ params, user }) => ({
      status: 200,
      body: await eventService.unpublishEvent(user.id, params.id),
    })),
  );

  // Build 10: bookings across the events this organizer owns.
  router.get(
    '/api/organizer/bookings',
    requireRole(['organizer'], async ({ query, user }) => ({
      status: 200,
      body: await bookingQueryService.listOrganizerBookings(user.id, query),
    })),
  );

  // Build 10: bookings for one owned event. A different organizer gets FORBIDDEN.
  router.get(
    '/api/organizer/events/:eventId/bookings',
    requireRole(['organizer'], async ({ params, query, user }) => ({
      status: 200,
      body: await bookingQueryService.listOrganizerEventBookings(
        user.id,
        params.eventId,
        query,
      ),
    })),
  );

  // Build 10: the authenticated attendee's own booking history. The attendee id
  // comes from the verified token and database row, never from the query.
  router.get(
    '/api/bookings',
    requireRole(['attendee'], async ({ query, user }) => ({
      status: 200,
      body: await bookingQueryService.listOwnBookings(user.id, query),
    })),
  );

  router.post(
    '/api/bookings',
    requireRole(['attendee'], async ({ body, user }) => ({
      status: 201,
      body: await bookingService.book(user.id, body),
    })),
  );

  router.get(
    '/api/bookings/:reference',
    requireRole(['attendee'], async ({ params, user }) => ({
      status: 200,
      body: await bookingService.getBooking(user.id, params.reference),
    })),
  );

  router.post(
    '/api/bookings/:reference/pay',
    requireRole(['attendee'], async ({ params, body, user }) => ({
      status: 200,
      body: await bookingService.pay(user.id, params.reference, body),
    })),
  );

  router.get(
    '/api/bookings/:reference/ticket',
    requireRole(['attendee'], async ({ params, user }) => ({
      status: 200,
      body: await bookingService.getTicket(user.id, params.reference),
    })),
  );

  router.post(
    '/api/checkin',
    requireRole(['staff'], async ({ body, user }) => ({
      status: 200,
      body: await checkinService.checkIn(user.id, body),
    })),
  );

  router.get(
    '/api/bookings/:reference/refund-preview',
    requireRole(['attendee'], async ({ params, user }) => ({
      status: 200,
      body: await bookingService.previewCancellation(user.id, params.reference),
    })),
  );

  router.post(
    '/api/bookings/:reference/cancel',
    requireRole(['attendee'], async ({ params, user }) => ({
      status: 200,
      body: await bookingService.cancel(user.id, params.reference),
    })),
  );

  router.post(
    '/api/waitlist',
    requireRole(['attendee'], async ({ body, user }) => ({
      status: 201,
      body: await waitlistService.join(user.id, body),
    })),
  );

  router.get(
    '/api/waitlist/offers',
    requireRole(['attendee'], async ({ user }) => ({
      status: 200,
      body: { offers: await waitlistService.listMyOffers(user.id) },
    })),
  );

  router.get(
    '/api/waitlist/offers/:id',
    requireRole(['attendee'], async ({ params, user }) => ({
      status: 200,
      body: await waitlistService.getOffer(user.id, params.id),
    })),
  );

  router.post(
    '/api/waitlist/offers/:id/accept',
    requireRole(['attendee'], async ({ params, user }) => ({
      status: 201,
      body: await waitlistService.acceptOffer(user.id, params.id),
    })),
  );

  // Build 10: platform-wide booking information, admin only. There is no route
  // that grants this role; administrators are provisioned out of band.
  router.get(
    '/api/admin/bookings',
    requireRole(['admin'], async ({ query, user }) => ({
      status: 200,
      body: await bookingQueryService.listPlatformBookings(user.id, query),
    })),
  );

  return router;
}
