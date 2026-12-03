// -----------------------------------------------------------------------------
// The pieces on their own: account checks, date parsing, the token answers,
// the HTTP bounds.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAccount, normalizeConfig } from '../src/config.js';
import { REGIONS } from '../src/constants.js';
import { readBounded, request, retryAfterMs } from '../src/http.js';
import {
  cleanText,
  listEvents,
  parseCalendar,
  parseDate,
  parseEvent,
  parseTimed,
  renewToken,
} from '../src/zoho.js';
import { describe } from '../src/i18n.js';
import { json } from './helpers/app.js';

const region = REGIONS.eu;
const opts = { calendarHost: region.calendar, untitled: '(no title)' };
const account = {
  clientId: ['test', 'id'].join('-'),
  clientSecret: ['test', 'secret'].join('-'),
  refreshToken: ['test', 'refresh', 'token'].join('-'),
};

test('the configuration: defaults and choices only', () => {
  assert.deepEqual(normalizeConfig({}), { interval: 30 * 60_000, daysAhead: 62 });
  assert.deepEqual(normalizeConfig({ sync_minutes: '15', days_ahead: 365 }), {
    interval: 15 * 60_000,
    daysAhead: 365,
  });
  assert.deepEqual(normalizeConfig({ sync_minutes: '1', days_ahead: '9999' }), {
    interval: 30 * 60_000,
    daysAhead: 62,
  });
});

test('an account: required fields, no control character, region from the list', () => {
  const ok = { client_id: 'abcde', client_secret: 'secret-1', refresh_token: 'refresh-token-1' };
  assert.equal(normalizeAccount(ok).account.region, REGIONS.com);
  assert.equal(normalizeAccount({ ...ok, region: 'eu' }).account.region, REGIONS.eu);
  assert.deepEqual(normalizeAccount({ ...ok, region: 'cn' }), {
    ok: false,
    problem: 'invalid',
    field: 'region',
  });
  assert.equal(normalizeAccount({ ...ok, region: '__proto__' }).ok, false);
  assert.equal(normalizeAccount({ ...ok, client_secret: '' }).problem, 'missing');
  assert.equal(normalizeAccount({ ...ok, client_secret: null }).problem, 'missing');
  assert.equal(normalizeAccount({ ...ok, refresh_token: 'short' }).problem, 'invalid');
  assert.equal(
    normalizeAccount({ ...ok, refresh_token: 'refresh-token\r\nX: 1' }).problem,
    'invalid',
  );
  assert.equal(normalizeAccount({ ...ok, client_id: 'with space' }).problem, 'invalid');
  assert.deepEqual(
    normalizeAccount({ ...ok, calendars: ' Perso , famille,perso ' }).account.names,
    ['perso', 'famille'],
  );
  assert.equal(
    normalizeAccount({ ...ok, calendars: Array.from({ length: 21 }, (_, i) => `c${i}`).join(',') })
      .problem,
    'invalid',
  );
  // A trimmed value: a pasted space never makes the token wrong.
  assert.equal(
    normalizeAccount({ ...ok, refresh_token: ' refresh-token-1 ' }).account.refreshToken,
    'refresh-token-1',
  );
});

test('date-times: the offset is applied, a time without offset is never guessed', () => {
  assert.equal(parseTimed('20261204T090000+0100'), Date.parse('2026-12-04T08:00:00Z'));
  assert.equal(parseTimed('20261204T090000Z'), Date.parse('2026-12-04T09:00:00Z'));
  assert.equal(parseTimed('20261204T090000-0530'), Date.parse('2026-12-04T14:30:00Z'));
  assert.equal(parseTimed('20261204T090000'), undefined);
  assert.equal(parseTimed('20260230T090000Z'), undefined);
  assert.equal(parseTimed('20261204T250000Z'), undefined);
  assert.equal(parseTimed('20261204T090000+1500'), undefined);
  assert.equal(parseTimed(20261204), undefined);
  assert.equal(parseDate('20261204'), Date.UTC(2026, 11, 4));
  assert.equal(parseDate('20261204T000000+0530'), Date.UTC(2026, 11, 4));
  assert.equal(parseDate('20261332'), undefined);
});

