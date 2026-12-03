// -----------------------------------------------------------------------------
// The Zoho side: the token renewal (OAuth 2, refresh token of a "Self Client")
// and the two Calendar API reads (the calendars of the account, the event
// instances of one calendar over a range of at most 31 days), with the parsing
// of their answers. Read only: nothing is ever written to Zoho.
//
// Sources: zoho.com/accounts/protocol/oauth (token, data centres) and
// zoho.com/calendar/help/api (get-calendar-list, get-events-list), read on
// 2026-12-03.
// -----------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import {
  CALENDARS_BODY_LIMIT,
  DAY,
  EVENTS_BODY_LIMIT,
  MAX_EVENT_SPAN,
  MAX_EVENTS_PER_ANSWER,
  TOKEN_BODY_LIMIT,
  TOKEN_DEFAULT_LIFE,
} from './constants.js';
import { request, ZohoError } from './http.js';

/** Token endpoint answers that mean the credentials themselves are refused. */
export const REFUSING_ERRORS = new Set([
  'invalid_code',
  'invalid_client',
  'invalid_client_secret',
  'unauthorized_client',
]);

/** Control characters, bidi overrides and the like: removed from every text. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
const HAS_CONTROL = new RegExp(CONTROL.source);

/** A text cleaned and cut to `max` characters (code points), undefined when empty. */
export function cleanText(value, max) {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
}

/** A short stable id for a Zoho uid (any character set): 24 hex characters. */
export const shortId = (uid) => createHash('sha256').update(uid).digest('hex').slice(0, 24);

/**
 * Renews the access token. Resolves `{ ok: true, token, life }` (life in ms),
 * `{ ok: false, refused: true, error }` when Zoho refuses the credentials, or
 * `{ ok: false, refused: false, error }` for any other answer (a limit such as
 * "Access Denied", an unreadable answer): never a refusal. Network, 429 and
 * 5xx throw a ZohoError.
 */
export async function renewToken(region, account, { fetchImpl, now } = {}) {
  const { body } = await request(`${region.accounts}/oauth/v2/token`, {
    method: 'POST',
    form: {
      grant_type: 'refresh_token',
      client_id: account.clientId,
      client_secret: account.clientSecret,
      refresh_token: account.refreshToken,
    },
    limit: TOKEN_BODY_LIMIT,
    bodyOn: [200, 400, 401],
    fetchImpl,
    now,
  });
  if (!body || typeof body !== 'object') return { ok: false, refused: false, error: 'unreadable' };
  if (body.error !== undefined) {
    const error = typeof body.error === 'string' ? body.error.slice(0, 64) : 'unknown';
    return { ok: false, refused: REFUSING_ERRORS.has(error), error };
  }
  const token = body.access_token;
  if (typeof token !== 'string' || !/^[\w.-]{10,1000}$/.test(token)) {
    return { ok: false, refused: false, error: 'unreadable' };
  }
  const seconds = Number(body.expires_in);
  const life =
    Number.isInteger(seconds) && seconds >= 120 && seconds <= 86_400
      ? seconds * 1000
      : TOKEN_DEFAULT_LIFE;
  return { ok: true, token, life };
}

const authHeaders = (token) => ({ Authorization: `Zoho-oauthtoken ${token}` });

/** One calendar of the list: `{ uid, name, color? }`, undefined when unusable. */
export function parseCalendar(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const { uid } = raw;
  if (typeof uid !== 'string' || uid.length < 1 || uid.length > 200 || HAS_CONTROL.test(uid)) {
    return undefined;
  }
  const calendar = { uid, name: cleanText(raw.name, 100) ?? 'Zoho Calendar' };
  if (typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color)) {
    calendar.color = raw.color.toLowerCase();
  }
  return calendar;
}

/** The calendars of the account (category "own", hidden ones left out). */
export async function listCalendars(region, token, { fetchImpl, now } = {}) {
  const { body } = await request(`${region.calendar}/api/v1/calendars?category=own`, {
    headers: authHeaders(token),
    limit: CALENDARS_BODY_LIMIT,
    fetchImpl,
    now,
  });
  if (!body || !Array.isArray(body.calendars)) {
    throw new ZohoError('invalid', 'Zoho answered without a calendar list');
  }
  const seen = new Set();
  const out = [];
  for (const raw of body.calendars.slice(0, 1000)) {
    const calendar = parseCalendar(raw);
    if (!calendar || seen.has(calendar.uid)) continue;
    seen.add(calendar.uid);
    out.push(calendar);
  }
  return out;
}

const TIMED = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z|[+-]\d{4})$/;
const DATE = /^(\d{4})(\d{2})(\d{2})(?:T\d{6}(?:Z|[+-]\d{4})?)?$/;

