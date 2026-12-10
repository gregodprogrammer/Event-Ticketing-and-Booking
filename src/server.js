import { pathToFileURL } from 'node:url';
import { createAppServer } from './http/app.js';
import { createAuthGuards } from './http/guards.js';
import { Router } from './http/router.js';
import { registerApiRoutes } from './http/routes.js';
import { createMaintenanceJob, startMaintenanceRunner } from './jobs/maintenance.js';
import { createMockPaymentGateway } from './lib/mockPaymentGateway.js';
import { createSqliteRepository } from './repositories/sqlite.js';
import { createAuthService } from './services/authService.js';
import { createBookingService } from './services/bookingService.js';
import { createBookingQueryService } from './services/bookingQueryService.js';
import { createEventService } from './services/eventService.js';
import { createStaffService } from './services/staffService.js';
import { createWaitlistService } from './services/waitlistService.js';
import { createCheckinService } from './services/checkinService.js';
import { createRateLimiter } from './lib/rateLimit.js';
import {
  ACCESS_TOKEN_SECRET,
  BOOKING_HOLD_DURATION_MS,
  DATABASE_PATH,
  MAINTENANCE_INTERVAL_MS,
  PORT,
  WAITLIST_OFFER_DURATION_MS,
  TICKET_TOKEN_SECRET,
  LOGIN_RATE_LIMIT,
  CHECKIN_RATE_LIMIT,
  RATE_LIMIT_WINDOW_MS,
} from './config.js';

// The one place where the layers are wired together. Tests call this too, and
// can pass in their own repository or payment gateway. With no repository, it
// uses an empty SQLite database in memory.
function createApplication({
  repository = createSqliteRepository(),
  paymentGateway = createMockPaymentGateway(),
  tokenSecret = ACCESS_TOKEN_SECRET,
  now = () => new Date(),
  bookingHoldDurationMs = BOOKING_HOLD_DURATION_MS,
  offerDurationMs = WAITLIST_OFFER_DURATION_MS,
  loginRateLimiter = createRateLimiter({
    limit: LOGIN_RATE_LIMIT,
    windowMs: RATE_LIMIT_WINDOW_MS,
  }),
  checkinRateLimiter = createRateLimiter({
    limit: CHECKIN_RATE_LIMIT,
    windowMs: RATE_LIMIT_WINDOW_MS,
  }),
} = {}) {
  const authService = createAuthService({ repository, tokenSecret });
  const authGuards = createAuthGuards({ repository, tokenSecret });
  const eventService = createEventService({ repository });
  const waitlistService = createWaitlistService({ repository, now, offerDurationMs });
  const bookingService = createBookingService({
    repository,
    paymentGateway,
    ticketTokenSecret: TICKET_TOKEN_SECRET,
    now,
    onSeatsFreed: waitlistService.offerAvailable,
  });
  const bookingQueryService = createBookingQueryService({ repository });
  const staffService = createStaffService({ repository });
  const checkinService = createCheckinService({
    repository,
    ticketTokenSecret: TICKET_TOKEN_SECRET,
    now,
  });
  const maintenanceJob = createMaintenanceJob({
    repository,
    bookingService,
    waitlistService,
    now,
    bookingHoldDurationMs,
  });
  const router = registerApiRoutes(new Router(), {
    authService,
    authGuards,
    eventService,
    bookingService,
    bookingQueryService,
    staffService,
    waitlistService,
    checkinService,
  });
  return {
    server: createAppServer({ router, loginRateLimiter, checkinRateLimiter }),
    maintenanceJob,
    repository,
  };
}

export function createTicketingServer(options = {}) {
  return createApplication(options).server;
}

// The real server keeps its data in a SQLite file, so it survives a restart.
export function startServer(port = PORT, databasePath = DATABASE_PATH) {
  const repository = createSqliteRepository({ path: databasePath });
  const { server, maintenanceJob } = createApplication({ repository });
  let stopMaintenance = () => {};
  server.on('close', () => {
    stopMaintenance();
    repository.close();
  });
  server.listen(port, () => {
    stopMaintenance = startMaintenanceRunner(maintenanceJob, {
      intervalMs: MAINTENANCE_INTERVAL_MS,
    });
    console.log(`Event ticketing server listening on port ${port}`);
    console.log(`Data is stored in ${databasePath}`);
  });

  const shutDown = () => server.close(() => process.exit(0));
  process.once('SIGINT', shutDown);
  process.once('SIGTERM', shutDown);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
