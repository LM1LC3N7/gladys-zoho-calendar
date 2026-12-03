// -----------------------------------------------------------------------------
// The app end to end: the fake Gladys of the SDK, a scripted Zoho and a
// virtual clock.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMemoryStore } from '../src/store.js';
import {
  account,
  CLIENT_SECRET,
  DAY,
  HOUR,
  json,
  MINUTE,
  NOW,
  REFRESH,
  SECOND,
  setup,
  teardown,
  timed,
} from './helpers/app.js';

const tokens = (env) => env.zoho.count('token');
const reads = (env) => env.zoho.count('calendars');

/** Nothing secret anywhere the user or a log can see. */
function assertNoSecret(env, secrets = [REFRESH, CLIENT_SECRET]) {
  const issued = [...env.zoho.requests]
    .map((r) => String(r.headers.Authorization ?? '').slice(16))
    .filter(Boolean);
  const seen = JSON.stringify([
    env.lines,
    env.gladys.fake.connectionStatuses,
    env.store.data ?? null,
  ]);
  for (const secret of [...secrets, ...issued]) {
    assert.ok(!seen.includes(secret), 'a secret leaked into logs, status or /data');
  }
}

test('first read: the calendars and their instances in Gladys, the secrets nowhere', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  const pushed = env.gladys.fake.publishedCalendars.at(-1);
  assert.equal(pushed.user, 'alice');
  assert.deepEqual(
    pushed.calendars.map((c) => [c.name, c.color]),
    [
      ['Personnel', '#8cbf40'],
      ['Famille', undefined],
    ],
  );
  const events = env.events();
  assert.equal(events.length, 4);
  const dentist = events.find((e) => e.name === 'Dentiste');
  assert.equal(dentist.start, new Date(Math.floor(NOW / DAY) * DAY + DAY + 8 * HOUR).toISOString());
  assert.equal(dentist.location, '12 rue des Lilas');
  const holiday = events.find((e) => e.name === 'Congés');
  assert.equal(holiday.full_day, true);
  // Two instances of one recurring event: two Gladys events.
  assert.equal(events.filter((e) => e.name === 'Piscine').length, 2);
  assert.equal(new Set(events.map((e) => e.external_id)).size, 4);
  assert.equal(env.status().connected, true);
  assert.match(env.statusText(), /alice: 2 calendars synced/);
  // The token: one request, POST body, never in the URL; the right hosts only.
  assert.equal(tokens(env), 1);
  const tokenRequest = env.zoho.requests.find((r) => r.kind === 'token');
  assert.equal(tokenRequest.method, 'POST');
  assert.equal(tokenRequest.form.refresh_token, REFRESH);
  for (const r of env.zoho.requests) {
    assert.ok(!r.url.includes(REFRESH) && !r.url.includes(CLIENT_SECRET));
    assert.match(r.headers['User-Agent'], /^gladys-zoho-calendar\/\d+\.\d+\.\d+ \(\+https:/);
    assert.equal(r.init.redirect, 'error');
    assert.ok(
      r.url.startsWith('https://accounts.zoho.eu/') ||
        r.url.startsWith('https://calendar.zoho.eu/'),
    );
  }
  const eventsRequest = env.zoho.requests.find((r) => r.kind === 'events');
  assert.match(eventsRequest.headers.Authorization, /^Zoho-oauthtoken tok-1-/);
  assert.equal(eventsRequest.u.searchParams.get('byinstance'), 'true');
  const range = JSON.parse(eventsRequest.u.searchParams.get('range'));
  const span =
    (Date.parse(`${range.end.slice(0, 4)}-${range.end.slice(4, 6)}-${range.end.slice(6)}`) -
      Date.parse(`${range.start.slice(0, 4)}-${range.start.slice(4, 6)}-${range.start.slice(6)}`)) /
    DAY;
  assert.ok(span <= 30, `a range of ${span + 1} days: Zoho refuses more than 31`);
  assertNoSecret(env);
  assert.ok(env.store.data.users.alice.lastAttempt <= env.clock.now());
});

