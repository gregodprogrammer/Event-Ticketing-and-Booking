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
  { authService, authGuards, eventService, bookingService, staffService },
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

  router.post(
    '/api/bookings/:reference/cancel',
    requireRole(['attendee'], async ({ params, user }) => ({
      status: 200,
      body: await bookingService.cancel(user.id, params.reference),
    })),
  );

  return router;
}
