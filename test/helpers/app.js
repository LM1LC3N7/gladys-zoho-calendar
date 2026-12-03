// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted Zoho (accounts server and
// Calendar API, answers shaped like the official documentation and the error
// bodies Zoho really sends) and a virtual clock (each read moves it 1 µs).
// No credential here has the format of a real Zoho one.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../../src/app.js';
import { REGIONS } from '../../src/constants.js';
import { registerHandlers } from '../../src/handlers.js';
import { createMemoryStore } from '../../src/store.js';
import { testClock } from './clock.js';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** Thursday 3 December 2026, 09:20 UTC. */
export const NOW = Date.parse('2026-12-03T09:20:00Z');

// Built at run time: nothing that looks like a real secret in the sources.
export const CLIENT_ID = ['test', 'client', 'id', 'alice'].join('-');
export const CLIENT_SECRET = ['test', 'secret', 'value', '42'].join('-');
export const REFRESH = ['test', 'refresh', 'token', 'alice', '0001'].join('-');

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const pad = (n, w = 2) => String(n).padStart(w, '0');
/** epoch ms -> 'yyyyMMddTHHmmss+0100' (Paris winter time), as Zoho writes it. */
export function zohoTime(ms, offsetMin = 60) {
  const d = new Date(ms + offsetMin * MINUTE);
  const sign = offsetMin < 0 ? '-' : '+';
  const o = Math.abs(offsetMin);
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}` +
    `${sign}${pad(Math.floor(o / 60))}${pad(o % 60)}`
  );
}
export const zohoDate = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

/** A timed instance, as listed with byinstance=true. */
export const timed = (uid, title, start, end, extra = {}) => ({
  uid,
  title,
  isallday: false,
  dateandtime: { timezone: 'Europe/Paris', start: zohoTime(start), end: zohoTime(end) },
  ...extra,
});
/** A full-day instance (end exclusive). */
export const allDay = (uid, title, day, days = 1) => ({
  uid,
  title,
  isallday: true,
  dateandtime: { timezone: 'Europe/Paris', start: zohoDate(day), end: zohoDate(day + days * DAY) },
});

const today = Math.floor(NOW / DAY) * DAY;
export const CALENDARS = [
  { uid: 'cal-uid-personal==', name: 'Personnel', color: '#8CBF40', category: 'own' },
  { uid: 'cal-uid-family==', name: 'Famille', color: 'not-a-colour', category: 'own' },
];
export function defaultEvents() {
  return {
    'cal-uid-personal==': [
      timed('ev-dentist@zoho', 'Dentiste', today + DAY + 8 * HOUR, today + DAY + 9 * HOUR, {
        location: '12 rue des Lilas',
      }),
      allDay('ev-holiday@zoho', 'Congés', today + 10 * DAY, 3),
    ],
    'cal-uid-family==': [
      timed('ev-weekly@zoho', 'Piscine', today + 2 * DAY + 17 * HOUR, today + 2 * DAY + 18 * HOUR),
      timed('ev-weekly@zoho', 'Piscine', today + 9 * DAY + 17 * HOUR, today + 9 * DAY + 18 * HOUR),
    ],
  };
}

/**
 * The fake Zoho: `zoho.token(request)`, `zoho.calendars(request)` and
 * `zoho.events(request)` may return a Response, a body, 'timeout' or undefined
 * (the default answer). `zoho.credentials` lists the accepted
 * { clientId, clientSecret, refreshToken }.
 */
export function createZoho(clock, regionKey = 'eu') {
  const region = REGIONS[regionKey];
  const zoho = {
    region,
    requests: [],
    credentials: [{ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: REFRESH }],
    calendarList: structuredClone(CALENDARS),
    eventsByCalendar: defaultEvents(),
    issued: new Set(),
    issuedCount: 0,
    token: undefined,
    calendars: undefined,
    events: undefined,
    count: (kind) => zoho.requests.filter((r) => !kind || r.kind === kind).length,
  };
  zoho.revokeTokens = () => zoho.issued.clear();
  zoho.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    let kind = 'other';
    let calendarUid;
    if (u.origin === region.accounts && u.pathname === '/oauth/v2/token') kind = 'token';
    else if (u.origin === region.calendar && u.pathname === '/api/v1/calendars') kind = 'calendars';
    else if (u.origin === region.calendar) {
      const m = /^\/api\/v1\/calendars\/([^/]+)\/events$/.exec(u.pathname);
      if (m) {
        kind = 'events';
        calendarUid = decodeURIComponent(m[1]);
      }
    }
    const form =
      typeof init.body === 'string' ? Object.fromEntries(new URLSearchParams(init.body)) : {};
    const request = {
      url: String(url),
      u,
      kind,
      calendarUid,
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      form,
      init,
      at: clock.now(),
    };
    zoho.requests.push(request);
    const handler = zoho[kind === 'other' ? 'none' : kind];
    const out = typeof handler === 'function' ? await handler(request) : undefined;
    if (out === 'timeout') {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    }
    if (out instanceof Response) return out;
    if (out !== undefined) return json(out);
    if (kind === 'other') return new Response('nope', { status: 404 });
    if (kind === 'token') {
      if (request.method !== 'POST' || form.grant_type !== 'refresh_token') {
        return json({ error: 'invalid_code' });
      }
      const known = zoho.credentials.find((c) => c.clientId === form.client_id);
      if (!known) return json({ error: 'invalid_client' });
      if (known.clientSecret !== form.client_secret)
        return json({ error: 'invalid_client_secret' });
      if (known.refreshToken !== form.refresh_token) return json({ error: 'invalid_code' });
      zoho.issuedCount += 1;
      const token = `tok-${zoho.issuedCount}-${'x'.repeat(12)}`;
      zoho.issued.add(token);
      return json({
        access_token: token,
        api_domain: 'https://api.zoho.example',
        token_type: 'Bearer',
        expires_in: 3600,
      });
    }
    const auth = String(request.headers.Authorization ?? '');
    const token = auth.startsWith('Zoho-oauthtoken ') ? auth.slice(16) : '';
    if (!zoho.issued.has(token)) {
      return json(
        {
          error: [
            {
              description: 'Invalid OAuth token.',
              error_code: 'INVALID_OAUTHTOKEN',
              message: 'INVALID_OAUTHTOKEN',
            },
          ],
        },
        401,
      );
    }
    if (kind === 'calendars') return json({ calendars: zoho.calendarList });
    const range = JSON.parse(u.searchParams.get('range'));
    const list = (zoho.eventsByCalendar[calendarUid] ?? []).filter((e) => {
      const start = (e.dateandtime?.start ?? '').slice(0, 8);
      return start >= range.start && start <= range.end;
    });
    return json({ events: list });
  };
  return zoho;
}

export const account = (user, extra = {}) => ({
  user: { selector: user, first_name: user, language: extra.language ?? 'fr' },
  config: {
    region: 'eu',
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    refresh_token: REFRESH,
    ...extra.config,
  },
});

export async function setup({
  store = createMemoryStore(),
  now = NOW,
  config = {},
  accounts = [account('alice')],
  calendars = [],
  start = true,
  clock = testClock({ start: now }),
} = {}) {
  const gladys = createFakeGladys({
    selector: 'zoho-calendar',
    config,
    calendarAccounts: accounts,
    calendars,
  });
  const zoho = createZoho(clock);
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  const logger = { info: log, warn: log, error: log, debug: log };
  const app = new App({
    gladys,
    logger,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: zoho.fetch,
  });
  registerHandlers(gladys, app, logger);
  // A storm of requests (a broken back-off) fails the test at once, never hangs it.
  clock.between = async () => {
    if (zoho.requests.length > 2000) throw new Error('request storm: over 2,000 requests');
    await app.idle();
  };
  const wait = async (ms) => {
    await app.idle();
    await clock.advance(ms);
    await app.idle();
  };
  if (start) {
    await gladys.connect();
    await wait(0);
    await wait(10 * SECOND);
  }
  const status = () => gladys.fake.connectionStatus;
  const statusText = () => status()?.message?.en ?? '';
  const events = (user = 'alice') =>
    gladys.fake.calendarEvents.filter((e) =>
      e.calendar_external_id.startsWith(`ext:zoho-calendar:${user}:`),
    );
  return { app, gladys, clock, store, zoho, wait, lines, status, statusText, events, logger };
}

/** Stops the app and lets everything settle (t.after). */
export async function teardown(env) {
  await env.app.stop();
  await env.app.idle();
}
