// -----------------------------------------------------------------------------
// The integration: for each user who enabled it in "My calendars", the Zoho
// calendars of their account are read with their own Self Client credentials
// and pushed to their Gladys calendars, every sync interval. Read only.
//
// Rules kept here (see TODO.md "Decisions"):
// - one job at a time (one Zoho request in flight, 250 ms apart), every
//   decision on the monotonic clock; the wall clock only dates /data and the
//   calendar days read;
// - the access token lives in memory only, renewed at most once a minute per
//   account and kept until 5 minutes before it expires;
// - credentials refused by the token endpoint are never sent again: two 8-bit
//   salted fingerprints in /data, the refused value itself in memory only; any
//   new value is tried;
// - a 401/403 of the Calendar API is never a refusal of the credentials;
// - 429/5xx: a pause per account (Retry-After bounded 1 min-6 h, else 10 min
//   doubled), kept in /data; the attempt is dated in /data before each read,
//   so a restart never reads sooner than the interval;
// - Gladys holds exactly the last complete read of a calendar: one calendar
//   not read in full keeps its previous events.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { credentialsOf, normalizeAccount, normalizeConfig } from './config.js';
import {
  DAY,
  DAYS_BACK,
  DENIED_FIRST,
  DENIED_MAX,
  GLADYS_RETRY_FIRST,
  GLADYS_RETRY_MAX,
  GLADYS_WRITES_PER_MINUTE,
  MAX_CALENDARS,
  MAX_EVENTS_PER_CALENDAR,
  MINUTE,
  MISSING_READS_BEFORE_DELETE,
  PAUSE_FIRST,
  PAUSE_MAX,
  PAUSE_MIN,
  RANGE_DAYS,
  RANGE_STEP_DAYS,
  REQUEST_GAP,
  RETRY_AFTER_FAILURE,
  STATUS_MAX,
  STORE_RETRY,
  TOKEN_EARLY,
  TOKEN_MIN_GAP,
} from './constants.js';
import { describe, MESSAGES, untitledFor } from './i18n.js';
import { ZohoError } from './http.js';
import { splitWindows, toGladysEvents } from './windows.js';
import { listCalendars, listEvents, renewToken, shortId } from './zoho.js';

const realTimers = { setTimeout, clearTimeout };

/** The job of an older generation (stop or reconnection since): drops silently. */
class Stale extends Error {}
/** The token endpoint refused the credentials. */
class Refused extends Error {}
/** The token endpoint answered something else than a token (a limit). */
class TokenLimit extends Error {}
/** A valid token turned down by the Calendar API (scope missing). */
class Denied extends Error {}
/** Not now: the token was asked less than a minute ago. */
class Hold extends Error {
  constructor(ms) {
    super('hold');
    this.ms = ms;
  }
}

const sha = (text) => createHash('sha256').update(text).digest();
const midnight = (ms) => Math.floor(ms / DAY) * DAY;

