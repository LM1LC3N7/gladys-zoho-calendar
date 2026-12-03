// -----------------------------------------------------------------------------
// The administrator's settings (sync interval, days read ahead) and each
// user's account values (data centre, Self Client id and secret, refresh
// token, calendar filter), checked before any request. A value is never
// echoed back in a message: only the name of the field at fault.
// -----------------------------------------------------------------------------

import {
  ACCOUNT_CALENDARS,
  ACCOUNT_CLIENT_ID,
  ACCOUNT_CLIENT_SECRET,
  ACCOUNT_REFRESH,
  ACCOUNT_REGION,
  AHEAD_CHOICES,
  CONFIG_AHEAD,
  CONFIG_SYNC,
  DEFAULTS,
  MAX_FILTER_NAMES,
  MINUTE,
  REGIONS,
  SYNC_CHOICES,
} from './constants.js';

const pick = (value, choices, fallback) => {
  const text = typeof value === 'number' ? String(value) : value;
  return choices.includes(text) ? text : fallback;
};

/** `{ interval, daysAhead }`: an unknown value falls back to the default. */
export function normalizeConfig(raw = {}) {
  const config = raw && typeof raw === 'object' ? raw : {};
  return {
    interval: Number(pick(config[CONFIG_SYNC], SYNC_CHOICES, DEFAULTS[CONFIG_SYNC])) * MINUTE,
    daysAhead: Number(pick(config[CONFIG_AHEAD], AHEAD_CHOICES, DEFAULTS[CONFIG_AHEAD])),
  };
}

// Printable ASCII without spaces: what Zoho issues. CR, LF and controls are
// refused (they would end up in a header or a form body).
const TOKENISH = /^[\x21-\x7e]+$/;

const secretOk = (value, min, max) =>
  typeof value === 'string' && value.length >= min && value.length <= max && TOKENISH.test(value);

/**
 * `{ ok: true, account }` or `{ ok: false, problem, field }`. `problem`:
 * 'missing' (a required field is empty) or 'invalid' (malformed).
 */
export function normalizeAccount(raw = {}) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const trim = (v) => (typeof v === 'string' ? v.trim() : v);
  const regionKey = trim(config[ACCOUNT_REGION]) || DEFAULTS[ACCOUNT_REGION];
  if (!Object.hasOwn(REGIONS, regionKey)) {
    return { ok: false, problem: 'invalid', field: ACCOUNT_REGION };
  }
  const clientId = trim(config[ACCOUNT_CLIENT_ID]);
  const clientSecret = trim(config[ACCOUNT_CLIENT_SECRET]);
  const refreshToken = trim(config[ACCOUNT_REFRESH]);
  for (const [field, value] of [
    [ACCOUNT_CLIENT_ID, clientId],
    [ACCOUNT_CLIENT_SECRET, clientSecret],
    [ACCOUNT_REFRESH, refreshToken],
  ]) {
    if (value === undefined || value === null || value === '') {
      return { ok: false, problem: 'missing', field };
    }
  }
  if (!secretOk(clientId, 5, 200))
    return { ok: false, problem: 'invalid', field: ACCOUNT_CLIENT_ID };
  if (!secretOk(clientSecret, 5, 200)) {
    return { ok: false, problem: 'invalid', field: ACCOUNT_CLIENT_SECRET };
  }
  if (!secretOk(refreshToken, 10, 1000)) {
    return { ok: false, problem: 'invalid', field: ACCOUNT_REFRESH };
  }
  const filterText = trim(config[ACCOUNT_CALENDARS]);
  let names = [];
  if (filterText !== undefined && filterText !== null && filterText !== '') {
    if (typeof filterText !== 'string' || filterText.length > 2000) {
      return { ok: false, problem: 'invalid', field: ACCOUNT_CALENDARS };
    }
    names = [
      ...new Set(
        filterText
          .split(',')
          .map((n) => n.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    if (names.length > MAX_FILTER_NAMES) {
      return { ok: false, problem: 'invalid', field: ACCOUNT_CALENDARS };
    }
  }
  return {
    ok: true,
    account: { regionKey, region: REGIONS[regionKey], clientId, clientSecret, refreshToken, names },
  };
}

/** What identifies the credentials (never logged, never stored). */
export const credentialsOf = (a) =>
  `${a.regionKey}\n${a.clientId}\n${a.clientSecret}\n${a.refreshToken}`;