test('one read per interval, the token kept until it nearly expires', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  assert.equal(reads(env), 1);
  await env.wait(29 * MINUTE);
  assert.equal(reads(env), 1, 'never before the interval');
  await env.wait(2 * MINUTE);
  assert.equal(reads(env), 2);
  assert.equal(tokens(env), 1, 'the token is reused');
  await env.wait(30 * MINUTE);
  assert.equal(reads(env), 3);
  assert.equal(tokens(env), 2, 'renewed before its hour is over');
  // An unchanged read writes nothing to Gladys.
  const writes = env.gladys.fake.publishedCalendarEvents.length;
  await env.wait(30 * MINUTE);
  assert.equal(env.gladys.fake.publishedCalendarEvents.length, writes);
});

test('the interval saved by the administrator applies from the last read', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  await env.gladys.fake.configUpdated({ sync_minutes: '180' });
  await env.wait(2 * HOUR);
  assert.equal(reads(env), 1);
  await env.wait(1 * HOUR + MINUTE);
  assert.equal(reads(env), 2);
});

test('refused credentials: never sent again, a new value tried at once, kept across a restart', async (t) => {
  const store = createMemoryStore();
  const env = await setup({
    store,
    accounts: [account('alice', { config: { refresh_token: 'wrong-refresh-token-1' } })],
  });
  t.after(() => teardown(env));
  assert.equal(tokens(env), 1);
  assert.equal(env.status().connected, false);
  assert.match(env.statusText(), /Zoho refused the Client ID, Client Secret or refresh token/);
  const refused = store.data.users.alice.refused;
  assert.ok(Number.isInteger(refused.a) && Number.isInteger(refused.b));
  await env.wait(12 * HOUR);
  assert.equal(tokens(env), 1, 'never sent again');
  assert.equal(reads(env), 0);
  assertNoSecret(env, ['wrong-refresh-token-1', CLIENT_SECRET]);

  // A restart with the same refused value: still not sent.
  await env.app.stop();
  const again = await setup({
    store,
    accounts: [account('alice', { config: { refresh_token: 'wrong-refresh-token-1' } })],
  });
  t.after(() => teardown(again));
  await again.wait(HOUR);
  assert.equal(tokens(again), 0);
  assert.match(again.statusText(), /refused/);

  // New values: tried at once, the refusal cleared.
  again.gladys.fake.calendarAccounts = [account('alice')];
  await again.gladys.fake.calendarAccountUpdated('alice');
  await again.wait(10 * SECOND);
  assert.equal(tokens(again), 1);
  assert.equal(again.events().length, 4);
  assert.equal(store.data.users.alice.refused, undefined);
  assert.equal(again.status().connected, true);
});

test('a new refresh token whose fingerprints match the refused one is still tried', async (t) => {
  const salt = '0123456789abcdef0123456789abcdef';
  const store = createMemoryStore({ salt, users: {} });
  const fp = (cred, label) => createHash('sha256').update(`${salt}\n${label}\n${cred}`).digest()[0];
  const cred = (refresh) =>
    `eu\n${['test', 'client', 'id', 'alice'].join('-')}\n${CLIENT_SECRET}\n${refresh}`;
  const bad = 'wrong-refresh-token-1';
  let twin;
  for (let i = 0; i < 1_000_000 && !twin; i += 1) {
    const candidate = `twin-refresh-token-${i}`;
    if (
      fp(cred(candidate), 'a') === fp(cred(bad), 'a') &&
      fp(cred(candidate), 'b') === fp(cred(bad), 'b')
    )
      twin = candidate;
  }
  assert.ok(twin, 'a colliding value exists');
  const env = await setup({
    store,
    accounts: [account('alice', { config: { refresh_token: bad } })],
  });
  t.after(() => teardown(env));
  assert.equal(tokens(env), 1);
  env.gladys.fake.calendarAccounts = [account('alice', { config: { refresh_token: twin } })];
  await env.gladys.fake.calendarAccountUpdated('alice');
  await env.wait(2 * MINUTE);
  assert.equal(tokens(env), 2, 'the new value is tried even though its fingerprints match');
});