export class App {
  constructor({
    gladys,
    logger,
    store,
    now = Date.now,
    monotonic = () => performance.now(),
    timers = realTimers,
    fetchImpl = globalThis.fetch,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.store = store;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.fetchImpl = fetchImpl;
    this.gen = 0;
    this.config = undefined;
    /** selector -> { user, language, result (normalizeAccount), key } */
    this.accounts = new Map();
    /** selector -> runtime state (token, schedule, last read). Survives reconnections. */
    this.users = new Map();
    /** /data contents once read; undefined while unread or unreadable. */
    this.data = undefined;
    this.queue = Promise.resolve();
    this.pending = 0;
    this.timer = undefined;
    this.retryTimer = undefined;
    this.storeTimer = undefined;
    this.retryStep = GLADYS_RETRY_FIRST;
    this.sleeps = new Set();
    this.writes = [];
    this.lastStatus = undefined;
    this.lastRequestAt = undefined;
  }

  // --- lifecycle ------------------------------------------------------------

  /** Every connection: /data, the configuration and the accounts read again. */
  async connected() {
    this.gen += 1;
    const gen = this.gen;
    this.clearTimers();
    this.lastStatus = undefined;
    // A sync toggle made while disconnected is lost: everything is pushed again.
    for (const u of this.users.values()) u.sent.clear();
    await this.loadStore(gen);
    await this.readGladys(gen);
  }

  async stop() {
    this.gen += 1;
    this.clearTimers();
  }

  clearTimers() {
    for (const name of ['timer', 'retryTimer', 'storeTimer']) {
      if (this[name] !== undefined) this.timers.clearTimeout(this[name]);
      this[name] = undefined;
    }
    for (const wake of this.sleeps) wake(false);
    this.sleeps.clear();
  }

  /**
   * Resolves when no job is queued or running, or when the running job waits
   * on a timer (tests: the virtual clock must then move on).
   */
  async idle() {
    for (let i = 0; i < 100_000 && this.pending > 0 && this.sleeps.size === 0; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  enqueue(job) {
    this.pending += 1;
    const run = this.queue.then(job).catch((err) => {
      if (!(err instanceof Stale)) this.logger?.error(`Job failed (${err?.name ?? 'Error'})`);
    });
    this.queue = run.finally(() => {
      this.pending -= 1;
    });
    return run;
  }

  /** Waits `ms` on the injected timers; resolves false when stopped meanwhile. */
  sleep(ms, gen) {
    if (gen !== this.gen) return Promise.resolve(false);
    return new Promise((resolve) => {
      const wake = (value) => {
        this.sleeps.delete(wake);
        resolve(value);
      };
      this.sleeps.add(wake);
      this.timers.setTimeout(() => wake(gen === this.gen), Math.max(0, ms));
    });
  }

  check(gen) {
    if (gen !== this.gen) throw new Stale('stale');
  }

  // --- /data ----------------------------------------------------------------

  async loadStore(gen) {
    if (this.data) return;
    let result;
    try {
      result = await this.store.load();
    } catch {
      result = { status: 'unreadable' };
    }
    if (gen !== this.gen) return;
    if (result.status === 'unreadable') {
      // Never taken for empty: read again on its own timer, nothing read meanwhile.
      this.storeTimer = this.timers.setTimeout(() => {
        this.storeTimer = undefined;
        this.enqueue(async () => {
          await this.loadStore(gen);
          if (this.data && gen === this.gen) this.schedule(gen);
        });
      }, STORE_RETRY);
      return;
    }
    const data = result.status === 'ok' ? result.data : {};
    if (typeof data.salt !== 'string' || !/^[0-9a-f]{32}$/.test(data.salt)) {
      data.salt = randomBytes(16).toString('hex');
    }
    if (!data.users || typeof data.users !== 'object' || Array.isArray(data.users)) data.users = {};
    this.data = data;
    // Accounts read before /data: their schedule takes the dates of /data now.
    for (const [selector, u] of this.users) this.restoreSchedule(selector, u);
  }

  entry(selector) {
    const users = this.data.users;
    if (!Object.hasOwn(users, selector) || typeof users[selector] !== 'object') {
      users[selector] = {};
    }
    return users[selector];
  }

  async save() {
    await this.store.save(this.data);
  }

  /** 8 bits of a salted hash of the credentials, one per label (never the value). */
  fingerprint(credentials, label) {
    return sha(`${this.data?.salt ?? ''}\n${label}\n${credentials}`)[0];
  }

  // --- Gladys ---------------------------------------------------------------

  /** getConfig then getCalendarAccounts, retried for ever (10 s doubled up to 5 min). */
  async readGladys(gen) {
    let failed;
    try {
      this.config = normalizeConfig(await this.gladys.getConfig());
    } catch {
      failed = MESSAGES.config;
    }
    this.check(gen);
    if (!failed) {
      try {
        this.setAccounts(await this.gladys.getCalendarAccounts());
      } catch {
        failed = MESSAGES.accounts;
      }
      this.check(gen);
    }
    if (failed) {
      await this.publishStatus(false, failed);
      const wait = this.retryStep;
      this.retryStep = Math.min(GLADYS_RETRY_MAX, this.retryStep * 2);
      this.retryTimer = this.timers.setTimeout(() => {
        this.retryTimer = undefined;
        this.enqueue(() => this.readGladys(gen));
      }, wait);
      return;
    }
    this.retryStep = GLADYS_RETRY_FIRST;
    // The last reads pushed again (nothing asked to Zoho for that).
    for (const selector of this.accounts.keys()) await this.republish(selector, gen);
    await this.updateStatus();
    this.schedule(gen);
  }

  /** The accounts from Gladys; returns the selectors whose values changed. */
  setAccounts(list) {
    const changed = new Set();
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const selector = item?.user?.selector;
      if (typeof selector !== 'string' || !selector || seen.has(selector)) continue;
      seen.add(selector);
      const result = normalizeAccount(item.config);
      const key = result.ok
        ? JSON.stringify([credentialsOf(result.account), result.account.names])
        : `!${result.problem}:${result.field}`;
      const before = this.accounts.get(selector);
      this.accounts.set(selector, { result, key, language: item.user.language });
      let u = this.users.get(selector);
      if (!u) {
        u = this.newUser();
        this.users.set(selector, u);
        this.restoreSchedule(selector, u);
      }
      if (before && before.key !== key) {
        changed.add(selector);
        // New values are read at once (the token pace still applies).
        u.nextDue = this.monotonic();
        u.deniedStep = undefined;
        if (!result.ok || credentialsOf(result.account) !== u.tokenFor) u.token = undefined;
      }
    }
    for (const selector of [...this.accounts.keys()]) {
      if (seen.has(selector)) continue;
      // Disabled: the core destroyed the calendars; nothing kept of that user.
      this.accounts.delete(selector);
      this.users.delete(selector);
      if (this.data && Object.hasOwn(this.data.users, selector)) {
        delete this.data.users[selector];
        this.save().catch(() => {});
      }
    }
    return changed;
  }

  newUser() {
    return {
      nextDue: this.monotonic(),
      token: undefined,
      tokenFor: undefined,
      tokenUntil: 0,
      lastTokenAt: undefined,
      lastAttemptAt: undefined,
      refusedMem: undefined,
      pauseStep: undefined,
      deniedStep: undefined,
      /** calendar external_id -> instances of the last complete read */
      cache: new Map(),
      /** calendar external_id -> signature of the events pushed */
      sent: new Map(),
      /** calendar external_id -> consecutive reads without it */
      missing: new Map(),
      calendarsSig: undefined,
      status: { kind: 'waiting' },
    };
  }

  /** The schedule of a user from /data: the last attempt and a pause. */
  restoreSchedule(selector, u) {
    if (!this.data || !this.config) return;
    const e = this.data.users[selector];
    if (!e || typeof e !== 'object') return;
    const wall = this.now();
    const mono = this.monotonic();
    // A date in the future is invalid: ignored.
    if (Number.isFinite(e.lastAttempt) && e.lastAttempt <= wall) {
      const rest = e.lastAttempt + this.config.interval - wall;
      u.nextDue = Math.max(u.nextDue, mono + Math.min(this.config.interval, Math.max(0, rest)));
    }
    if (Number.isFinite(e.pauseUntil) && e.pauseUntil > wall) {
      u.nextDue = Math.max(u.nextDue, mono + Math.min(PAUSE_MAX, e.pauseUntil - wall));
      u.status = { kind: 'paused' };
    }
  }

  /** Configuration saved by the administrator. */
  async configure(raw) {
    return this.enqueue(async () => {
      const before = this.config;
      this.config = normalizeConfig(raw);
      if (before && before.daysAhead !== this.config.daysAhead) {
        for (const u of this.users.values()) u.nextDue = this.monotonic();
      } else if (before && before.interval !== this.config.interval) {
        // The next read follows the new interval from the last attempt (a
        // pause, a refusal or a retry after a failure keep their own date).
        for (const u of this.users.values()) {
          if (u.lastAttemptAt !== undefined && u.status.kind === 'ok') {
            u.nextDue = u.lastAttemptAt + this.config.interval;
          }
        }
      }
      if (this.data) this.schedule(this.gen);
    });
  }

  /** A user enabled, disabled or changed their account, or toggled a calendar. */
  async accountUpdated(selector) {
    return this.enqueue(async () => {
      const gen = this.gen;
      if (!this.config) return;
      let list;
      try {
        list = await this.gladys.getCalendarAccounts();
      } catch {
        // Read again by the retry loop of the connection.
        await this.publishStatus(false, MESSAGES.accounts);
        this.retryTimer ??= this.timers.setTimeout(() => {
          this.retryTimer = undefined;
          this.enqueue(() => this.readGladys(gen));
        }, this.retryStep);
        return;
      }
      this.check(gen);
      const changed = this.setAccounts(list);
      const u = this.users.get(selector);
      if (u && !changed.has(selector)) {
        // A toggle: the last read pushed again, nothing asked to Zoho.
        u.sent.clear();
        await this.republish(selector, gen);
      }
      await this.updateStatus();
      if (this.data) this.schedule(gen);
    });
  }

  /** Waits for a slot of the Gladys write budget (25 a minute), then writes. */
  async write(gen, fn) {
    for (;;) {
      const mono = this.monotonic();
      this.writes = this.writes.filter((t) => mono - t < MINUTE);
      if (this.writes.length < GLADYS_WRITES_PER_MINUTE) break;
      if (!(await this.sleep(this.writes[0] + MINUTE - mono + 1, gen))) throw new Stale('stale');
    }
    this.check(gen);
    this.writes.push(this.monotonic());
    return fn();
  }

  calendarId(selector, uid) {
    return this.gladys.externalId(`${selector}:cal-${shortId(uid)}`);
  }

  /**
   * Pushes the instances of one calendar unless the same list was pushed
   * already. Resolves true when Gladys has them, false when it refused.
   */
  async pushEvents(selector, u, calendarExt, items, gen) {
    const idOf = (id) => this.gladys.externalId(`${selector}:${id}`);
    const { windows } = splitWindows(items);
    const sig = sha(JSON.stringify(items)).toString('hex');
    if (u.sent.get(calendarExt) === sig) return true;
    try {
      for (const w of windows) {
        await this.write(gen, () =>
          this.gladys.publishCalendarEvents(calendarExt, toGladysEvents(w.items, idOf), {
            from: new Date(w.from).toISOString(),
            to: new Date(w.to).toISOString(),
          }),
        );
        this.check(gen);
      }
    } catch (err) {
      if (err instanceof Stale) throw err;
      // 403: sync turned off meanwhile; 404: account disabled; 429: budget.
      this.logger?.warn(`Gladys refused the events of one calendar (${err?.status ?? 'error'})`);
      return false;
    }
    u.sent.set(calendarExt, sig);
    return true;
  }

  /** The last reads of one user pushed again to the calendars still synced. */
  async republish(selector, gen) {
    const u = this.users.get(selector);
    if (!u || u.cache.size === 0) return;
    let known;
    try {
      known = await this.gladys.getCalendars(selector);
    } catch {
      return;
    }
    this.check(gen);
    const synced = new Set(known.filter((c) => c.sync !== false).map((c) => c.external_id));
    for (const [calendarExt, items] of u.cache) {
      if (synced.has(calendarExt)) await this.pushEvents(selector, u, calendarExt, items, gen);
    }
  }

  // --- status ---------------------------------------------------------------

  async publishStatus(connected, message) {
    const text = JSON.stringify([connected, message]);
    if (text === this.lastStatus) return;
    this.lastStatus = text;
    try {
      await this.gladys.setConnectionStatus(connected, message);
    } catch {
      this.lastStatus = undefined;
    }
  }

  /** "Connected" only when at least one account was read; every account named. */
  async updateStatus() {
    if (this.accounts.size === 0) {
      await this.publishStatus(true, MESSAGES.noAccount);
      return;
    }
    const lines = { en: [], fr: [] };
    let ok = 0;
    for (const selector of this.accounts.keys()) {
      const status = this.users.get(selector)?.status;
      if (status?.kind === 'ok') ok += 1;
      const text = describe(status);
      lines.en.push(`${selector}: ${text.en}`);
      lines.fr.push(`${selector} : ${text.fr}`);
    }
    const cut = (list) => {
      const text = list.join(' · ');
      return text.length > STATUS_MAX ? `${text.slice(0, STATUS_MAX - 1)}…` : text;
    };
    await this.publishStatus(ok > 0, { en: cut(lines.en), fr: cut(lines.fr) });
  }

  // --- schedule -------------------------------------------------------------

  schedule(gen) {
    if (gen !== this.gen || !this.data || !this.config) return;
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
    let next = Infinity;
    for (const selector of this.accounts.keys()) {
      next = Math.min(next, this.users.get(selector)?.nextDue ?? Infinity);
    }
    if (!Number.isFinite(next)) return;
    const delay = Math.max(0, next - this.monotonic());
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      this.enqueue(() => this.runDue(gen));
    }, delay);
  }