test('an instance: full day by calendar date, end exclusive, missing end covers the day', () => {
  const full = parseEvent(
    {
      uid: 'u1',
      title: 'Congés',
      isallday: true,
      dateandtime: { start: '20261210', end: '20261213' },
    },
    opts,
  );
  assert.equal(full.fullDay, true);
  assert.equal(full.end - full.start, 3 * 86_400_000);
  const one = parseEvent(
    { uid: 'u2', title: 'X', isallday: 'true', dateandtime: { start: '20261210' } },
    opts,
  );
  assert.equal(one.end - one.start, 86_400_000);
  const same = parseEvent(
    { uid: 'u2', title: 'X', isallday: true, dateandtime: { start: '20261210', end: '20261210' } },
    opts,
  );
  assert.equal(same.end - same.start, 86_400_000);
  // Timed: no offset -> left out; end before start -> a point in time.
  assert.equal(
    parseEvent({ uid: 'u3', start: '20261210T090000', end: '20261210T100000' }, opts),
    undefined,
  );
  const point = parseEvent(
    { uid: 'u4', dateandtime: { start: '20261210T090000Z', end: '20261210T080000Z' } },
    opts,
  );
  assert.equal(point.end, point.start);
  assert.equal(point.name, '(no title)');
  // Too long, no uid: left out.
  assert.equal(
    parseEvent(
      { uid: 'u5', dateandtime: { start: '20261210T090000Z', end: '20281210T090000Z' } },
      opts,
    ),
    undefined,
  );
  assert.equal(parseEvent({ dateandtime: { start: '20261210T090000Z' } }, opts), undefined);
  // Two instances of one uid differ by their start.
  const a = parseEvent({ uid: 'r', dateandtime: { start: '20261210T090000Z' } }, opts);
  const b = parseEvent({ uid: 'r', dateandtime: { start: '20261217T090000Z' } }, opts);
  assert.notEqual(a.id, b.id);
  assert.match(a.id, /^[0-9a-f]{24}-\d+$/);
});

test('texts are cleaned and bounded; links only to the Calendar host', () => {
  assert.equal(cleanText('  a\u0000b‮c\n d ', 100), 'a b c d');
  assert.equal([...cleanText('é'.repeat(300), 200)].length, 200);
  assert.equal(cleanText('   ', 10), undefined);
  const e = parseEvent(
    {
      uid: 'u',
      title: 'T',
      location: 'L'.repeat(600),
      viewEventURL: `${region.calendar}/event/1`,
      dateandtime: { start: '20261210T090000Z' },
    },
    opts,
  );
  assert.equal([...e.location].length, 500);
  assert.equal(e.url, `${region.calendar}/event/1`);
  for (const url of ['http://calendar.zoho.eu/x', 'https://evil.example/x', 'javascript:1']) {
    assert.equal(
      parseEvent({ uid: 'u', viewEventURL: url, dateandtime: { start: '20261210T090000Z' } }, opts)
        .url,
      undefined,
    );
  }
});

test('a calendar: uid checked, colour normalised or dropped, name bounded', () => {
  assert.deepEqual(parseCalendar({ uid: 'abc==', name: 'Perso', color: '#AABBCC' }), {
    uid: 'abc==',
    name: 'Perso',
    color: '#aabbcc',
  });
  assert.equal(parseCalendar({ uid: 'a', name: '', color: 'red' }).color, undefined);
  assert.equal(parseCalendar({ uid: 'a' }).name, 'Zoho Calendar');
  assert.equal(parseCalendar({ uid: 'a\nb' }), undefined);
  assert.equal(parseCalendar({ uid: '' }), undefined);
});