test('an access token turned down is renewed once; a fresh one turned down is not a refusal', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  env.zoho.revokeTokens();
  await env.wait(31 * MINUTE);
  assert.equal(tokens(env), 2, 'renewed once');
  assert.equal(env.status().connected, true);
  // Now every token is turned down by the Calendar API (scope missing).
  env.zoho.calendars = () =>
    json({ error: [{ error_code: 'INVALID_OAUTHTOKEN', message: 'INVALID_OAUTHTOKEN' }] }, 401);
  await env.wait(31 * MINUTE);
  assert.match(env.statusText(), /Zoho turned the access down/);
  assert.equal(env.store.data.users.alice.refused, undefined, 'never a refusal of the credentials');
  // Denied at 60 min: next try at 75 min.
  const before = tokens(env);
  await env.wait(11 * MINUTE);
  assert.equal(tokens(env), before, 'spaced (15 min first)');
  await env.wait(3 * MINUTE);
  assert.ok(tokens(env) > before, 'tried again');
  assert.equal(env.events().length, 4, 'the events of the last read stay');
  assert.equal(env.store.data.users.alice.refused, undefined, 'still never a refusal');
  assert.match(env.statusText(), /Zoho turned the access down/);
});

test('a 403 on the calendar list is a missing scope, never a refusal', async (t) => {
  const env = await setup({ start: false });
  t.after(() => teardown(env));
  env.zoho.calendars = () => json({ error: [{ error_code: 'NO_PERMISSION' }] }, 403);
  await env.gladys.connect();
  await env.wait(10 * SECOND);
  assert.match(env.statusText(), /check the scopes ZohoCalendar\.calendar\.READ/);
  assert.equal(env.store.data.users.alice.refused, undefined);
});

test('a token endpoint limit ("Access Denied") pauses 10 min, never a refusal', async (t) => {
  const env = await setup({ start: false });
  t.after(() => teardown(env));
  env.zoho.token = () => ({ error: 'Access Denied', error_description: 'too many requests' });
  await env.gladys.connect();
  await env.wait(10 * SECOND);
  assert.match(env.statusText(), /did not renew the access token/);
  assert.equal(env.store.data.users.alice.refused, undefined);
  await env.wait(9 * MINUTE);
  assert.equal(tokens(env), 1);
  env.zoho.token = undefined;
  await env.wait(2 * MINUTE);
  assert.equal(tokens(env), 2);
  assert.equal(env.events().length, 4);
});

test('429 with Retry-After: a pause kept in /data, nothing pruned, then the read goes on', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  env.zoho.events = () => json({}, 429, { 'retry-after': '3600' });
  await env.wait(31 * MINUTE);
  assert.match(env.statusText(), /paused/);
  assert.ok(env.store.data.users.alice.pauseUntil > env.clock.now() + 58 * MINUTE);
  assert.equal(env.events().length, 4, 'nothing pruned');
  const count = env.zoho.requests.length;
  await env.wait(58 * MINUTE);
  assert.equal(env.zoho.requests.length, count, 'nothing during the pause');
  env.zoho.events = undefined;
  await env.wait(3 * MINUTE);
  assert.ok(env.zoho.requests.length > count);
  assert.equal(env.status().connected, true);
  assert.equal(env.store.data.users.alice.pauseUntil, undefined);
});

test('5xx without Retry-After: 10 min, then doubled', async (t) => {
  const env = await setup({ start: false });
  t.after(() => teardown(env));
  env.zoho.calendars = () => new Response('busy', { status: 503 });
  await env.gladys.connect();
  await env.wait(10 * SECOND);
  assert.equal(reads(env), 1);
  await env.wait(10 * MINUTE + SECOND);
  assert.equal(reads(env), 2);
  await env.wait(19 * MINUTE);
  assert.equal(reads(env), 2, 'doubled: 20 min');
  await env.wait(2 * MINUTE);
  assert.equal(reads(env), 3);
});