  async runDue(gen) {
    if (gen !== this.gen) return;
    for (const selector of [...this.accounts.keys()]) {
      const u = this.users.get(selector);
      if (!u || u.nextDue > this.monotonic()) continue;
      await this.syncUser(selector, u, gen);
      if (gen !== this.gen) return;
    }
    await this.updateStatus();
    this.schedule(gen);
  }

  isRefused(selector, u, account) {
    const credentials = credentialsOf(account);
    // In this process: the refused value itself (a new value always tried,
    // even when its fingerprints happen to match).
    if (u.refusedMem !== undefined) return u.refusedMem === credentials;
    const r = this.data?.users?.[selector]?.refused;
    if (!r || typeof r !== 'object') return false;
    return r.a === this.fingerprint(credentials, 'a') && r.b === this.fingerprint(credentials, 'b');
  }

  async syncUser(selector, u, gen) {
    const acc = this.accounts.get(selector);
    const mono = this.monotonic();
    u.nextDue = mono + this.config.interval;
    if (!acc) return;
    if (!acc.result.ok) {
      u.status = { kind: acc.result.problem, field: acc.result.field };
      return;
    }
    const account = acc.result.account;
    if (this.isRefused(selector, u, account)) {
      u.status = { kind: 'refused' };
      u.nextDue = Infinity;
      return;
    }
    if (!this.data) {
      u.status = { kind: 'storage' };
      u.nextDue = mono + STORE_RETRY;
      return;
    }
    // The attempt is dated in /data before the read: a restart never reads sooner.
    const entry = this.entry(selector);
    entry.lastAttempt = this.now();
    try {
      await this.save();
    } catch {
      u.status = { kind: 'storage' };
      u.nextDue = mono + Math.min(this.config.interval, RETRY_AFTER_FAILURE);
      return;
    }
    this.check(gen);
    u.lastAttemptAt = mono;
    try {
      const result = await this.readUser(selector, u, account, acc.language, gen);
      u.status = { kind: 'ok', ...result };
      u.pauseStep = undefined;
      u.deniedStep = undefined;
      if (entry.pauseUntil !== undefined || entry.refused !== undefined) {
        delete entry.pauseUntil;
        delete entry.refused;
        u.refusedMem = undefined;
        await this.save().catch(() => {});
      }
    } catch (err) {
      if (err instanceof Stale) throw err;
      await this.failed(selector, u, entry, account, err);
    }
  }

