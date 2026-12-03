// -----------------------------------------------------------------------------
// The only place that talks to the network: `fetch` with a timeout, the
// module's User-Agent, and a body read up to a bound, never whole. No redirect
// is followed (a token never leaves for another host). Tokens and secrets
// never appear in an error, a log or a URL: the refresh token travels in a
// POST body, the access token in the Authorization header. Adapted from
// gladys-openagenda (same author, Apache-2.0).
// -----------------------------------------------------------------------------

import { HTTP_TIMEOUT, USER_AGENT } from './constants.js';

export class ZohoError extends Error {
  /**
   * `code`: 'token_rejected' (the access token was turned down: 401, or 400
   * INVALID_OAUTHTOKEN / INVALID_TICKET), 'forbidden' (403), 'not_found'
   * (404), 'rate_limited' (429), 'server' (5xx), 'http', 'network',
   * 'timeout', 'too_large', 'invalid'.
   */
  constructor(code, message, { status, retryAfter } = {}) {
    super(message);
    this.name = 'ZohoError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** Retry-After (seconds or an HTTP date) -> milliseconds, undefined when absent or invalid. */
export function retryAfterMs(value, now) {
  if (typeof value !== 'string' || value.length > 64) return undefined;
  if (/^\d{1,9}$/.test(value.trim())) return Number(value.trim()) * 1000;
  // An HTTP date names its day and month: a bare number or sign is not one.
  if (!/^[A-Za-z]{3}, /.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/** The body as text, refused past `limit` bytes (read in chunks, never whole). */
export async function readBounded(response, limit) {
  const tooLarge = () => new ZohoError('too_large', `The answer is larger than ${limit} bytes`);
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel?.().catch(() => {});
    throw tooLarge();
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > limit) throw tooLarge();
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function networkError(err) {
  const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
  return timedOut
    ? new ZohoError('timeout', 'Zoho did not answer in time')
    : new ZohoError('network', 'Zoho is unreachable (network error)');
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The `error_code` values of a Calendar API error body (`{ error: [{ error_code }] }`). */
export function errorCodes(body) {
  const list = Array.isArray(body?.error) ? body.error : [];
  return list
    .map((e) => (typeof e?.error_code === 'string' ? e.error_code.slice(0, 64) : ''))
    .filter(Boolean);
}

const TOKEN_CODES = new Set(['INVALID_OAUTHTOKEN', 'INVALID_TICKET', 'OAUTH_TOKEN_EXPIRED']);

/**
 * One exchange: resolves `{ status, body }` for a status of `bodyOn` (200 by
 * default; body: the parsed JSON, undefined when it is not JSON), throws a ZohoError otherwise. `limit` bounds
 * the body, `timeout` the whole exchange (body included).
 */
export async function request(
  url,
  {
    method = 'GET',
    headers = {},
    form,
    limit,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    timeout = HTTP_TIMEOUT,
    bodyOn = [200],
  } = {},
) {
  const init = {
    method,
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(Math.max(1, timeout)),
    redirect: 'error',
  };
  if (form) {
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(form).toString();
  }
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (err) {
    throw networkError(err);
  }
  const { status } = response;
  if (status === 429 || status >= 500) {
    await response.body?.cancel?.().catch(() => {});
    const served = Date.parse(response.headers?.get?.('date') ?? '');
    const retryAfter = retryAfterMs(
      response.headers?.get?.('retry-after'),
      Number.isFinite(served) ? served : now(),
    );
    if (status === 429)
      throw new ZohoError('rate_limited', 'Zoho asked to slow down (429)', { status, retryAfter });
    throw new ZohoError('server', `Zoho answered ${status}`, { status, retryAfter });
  }
  let text;
  try {
    text = await readBounded(response, limit);
  } catch (err) {
    throw err instanceof ZohoError ? err : networkError(err);
  }
  const body = parse(text);
  // The token endpoint tells a refusal in the body of a 200 or a 400.
  if (bodyOn.includes(status)) return { status, body };
  const codes = errorCodes(body);
  if (status === 401 || (status === 400 && codes.some((c) => TOKEN_CODES.has(c)))) {
    throw new ZohoError('token_rejected', `Zoho turned the access token down (${status})`, {
      status,
    });
  }
  if (status === 403) throw new ZohoError('forbidden', 'Zoho answered 403', { status });
  if (status === 404) throw new ZohoError('not_found', 'Zoho answered 404', { status });
  throw new ZohoError('http', `Zoho answered ${status}`, { status });
}