test('a restart never reads sooner than the interval; a future date in /data is ignored', async (t) => {
  const store = createMemoryStore();
  const env = await setup({ store });
  await env.wait(10 * MINUTE);
  await teardown(env);
  const again = await setup({ store, now: NOW + 10 * MINUTE + 11 * SECOND });
  t.after(() => teardown(again));
  assert.equal(reads(again), 0);
  await again.wait(19 * MINUTE);
  assert.equal(reads(again), 0);
  await again.wait(2 * MINUTE);
  assert.equal(reads(again), 1);

  const future = createMemoryStore({ users: { alice: { lastAttempt: NOW + 30 * DAY } } });
  const third = await setup({ store: future });
  t.after(() => teardown(third));
  assert.equal(reads(third), 1);
});

test('/data unreadable: nothing read, read again every 10 s; save failing: nothing read', async (t) => {
  const store = createMemoryStore();
  store.unreadable = true;
  const env = await setup({ store });
  t.after(() => teardown(env));
  assert.equal(env.zoho.requests.length, 0);
  store.unreadable = false;
  await env.wait(20 * SECOND);
  assert.equal(reads(env), 1);
  assert.equal(env.events().length, 4);

  const broken = createMemoryStore();
  broken.failSave = true;
  const other = await setup({ store: broken });
  t.after(() => teardown(other));
  assert.equal(other.zoho.requests.length, 0);
  assert.match(other.statusText(), /\/data volume/);
});

test('getConfig and the accounts failing once in "connected" are asked again, then everything runs', async (t) => {
  const env = await setup({ start: false });
  t.after(() => teardown(env));
  const getConfig = env.gladys.getConfig.bind(env.gladys);
  const getAccounts = env.gladys.getCalendarAccounts.bind(env.gladys);
  // The SDK reads the configuration once itself at connect: the app's read fails.
  let c = 2;
  let a = 1;
  env.gladys.getConfig = async () => {
    c -= 1;
    if (c === 0) throw new Error('down');
    return getConfig();
  };
  env.gladys.getCalendarAccounts = async () => {
    if (a-- > 0) throw new Error('down');
    return getAccounts();
  };
  await env.gladys.connect();
  await env.wait(SECOND);
  assert.match(env.statusText(), /Configuration not read from Gladys/);
  assert.equal(env.zoho.requests.length, 0);
  await env.wait(10 * SECOND);
  assert.match(env.statusText(), /accounts were not read from Gladys/);
  await env.wait(25 * SECOND);
  assert.equal(env.events().length, 4);
  assert.equal(env.status().connected, true);
});

test('an event gone from Zoho is pruned; a calendar gone twice is deleted', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  env.zoho.eventsByCalendar['cal-uid-personal=='].shift();
  await env.wait(31 * MINUTE);
  assert.equal(env.events().length, 3);
  assert.ok(!env.events().some((e) => e.name === 'Dentiste'));
  env.zoho.calendarList = env.zoho.calendarList.slice(0, 1);
  await env.wait(31 * MINUTE);
  assert.equal(env.gladys.fake.deletedCalendars.length, 0, 'not after one read');
  await env.wait(31 * MINUTE);
  assert.equal(env.gladys.fake.deletedCalendars.length, 1);
  assert.equal(env.events().filter((e) => e.name === 'Piscine').length, 0);
});