/** 'yyyyMMddTHHmmss' + 'Z' or '±hhmm' -> epoch ms; undefined without a zone or invalid. */
export function parseTimed(value) {
  if (typeof value !== 'string') return undefined;
  const m = TIMED.exec(value);
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const utc = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d ||
    h > 23 ||
    mi > 59 ||
    s > 59
  ) {
    return undefined;
  }
  if (m[7] === 'Z') return utc;
  const sign = m[7][0] === '-' ? -1 : 1;
  const oh = Number(m[7].slice(1, 3));
  const om = Number(m[7].slice(3, 5));
  if (oh > 14 || om > 59) return undefined;
  return utc - sign * (oh * 60 + om) * 60_000;
}

/** 'yyyyMMdd' (or the date part of a date-time) -> UTC midnight ms of that calendar date. */
export function parseDate(value) {
  if (typeof value !== 'string') return undefined;
  const m = DATE.exec(value);
  if (!m) return undefined;
  const [y, mo, d] = m.slice(1, 4).map(Number);
  const utc = Date.UTC(y, mo - 1, d);
  const check = new Date(utc);
  return check.getUTCFullYear() === y && check.getUTCMonth() === mo - 1 && check.getUTCDate() === d
    ? utc
    : undefined;
}

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const allDayOf = (raw) => raw.isallday === true || raw.isallday === 'true';

/**
 * One event instance: `{ id, name, start, end, fullDay, location?, url? }`
 * (start/end epoch ms; for a full-day event the UTC midnights of its calendar
 * dates, end exclusive), undefined when unusable. A date-time without its UTC
 * offset is never guessed: left out.
 */
export function parseEvent(raw, { calendarHost, untitled }) {
  if (!raw || typeof raw !== 'object') return undefined;
  const { uid } = raw;
  if (typeof uid !== 'string' || uid.length < 1 || uid.length > 300) return undefined;
  const when = raw.dateandtime && typeof raw.dateandtime === 'object' ? raw.dateandtime : {};
  const fullDay = allDayOf(raw);
  let start;
  let end;
  if (fullDay) {
    start = parseDate(when.start) ?? parseDate(raw.start);
    end = parseDate(when.end) ?? parseDate(raw.end);
    if (start === undefined) return undefined;
    // A missing or non-increasing end covers the start day (end exclusive).
    if (end === undefined || end <= start) end = start + DAY;
  } else {
    start = parseTimed(when.start);
    end = parseTimed(when.end);
    if (start === undefined) return undefined;
    if (end === undefined || end < start) end = start;
  }
  if (end - start > MAX_EVENT_SPAN) return undefined;
  const event = {
    // One id per instance: the event uid and the start of this occurrence.
    id: `${shortId(uid)}-${fullDay ? isoDate(start).replaceAll('-', '') : String(start / 1000)}`,
    name: cleanText(raw.title, 200) ?? untitled,
    start,
    end,
    fullDay,
  };
  const location = cleanText(raw.location, 500);
  if (location) event.location = location;
  const url = raw.viewEventURL;
  if (typeof url === 'string' && url.length <= 500) {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' && u.origin === calendarHost) event.url = u.href;
    } catch {
      // not a URL: left out
    }
  }
  return event;
}

const compactDate = (ms) => isoDate(ms).replaceAll('-', '');

/**
 * The event instances of one calendar starting on the calendar date of
 * `fromDay` (UTC midnight ms) for `days` days (≤ 31), recurrences expanded by
 * Zoho (`byinstance`). Resolves `{ events, skipped }`.
 */
export async function listEvents(
  region,
  token,
  calendarUid,
  fromDay,
  days,
  { fetchImpl, now, untitled },
) {
  const range = JSON.stringify({
    start: compactDate(fromDay),
    end: compactDate(fromDay + (days - 1) * DAY),
  });
  const url =
    `${region.calendar}/api/v1/calendars/${encodeURIComponent(calendarUid)}/events` +
    `?range=${encodeURIComponent(range)}&byinstance=true`;
  const { body } = await request(url, {
    headers: authHeaders(token),
    limit: EVENTS_BODY_LIMIT,
    fetchImpl,
    now,
  });
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ZohoError('invalid', 'Zoho answered something else than JSON');
  }
  // An empty range may come back as `{}`; any other object without the list
  // (`{"status":"failure"}`, an error body) is a failed read, never an empty range.
  const list = body.events === undefined && Object.keys(body).length === 0 ? [] : body.events;
  if (!Array.isArray(list) || list.length > MAX_EVENTS_PER_ANSWER) {
    throw new ZohoError('invalid', 'Zoho answered without a readable event list');
  }
  const events = [];
  let skipped = 0;
  for (const raw of list) {
    const event = parseEvent(raw, { calendarHost: region.calendar, untitled });
    if (event) events.push(event);
    else skipped += 1;
  }
  return { events, skipped };
}
