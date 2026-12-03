// -----------------------------------------------------------------------------
// Fixed values of the integration: the Zoho hosts of each data centre, the
// bounds of what is read and pushed, and the rhythm of the requests. Times are
// in milliseconds.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const VERSION = pkg.version;
export const USER_AGENT = `gladys-zoho-calendar/${VERSION} (+https://github.com/LM1LC3N7/gladys-zoho-calendar)`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * The data centre of the Zoho account (the domain of its sign-in page): the
 * accounts server that renews the token and the Calendar API host. Fixed
 * here, never taken from an answer (`api_domain` of the token answer is
 * ignored): the tokens only ever travel to these hosts.
 */
export const REGIONS = {
  com: { accounts: 'https://accounts.zoho.com', calendar: 'https://calendar.zoho.com' },
  eu: { accounts: 'https://accounts.zoho.eu', calendar: 'https://calendar.zoho.eu' },
  in: { accounts: 'https://accounts.zoho.in', calendar: 'https://calendar.zoho.in' },
  'com.au': {
    accounts: 'https://accounts.zoho.com.au',
    calendar: 'https://calendar.zoho.com.au',
  },
  jp: { accounts: 'https://accounts.zoho.jp', calendar: 'https://calendar.zoho.jp' },
  ca: { accounts: 'https://accounts.zohocloud.ca', calendar: 'https://calendar.zohocloud.ca' },
  sa: { accounts: 'https://accounts.zoho.sa', calendar: 'https://calendar.zoho.sa' },
  uk: { accounts: 'https://accounts.zoho.uk', calendar: 'https://calendar.zoho.uk' },
};

// Manifest keys (config_schema of the administrator, account_schema per user).
export const CONFIG_SYNC = 'sync_minutes';
export const CONFIG_AHEAD = 'days_ahead';
export const ACCOUNT_REGION = 'region';
export const ACCOUNT_CLIENT_ID = 'client_id';
export const ACCOUNT_CLIENT_SECRET = 'client_secret';
export const ACCOUNT_REFRESH = 'refresh_token';
export const ACCOUNT_CALENDARS = 'calendars';

export const DEFAULTS = { [CONFIG_SYNC]: '30', [CONFIG_AHEAD]: '62', [ACCOUNT_REGION]: 'com' };
export const SYNC_CHOICES = ['15', '30', '60', '180'];
export const AHEAD_CHOICES = ['31', '62', '93', '186', '365'];

/** Days read before today: the recent past stays in the calendar view. */
export const DAYS_BACK = 30;
/** Zoho refuses a range over 31 days: each request covers 31 calendar days. */
export const RANGE_DAYS = 31;
/** One day of each range overlaps the previous one (time zones at the edges). */
export const RANGE_STEP_DAYS = 30;

export const HTTP_TIMEOUT = 20 * SECOND;
export const TOKEN_BODY_LIMIT = 16 * 1024;
export const CALENDARS_BODY_LIMIT = 512 * 1024;
export const EVENTS_BODY_LIMIT = 4 * 1024 * 1024;

/** Gladys: 50 calendars per user. */
export const MAX_CALENDARS = 50;
/** Instances kept per calendar (Gladys keeps up to 10,000). */
export const MAX_EVENTS_PER_CALENDAR = 3000;
/** Events listed in one Zoho answer before it counts as unreadable. */
export const MAX_EVENTS_PER_ANSWER = 5000;
/** Names in the per-user calendar filter. */
export const MAX_FILTER_NAMES = 20;
/** An event longer than this is not an appointment: left out. */
export const MAX_EVENT_SPAN = 366 * DAY;

/** Gladys: 500 events per request, 30 calendar writes a minute per integration. */
export const EVENTS_PER_REQUEST = 500;
export const GLADYS_WRITES_PER_MINUTE = 25;

/** The windows pushed cover the whole time line: Gladys holds the last read. */
export const FAR_FROM = Date.UTC(2000, 0, 1);
export const FAR_TO = Date.UTC(2100, 0, 1);

/**
 * Zoho: 10 access tokens per refresh token in 10 minutes. One token request
 * per account a minute at most, and a token kept until 5 minutes before it
 * expires (1 h): about one an hour.
 */
export const TOKEN_MIN_GAP = MINUTE;
export const TOKEN_EARLY = 5 * MINUTE;
export const TOKEN_DEFAULT_LIFE = HOUR;
/** Two Zoho requests of one account never closer than this. */
export const REQUEST_GAP = 250;

/** 429 / 5xx: Retry-After bounded to [1 min, 6 h], else 10 min doubled up to 6 h. */
export const PAUSE_MIN = MINUTE;
export const PAUSE_FIRST = 10 * MINUTE;
export const PAUSE_MAX = 6 * HOUR;
/** A token Zoho turns down on the Calendar API (scope): 15 min doubled up to 1 h. */
export const DENIED_FIRST = 15 * MINUTE;
export const DENIED_MAX = HOUR;
/** A network failure: tried again after this (bounded by the interval). */
export const RETRY_AFTER_FAILURE = 5 * MINUTE;

/** getConfig / getCalendarAccounts in failure: 10 s doubled up to 5 min, for ever. */
export const GLADYS_RETRY_FIRST = 10 * SECOND;
export const GLADYS_RETRY_MAX = 5 * MINUTE;
/** /data unreadable: read again on this timer. */
export const STORE_RETRY = 10 * SECOND;
export const MAX_STATE_BYTES = 1024 * 1024;
/** A calendar gone from Zoho is deleted from Gladys after this many reads without it. */
export const MISSING_READS_BEFORE_DELETE = 2;
/** Length of the status shown on the configuration screen. */
export const STATUS_MAX = 400;
