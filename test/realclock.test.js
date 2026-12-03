// -----------------------------------------------------------------------------
// The real clock (performance.now, setTimeout) sped up 2,000 times and a real
// local HTTP server standing for Zoho: an account is read once per interval
// (15 min here), never sooner, the token is reused, and nothing leaves after
// stop. Wide margins: a timer is late under load, never early.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../src/app.js';
import { REGIONS } from '../src/constants.js';
import { createMemoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './helpers/clock.js';
import { account, CALENDARS, timed } from './helpers/app.js';

const HOUR = 60 * 60_000;

test('real clock: an account read once every 15 min, nothing after stop', async (t) => {
  const clock = realClock({ speed: 2_000 });
  const requests = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    requests.push({
      path: u.pathname,
      auth: req.headers.authorization,
      ua: req.headers['user-agent'],
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (u.pathname === '/oauth/v2/token') {
      res.end(JSON.stringify({ access_token: 'real-clock-token-0001', expires_in: 3600 }));
      return;
    }
    if (u.pathname === '/api/v1/calendars') {
      res.end(JSON.stringify({ calendars: CALENDARS.slice(0, 1) }));
      return;
    }
    const s = clock.now() + 24 * HOUR;
    res.end(JSON.stringify({ events: [timed('ev@zoho', 'Réunion', s, s + HOUR)] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const gladys = createFakeGladys({
    selector: 'zoho-calendar',
    config: { sync_minutes: '15' },
    calendarAccounts: [account('alice')],
  });
  const app = new App({
    gladys,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: createMemoryStore(),
    fetchImpl: (url, init) =>
      fetch(String(url).replace(REGIONS.eu.accounts, base).replace(REGIONS.eu.calendar, base), {
        ...init,
        signal: AbortSignal.timeout(5000),
      }),
  });
  t.after(async () => {
    await app.stop();
    clock.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const spy = spyOn(app, 'syncUser', clock);
  await gladys.connect();
  await app.enqueue(() => app.connected());
  const gaps = await measurePeriod(spy, { count: 3, period: 15 * 60_000, timeoutMs: 20_000 });
  assert.equal(gaps.length, 2);
  const lists = () => requests.filter((r) => r.path === '/api/v1/calendars').length;
  const deadline = performance.now() + 10_000;
  while (lists() < 3 && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(lists(), 3, 'one read per period');
  assert.equal(requests.filter((r) => r.path === '/oauth/v2/token').length, 1, 'token reused');
  assert.match(requests[0].ua, /^gladys-zoho-calendar\//);
  assert.equal(requests[1].auth, 'Zoho-oauthtoken real-clock-token-0001');
  assert.ok(gladys.fake.calendarEvents.length >= 1);
  await app.stop();
  // A request already in flight at stop may still land: counted from here.
  await app.idle();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const count = requests.length;
  const timers = clock.timersSet;
  await clock.sleep(2 * HOUR);
  assert.equal(requests.length, count, 'no request after stop');
  assert.equal(clock.timersSet, timers, 'no timer after stop');
});