  async failed(selector, u, entry, account, err) {
    const mono = this.monotonic();
    if (err instanceof Hold) {
      u.nextDue = mono + err.ms;
      return;
    }
    if (err instanceof Refused) {
      const credentials = credentialsOf(account);
      u.refusedMem = credentials;
      u.token = undefined;
      entry.refused = {
        a: this.fingerprint(credentials, 'a'),
        b: this.fingerprint(credentials, 'b'),
      };
      u.status = { kind: 'refused' };
      u.nextDue = Infinity;
      await this.save().catch(() => {});
      return;
    }
    if (err instanceof ZohoError && (err.code === 'rate_limited' || err.code === 'server')) {
      const step = u.pauseStep ?? PAUSE_FIRST;
      const pause =
        err.retryAfter !== undefined
          ? Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, err.retryAfter))
          : step;
      u.pauseStep = Math.min(PAUSE_MAX, step * 2);
      u.nextDue = mono + pause;
      entry.pauseUntil = this.now() + pause;
      u.status = { kind: 'paused' };
      await this.save().catch(() => {});
      return;
    }
    if (err instanceof TokenLimit) {
      u.nextDue = mono + PAUSE_FIRST;
      u.status = { kind: 'token_limit' };
      return;
    }
    if (err instanceof Denied) {
      const step = u.deniedStep ?? DENIED_FIRST;
      u.deniedStep = Math.min(DENIED_MAX, step * 2);
      u.nextDue = mono + step;
      u.status = { kind: 'denied' };
      return;
    }
    u.nextDue = mono + Math.min(this.config.interval, RETRY_AFTER_FAILURE);
    if (!(err instanceof ZohoError)) {
      // Gladys refused a calendar write or read (404, 429...): Zoho is not at fault.
      u.status = { kind: 'gladys' };
      this.logger?.warn(
        `Gladys refused a calendar request (${err?.status ?? err?.name ?? 'error'})`,
      );
      return;
    }
    u.status = { kind: 'failed' };
    this.logger?.warn(`Zoho read failed (${err.code})`);
  }

  // --- Zoho -----------------------------------------------------------------

  /** Two Zoho requests never closer than 250 ms. */
  async pace(gen) {
    if (this.lastRequestAt !== undefined) {
      const wait = this.lastRequestAt + REQUEST_GAP - this.monotonic();
      if (wait > 0 && !(await this.sleep(wait, gen))) throw new Stale('stale');
    }
    this.check(gen);
    this.lastRequestAt = this.monotonic();
  }

  /** The access token: kept in memory, renewed at most once a minute. */
  async token(u, account, gen, force = false) {
    const credentials = credentialsOf(account);
    const mono = this.monotonic();
    if (!force && u.token && u.tokenFor === credentials && mono < u.tokenUntil) {
      return { value: u.token, fresh: false };
    }
    if (u.lastTokenAt !== undefined && mono - u.lastTokenAt < TOKEN_MIN_GAP) {
      throw new Hold(TOKEN_MIN_GAP - (mono - u.lastTokenAt));
    }
    await this.pace(gen);
    u.lastTokenAt = this.monotonic();
    u.token = undefined;
    const r = await renewToken(account.region, account, {
      fetchImpl: this.fetchImpl,
      now: this.now,
    });
    this.check(gen);
    if (r.ok) {
      u.token = r.token;
      u.tokenFor = credentials;
      u.tokenUntil = this.monotonic() + Math.max(MINUTE, r.life - TOKEN_EARLY);
      return { value: u.token, fresh: true };
    }
    if (r.refused) throw new Refused(r.error);
    throw new TokenLimit(r.error);
  }

  /**
   * A Calendar API call with the token; a token turned down is renewed once
   * (a token renewed in this read and turned down again: Denied, never a
   * refusal of the credentials).
   */
  async withToken(ctx, call) {
    try {
      await this.pace(ctx.gen);
      return await call(ctx.token.value);
    } catch (err) {
      if (!(err instanceof ZohoError) || err.code !== 'token_rejected') throw err;
      ctx.u.token = undefined;
      if (ctx.token.fresh) throw new Denied('token');
      ctx.token = await this.token(ctx.u, ctx.account, ctx.gen, true);
      await this.pace(ctx.gen);
      try {
        return await call(ctx.token.value);
      } catch (again) {
        if (again instanceof ZohoError && again.code === 'token_rejected') {
          ctx.u.token = undefined;
          throw new Denied('token');
        }
        throw again;
      }
    }
  }

  async readUser(selector, u, account, language, gen) {
    const ctx = { u, account, gen, token: await this.token(u, account, gen) };
    const opts = { fetchImpl: this.fetchImpl, now: this.now };
    let calendars;
    try {
      calendars = await this.withToken(ctx, (t) => listCalendars(account.region, t, opts));
    } catch (err) {
      // The calendar list is the main route: a 403 there is a missing scope.
      if (err instanceof ZohoError && err.code === 'forbidden') throw new Denied('scope');
      throw err;
    }
    this.check(gen);
    if (account.names.length > 0) {
      calendars = calendars.filter((c) => account.names.includes(c.name.toLowerCase()));
    }
    const capped = calendars.length > MAX_CALENDARS;
    calendars = calendars.slice(0, MAX_CALENDARS);
    const wanted = calendars.map((c) => ({
      external_id: this.calendarId(selector, c.uid),
      name: c.name,
      ...(c.color ? { color: c.color } : {}),
    }));
    let gladysRefused = false;
    const calendarsSig = sha(JSON.stringify(wanted)).toString('hex');
    if (wanted.length > 0 && u.calendarsSig !== calendarsSig) {
      await this.write(gen, () => this.gladys.publishCalendars(selector, wanted));
      u.calendarsSig = calendarsSig;
    }
    this.check(gen);
    const known = await this.gladys.getCalendars(selector);
    this.check(gen);
    const wantedIds = new Set(wanted.map((c) => c.external_id));
    const prefix = this.gladys.externalId(`${selector}:cal-`);
    // A calendar gone from Zoho (or from the filter) twice in a row is deleted.
    for (const c of known) {
      const id = c.external_id;
      if (typeof id !== 'string' || !id.startsWith(prefix) || wantedIds.has(id)) {
        u.missing.delete(id);
        continue;
      }
      const count = (u.missing.get(id) ?? 0) + 1;
      u.missing.set(id, count);
      if (count >= MISSING_READS_BEFORE_DELETE) {
        try {
          await this.write(gen, () => this.gladys.deleteCalendar(id));
          u.missing.delete(id);
          u.cache.delete(id);
          u.sent.delete(id);
          u.calendarsSig = undefined;
        } catch (err) {
          if (err instanceof Stale) throw err;
          gladysRefused = true;
        }
      }
    }
    const skipped = new Set(known.filter((c) => c.sync === false).map((c) => c.external_id));
    const today = midnight(this.now());
    const from = today - DAYS_BACK * DAY;
    const to = today + (this.config.daysAhead + 1) * DAY;
    const untitled = untitledFor(language);
    let unreadable = 0;
    let truncated = 0;
    let netFails = 0;
    for (const c of calendars) {
      const calendarExt = this.calendarId(selector, c.uid);
      if (skipped.has(calendarExt)) continue;
      const byId = new Map();
      let complete = true;
      for (let s = from; s < to; s += RANGE_STEP_DAYS * DAY) {
        let page;
        try {
          // One day before each range: a time zone at the edge never hides an event.
          page = await this.withToken(ctx, (t) =>
            listEvents(account.region, t, c.uid, s - DAY, RANGE_DAYS, { ...opts, untitled }),
          );
        } catch (err) {
          // 403/404/unreadable on one calendar: that calendar only, the others go on.
          if (
            err instanceof ZohoError &&
            ['forbidden', 'not_found', 'invalid', 'too_large', 'http'].includes(err.code)
          ) {
            complete = false;
            break;
          }
          // A slow or unreachable calendar: left unread, the next ones are still tried;
          // two in a row means Zoho is out of reach.
          if (err instanceof ZohoError && ['network', 'timeout'].includes(err.code)) {
            netFails += 1;
            if (netFails >= 2) throw err;
            complete = false;
            break;
          }
          throw err;
        }
        this.check(gen);
        for (const e of page.events) {
          if (e.start < to && (e.end > from || e.start >= from)) byId.set(e.id, e);
        }
      }
      if (!complete) {
        unreadable += 1;
        continue;
      }
      netFails = 0;
      const sorted = [...byId.values()].sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
      if (sorted.length > MAX_EVENTS_PER_CALENDAR) truncated += 1;
      const items = sorted.slice(0, MAX_EVENTS_PER_CALENDAR);
      u.cache.set(calendarExt, items);
      if (!(await this.pushEvents(selector, u, calendarExt, items, gen))) gladysRefused = true;
    }
    return { calendars: calendars.length, capped, unreadable, truncated, gladys: gladysRefused };
  }
}