test('the token answer: refusals told apart from limits and garbage', async () => {
  const answer = (body, status = 200) => ({ fetchImpl: async () => json(body, status) });
  assert.deepEqual(await renewToken(region, account, answer({ error: 'invalid_code' })), {
    ok: false,
    refused: true,
    error: 'invalid_code',
  });
  assert.equal(
    (await renewToken(region, account, answer({ error: 'invalid_client' }))).refused,
    true,
  );
  assert.equal(
    (await renewToken(region, account, answer({ error: 'invalid_client' }, 400))).refused,
    true,
  );
  assert.equal(
    (await renewToken(region, account, answer({ error: 'Access Denied' }))).refused,
    false,
  );
  assert.equal((await renewToken(region, account, answer({ access_token: 'a b' }))).refused, false);
  assert.equal((await renewToken(region, account, answer([]))).refused, false);
  const ok = await renewToken(
    region,
    account,
    answer({ access_token: 'abc.def-123456', expires_in: 3600 }),
  );
  assert.deepEqual(ok, { ok: true, token: 'abc.def-123456', life: 3_600_000 });
  const odd = await renewToken(
    region,
    account,
    answer({ access_token: 'abc.def-123456', expires_in: 'x' }),
  );
  assert.equal(odd.life, 3_600_000);
  await assert.rejects(renewToken(region, account, answer({}, 503)), { code: 'server' });
  await assert.rejects(renewToken(region, account, answer({}, 429)), { code: 'rate_limited' });
  // The secrets go in the body only.
  let seen;
  await renewToken(region, account, {
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return json({ error: 'invalid_code' });
    },
  });
  assert.equal(seen.url, 'https://accounts.zoho.eu/oauth/v2/token');
  assert.equal(seen.init.method, 'POST');
  assert.match(seen.init.body, /refresh_token=test-refresh-token/);
});

test('HTTP: bodies bounded, token errors recognised, Retry-After read', async () => {
  const big = new Response('x'.repeat(2000));
  await assert.rejects(readBounded(big, 1000), { code: 'too_large' });
  const declared = new Response('{}', { headers: { 'content-length': '999999' } });
  await assert.rejects(readBounded(declared, 1000), { code: 'too_large' });
  const ticket = async () =>
    json({ error: [{ error_code: 'INVALID_TICKET', message: 'INVALID_TICKET' }] }, 400);
  await assert.rejects(request('https://x', { fetchImpl: ticket, limit: 1000 }), {
    code: 'token_rejected',
  });
  const other400 = async () => json({ error: [{ error_code: 'PATTERN_NOT_MATCHED' }] }, 400);
  await assert.rejects(request('https://x', { fetchImpl: other400, limit: 1000 }), {
    code: 'http',
  });
  const down = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(request('https://x', { fetchImpl: down, limit: 1000 }), { code: 'network' });
  assert.equal(retryAfterMs('120', 0), 120_000);
  assert.equal(
    retryAfterMs('Thu, 03 Dec 2026 10:00:00 GMT', Date.parse('2026-12-03T09:59:00Z')),
    60_000,
  );
  assert.equal(retryAfterMs('-5', 0), undefined);
  assert.equal(retryAfterMs(undefined, 0), undefined);
});

test('events: the range of one request and a list too long', async () => {
  let url;
  const fetchImpl = async (u) => {
    url = new URL(u);
    return json({
      events: [{ uid: 'a', dateandtime: { start: '20261210T090000Z' } }, { uid: 'b' }],
    });
  };
  const out = await listEvents(region, 'tok', 'cal/uid==', Date.UTC(2026, 11, 1), 31, {
    fetchImpl,
    untitled: '-',
  });
  assert.equal(out.events.length, 1);
  assert.equal(out.skipped, 1);
  assert.equal(url.pathname, '/api/v1/calendars/cal%2Fuid%3D%3D/events');
  assert.deepEqual(JSON.parse(url.searchParams.get('range')), {
    start: '20261201',
    end: '20261231',
  });
  const many = async () => json({ events: Array.from({ length: 5001 }, () => ({})) });
  await assert.rejects(listEvents(region, 'tok', 'c', 0, 31, { fetchImpl: many, untitled: '-' }), {
    code: 'invalid',
  });
  // Not an empty range: an answer without the list is a failed read.
  for (const odd of [{ status: 'failure', message: 'internal' }, { error: 'x' }, []]) {
    await assert.rejects(
      listEvents(region, 'tok', 'c', 0, 31, { fetchImpl: async () => json(odd), untitled: '-' }),
      { code: 'invalid' },
    );
  }
  const none = async () => json({});
  assert.deepEqual(
    (await listEvents(region, 'tok', 'c', 0, 31, { fetchImpl: none, untitled: '-' })).events,
    [],
  );
});

test('the status says when a calendar is cut at 3,000 events', () => {
  const s = describe({ kind: 'ok', calendars: 2, truncated: 1 });
  assert.match(s.en, /1 cut at 3,000 events/);
  assert.match(s.fr, /1 coupé à 3 000 événements/);
  assert.doesNotMatch(describe({ kind: 'ok', calendars: 2 }).en, /cut/);
});
