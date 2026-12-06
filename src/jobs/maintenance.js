export function createMaintenanceJob({
  repository,
  bookingService,
  waitlistService,
  now = () => new Date(),
  bookingHoldDurationMs = 15 * 60 * 1000,
}) {
  if (!Number.isSafeInteger(bookingHoldDurationMs) || bookingHoldDurationMs <= 0) {
    throw new TypeError('bookingHoldDurationMs must be a positive integer');
  }
  let running = false;

  return {
    async run() {
      if (running) return { skipped: true };
      running = true;
      try {
        const currentTime = now();
        const cutoff = new Date(currentTime.getTime() - bookingHoldDurationMs).toISOString();
        const expiredBookings = await repository.listExpiredPendingBookings(cutoff);
        let expiredBookingsCount = 0;
        for (const booking of expiredBookings) {
          const expired = await repository.cancelPendingBooking(
            booking.reference,
            currentTime.toISOString(),
            currentTime.toISOString(),
          );
          if (expired) {
            expiredBookingsCount += 1;
            await waitlistService.offerAvailable(expired.tierId);
          }
        }

        const expiredOffersCount = await waitlistService.expireDueOffers(currentTime);
        let createdOffersCount = 0;
        const tiersWithWaiting = await repository.listWaitlistTierIdsWithWaiting();
        for (const tierId of tiersWithWaiting) {
          if (await waitlistService.offerAvailable(tierId)) createdOffersCount += 1;
        }

        const recoveredRefundsCount = await bookingService.recoverPendingRefunds();
        return {
          skipped: false,
          expiredBookingsCount,
          expiredOffersCount,
          createdOffersCount,
          recoveredRefundsCount,
        };
      } finally {
        running = false;
      }
    },
  };
}

export function startMaintenanceRunner(
  maintenanceJob,
  {
    intervalMs = 30 * 1000,
    logger = console,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
  } = {},
) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
    throw new TypeError('intervalMs must be a positive integer');
  }
  let running = false;
  let stopped = false;

  function execute() {
    if (stopped || running) return Promise.resolve({ skipped: true });
    running = true;
    return maintenanceJob.run()
      .catch((error) => logger.error('Ticketing maintenance job failed', error))
      .finally(() => {
        running = false;
      });
  }

  const timer = setIntervalFn(() => {
    void execute();
  }, intervalMs);
  if (typeof timer?.unref === 'function') timer.unref();
  void execute();
  return () => {
    if (stopped) return;
    stopped = true;
    clearIntervalFn(timer);
  };
}
