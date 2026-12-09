# TODO

## Before announcing

- [ ] Review r1 (high: cloud account, OAuth tokens, read only, no physical action).
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic at publication only.
- [ ] Store field not set in the manifest: `keywords` (Zoho, Zoho Calendar,
      agenda, calendrier, calendar, événements, OAuth).

## To watch (never tried with a real Zoho account)

- [ ] An empty range: Zoho may answer 204 (no body) instead of `{}`. Today only
      `{}` is an empty range; a 204 or any other object without `events` leaves
      that calendar unread (events kept, "1 not read"). If a real account does
      it, accept a 204 with an empty body as empty.
- [ ] Hosts per data centre: `accounts.zoho.<d>` / `calendar.zoho.<d>`, and
      `zohocloud.ca` for Canada. All resolve (checked from the VM on
      2026-12-03); the token endpoint answered `{"error":"invalid_client"}`
      with HTTP 200 and the Calendar API 401 `INVALID_OAUTHTOKEN` to made-up
      values (shapes used by the fake Zoho). `calendar.zoho.uk/sa/ca` never
      checked with a token.
- [ ] `byinstance=true`: the docs say the instances carry "minimal
      information"; the sample shows `uid`, `title`, `isallday`,
      `dateandtime` (with offset), no `location`, no recurrence id. The
      instance id is `sha(uid)` + start; check on a real account that each
      occurrence has its own start in `dateandtime`.
- [ ] Full-day events: `dateandtime.start/end` read as `yyyyMMdd`, end taken as
      exclusive (end ≤ start means one day). If Zoho writes the last day
      inclusive, several-day events lose a day: check and adjust `parseEvent`.
- [ ] The `range` dates are interpreted in the account time zone (not
      documented): each request starts one day early and the reads overlap by
      one day, so nothing is missed at the edges.
- [ ] No published request quota for the Calendar API: about 2 + 4 x calendars
      requests per read at the defaults; 429 pauses.
- [ ] `viewEventURL` (not in the docs sample) kept only if it is an https link
      on the Calendar host of the data centre.

## Decisions

- **Logo (2026-12-09)**: none (forbidden): https://www.zoho.com/terms.html (Trademark clause: no display or use of the Zoho trademarks without Zoho's prior permission) and https://www.zoho.com/branding/visual-guidelines.html (guidelines apply only "if we've approved your use of our logo"); holder Zoho Corporation Private Limited read in the terms. Trademark notice added.
- Version 0.1.0 set by hand (package.json, lock, manifest, docker_image). The
  User-Agent reads the version from package.json.
- `type: calendar`, `gladys_version: ">=5.2.0"` (the calendar type needs 5.2,
  above the usual 5.1.0); no `countries` (Zoho is worldwide); category
  `services` (where the catalog puts calendars), `transports: ["cloud"]`.
- Per-user credentials in `account_schema` (the calendar type refuses `oauth2`
  in milestone 1, and the Self Client needs no redirect). The integration
  cannot write an account value, so the grant code is exchanged by the user
  (curl command in the docs) and the refresh token pasted: it stays in the
  Gladys config, never in /data. Access token in memory only.
- `api_domain` of the token answer ignored: hosts fixed per data centre, so a
  token never travels to a host read from an answer; no redirect followed.
- Refused credentials (`invalid_code`, `invalid_client`,
  `invalid_client_secret`, `unauthorized_client`, in a 200 or a 400): two
  8-bit salted fingerprints in /data with different labels, the refused value
  itself in memory only (a new value is always tried in the same process,
  tested with a value whose fingerprints coincide). If /data cannot be written
  at that moment, the refusal lives in memory only: a restart may send the
  refused value once more. Any other token answer
  ("Access Denied", garbage) is a 10-minute pause, never a refusal.
- A token turned down by the Calendar API (401, or 400 INVALID_OAUTHTOKEN /
  INVALID_TICKET): renewed once in the read; a token renewed in that read and
  turned down again, or a 403 on the calendar list = "access denied" (scope),
  15 min doubled to 1 h, never a refusal. 403/404/unreadable on one
  calendar's events: that calendar only keeps its events.
- Token: at most one request per account a minute (Zoho: 10 per 10 min), kept
  until 5 min before `expires_in` (1 h by default).
- Read window: 30 days back to `days_ahead` ahead (2 months by default), in
  ranges of 31 days overlapping by one day; pushed windows cover 2000-2100
  (as gladys-openagenda), so Gladys holds exactly the last complete read and
  past events older than 30 days are pruned. A calendar not read in full
  pushes nothing.
- Calendar ids `<user>:cal-<sha(uid)[24]>`, event ids
  `<user>:<sha(uid)[24]>-<start s>` (or `-<yyyyMMdd>` for full days): the
  Zoho uids may hold `=`, `/`, `@`.
- Category "own" only, hidden calendars left out; optional filter by names
  (case-insensitive, 20 at most); 50 calendars and 3,000 instances per
  calendar at most.
- A calendar gone from Zoho (or from the filter) is deleted after two reads
  without it (one odd empty list deletes nothing).
- A sync toggle or a reconnection republishes the last read kept in memory,
  without a Zoho request; the in-memory read is lost at a restart (the next
  read happens at the interval, the Gladys calendars stay meanwhile).
- /data unreadable or not writable: nothing read (the attempt must be dated
  before the read), read again every 10 s.
- Description of events not read (`Accept: application/json+large` left out):
  personal data kept to the minimum.
- `.github/workflows/ci.yml`: `timeout-minutes: 30` on both jobs (as the other
  modules), so the first release tag must be pushed by hand.

## Next patch

- Review r2 minor (`_lots/lot27/reviews/zoho-calendar-r2.md`): `read -rs` and `HISTCONTROL` are bash only: say "bash" in the docs and give the zsh equivalent (`read -s`, `setopt HIST_IGNORE_SPACE`).
