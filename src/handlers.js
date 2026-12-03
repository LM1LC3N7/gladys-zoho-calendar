// -----------------------------------------------------------------------------
// The SDK handlers, wired to the app. Shared by index.js and the tests, so the
// tests run the exact wiring of the container. Every handler is registered
// before connect(). Read only: nothing is ever written back to Zoho.
// -----------------------------------------------------------------------------

export function registerHandlers(gladys, app, logger) {
  // Configuration saved by the administrator (interval, days ahead).
  gladys.onConfigUpdated((config) => app.configure(config));

  // A user enabled, disabled or changed their account, or toggled a calendar.
  gladys.onCalendarAccountUpdated((user) => app.accountUpdated(user));

  // Every connection (the first one and each reconnection): /data once, the
  // configuration and the accounts read again (retried for ever), the
  // calendars pushed again from the last reads.
  gladys.on('connected', () =>
    app
      .enqueue(() => app.connected())
      .catch((err) => {
        logger?.error(`Start failed (${err?.name ?? 'Error'})`);
      }),
  );
  gladys.on('disconnected', () => {
    app.stop().catch((err) => logger?.error(`Stop failed (${err?.name ?? 'Error'})`));
  });
  gladys.handleShutdown(() => app.stop());
}