test('a calendar with sync off is skipped; turned back on, the last read is pushed without asking Zoho', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  const family = env.gladys.fake.calendars.find((c) => c.name === 'Famille');
  family.sync = false;
  env.gladys.fake.calendarEvents = env.gladys.fake.calendarEvents.filter(
    (e) => e.calendar_external_id !== family.external_id,
  );
  await env.gladys.fake.calendarAccountUpdated('alice');
  const pushes = env.gladys.fake.publishedCalendarEvents.length;
  await env.wait(31 * MINUTE);
  assert.equal(env.events().length, 2);
  assert.equal(
    env.gladys.fake.requests.filter(
      (r) => r.method === 'POST' && r.path?.endsWith('/calendar/event') && r.status === 403,
    ).length +
      env.gladys.fake.publishedCalendarEvents
        .slice(pushes)
        .filter((p) => p.calendar_external_id === family.external_id).length,
    0,
    'nothing sent to a calendar with sync off',
  );
  assert.doesNotMatch(env.statusText(), /Gladys refused/);
  assert.equal(
    env.zoho.requests.filter(
      (r) => r.calendarUid === 'cal-uid-family==' && r.at > env.clock.now() - 2 * MINUTE,
    ).length,
    0,
    'not read',
  );
  const zohoCount = env.zoho.requests.length;
  family.sync = true;
  await env.gladys.fake.calendarAccountUpdated('alice');
  await env.wait(SECOND);
  assert.equal(env.zoho.requests.length, zohoCount, 'nothing asked to Zoho');
  assert.equal(env.events().length, 4);
});

test('one calendar refused (403) does not stop the others, and keeps its events', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  env.zoho.events = (r) =>
    r.calendarUid === 'cal-uid-family=='
      ? json({ error: [{ error_code: 'NO_PERMISSION' }] }, 403)
      : undefined;
  env.zoho.eventsByCalendar['cal-uid-personal=='].push(
    timed('ev-new@zoho', 'Nouveau', NOW + 3 * DAY, NOW + 3 * DAY + HOUR),
  );
  await env.wait(31 * MINUTE);
  assert.equal(env.events().filter((e) => e.name === 'Piscine').length, 2, 'kept');
  assert.ok(env.events().some((e) => e.name === 'Nouveau'));
  assert.match(env.statusText(), /2 calendars synced, 1 not read/);
  assert.equal(env.status().connected, true);
  assert.equal(env.store.data.users.alice.refused, undefined);
});

test('a 200 without events ({"status":"failure"}) deletes nothing: the calendar is not read', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  assert.equal(env.events().length, 4);
  env.zoho.events = (r) =>
    r.calendarUid === 'cal-uid-family==' ? { status: 'failure', message: 'internal' } : undefined;
  await env.wait(31 * MINUTE);
  assert.equal(env.events().length, 4, 'nothing erased');
  assert.match(env.statusText(), /2 calendars synced, 1 not read/);
});

test('a timeout on one calendar leaves it unread, the next ones are read; two in a row stop the read', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  env.zoho.events = (r) => (r.calendarUid === 'cal-uid-family==' ? 'timeout' : undefined);
  env.zoho.eventsByCalendar['cal-uid-personal=='].push(
    timed('ev-new2@zoho', 'Nouveau', NOW + 3 * DAY, NOW + 3 * DAY + HOUR),
  );
  await env.wait(31 * MINUTE);
  assert.equal(env.events().filter((e) => e.name === 'Piscine').length, 2, 'kept');
  assert.ok(
    env.events().some((e) => e.name === 'Nouveau'),
    'the others are read',
  );
  assert.match(env.statusText(), /1 not read/);
  env.zoho.events = () => 'timeout';
  await env.wait(31 * MINUTE);
  assert.match(env.statusText(), /could not be read/);
  assert.equal(env.events().length, 5, 'nothing erased');
});

test('an oversized or unreadable answer is a failed read, never a refusal; retried after 5 min', async (t) => {
  const env = await setup({ start: false });
  t.after(() => teardown(env));
  env.zoho.calendars = () =>
    new Response('x'.repeat(600 * 1024), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  await env.gladys.connect();
  await env.wait(10 * SECOND);
  assert.match(env.statusText(), /could not be read/);
  assert.equal(env.status().connected, false);
  assert.equal(env.store.data.users.alice.refused, undefined);
  env.zoho.calendars = () => new Response('<html>', { status: 200 });
  await env.wait(5 * MINUTE);
  assert.equal(reads(env), 2);
  assert.match(env.statusText(), /could not be read/);
});

test('the calendar filter, a malformed account and a disabled user', async (t) => {
  const env = await setup({
    accounts: [
      account('alice', { config: { calendars: ' famille ' } }),
      account('bob', { config: { refresh_token: '' } }),
      account('carol', { config: { client_id: 'bad id\r\nX-Injected: 1' } }),
    ],
  });
  t.after(() => teardown(env));
  assert.deepEqual(
    env.gladys.fake.calendars.map((c) => c.name),
    ['Famille'],
  );
  assert.equal(tokens(env), 1, 'only alice is asked');
  assert.match(env.statusText(), /bob: the refresh token is missing/);
  assert.match(env.statusText(), /carol: the Client ID is not valid/);
  assert.ok(!env.statusText().includes('Injected'));
  env.gladys.fake.calendarAccounts = [];
  await env.gladys.fake.calendarAccountUpdated('alice');
  const count = env.zoho.requests.length;
  await env.wait(3 * HOUR);
  assert.equal(env.zoho.requests.length, count);
  assert.match(env.statusText(), /No user has enabled Zoho Calendar/);
});

test('two accounts: one failing does not pause the other', async (t) => {
  const env = await setup({
    accounts: [
      account('alice'),
      account('bob', { config: { refresh_token: 'wrong-refresh-token-2' } }),
    ],
  });
  t.after(() => teardown(env));
  assert.equal(env.events('alice').length, 4);
  assert.match(env.statusText(), /alice: 2 calendars synced · bob: Zoho refused/);
  assert.equal(env.status().connected, true);
});

test('nothing runs after stop: no timer, no request', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  await env.app.stop();
  const count = env.zoho.requests.length;
  await env.clock.advance(6 * HOUR);
  assert.equal(env.zoho.requests.length, count);
  assert.equal(env.clock.pending, 0);
});

test('a reconnection pushes the last read again without asking Zoho', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  const count = env.zoho.requests.length;
  const writes = env.gladys.fake.publishedCalendarEvents.length;
  await env.app.stop();
  await env.app.enqueue(() => env.app.connected());
  await env.wait(SECOND);
  assert.equal(env.zoho.requests.length, count);
  assert.equal(env.gladys.fake.publishedCalendarEvents.length, writes + 2);
});

test('the token is asked at most once a minute, even when the account changes twice', async (t) => {
  const env = await setup();
  t.after(() => teardown(env));
  assert.equal(tokens(env), 1);
  const next = ['test', 'refresh', 'token', 'alice', '0002'].join('-');
  env.zoho.credentials.push({ ...env.zoho.credentials[0], refreshToken: next });
  env.gladys.fake.calendarAccounts = [account('alice', { config: { refresh_token: next } })];
  await env.gladys.fake.calendarAccountUpdated('alice');
  await env.wait(20 * SECOND);
  assert.equal(tokens(env), 1, 'not within a minute of the last one');
  await env.wait(50 * SECOND);
  assert.equal(tokens(env), 2);
});

test('at most 25 calendar writes a minute to Gladys', async (t) => {
  const env = await setup({ start: false });
  t.after(() => teardown(env));
  env.zoho.calendarList = Array.from({ length: 40 }, (_, i) => ({
    uid: `cal-${i}`,
    name: `Calendrier ${i}`,
    category: 'own',
  }));
  await env.gladys.connect();
  await env.wait(0);
  const writes = () =>
    env.gladys.fake.publishedCalendarEvents.length + env.gladys.fake.publishedCalendars.length;
  const seen = [];
  for (let i = 0; i < 12; i += 1) {
    await env.wait(10 * SECOND);
    seen.push(writes());
  }
  // Any 60 s span holds at most 25 writes.
  for (let i = 6; i < seen.length; i += 1) assert.ok(seen[i] - seen[i - 6] <= 25, String(seen));
  assert.ok(seen[0] <= 25);
  assert.equal(writes(), 41, 'all written in the end');
});
