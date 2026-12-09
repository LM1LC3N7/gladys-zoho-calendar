# Zoho Calendar for Gladys Assistant

**Unofficial**, not affiliated with Zoho. Never tested with a real Zoho account
yet: the requests and answers come from the official documentation (Zoho
Calendar API, `zoho.com/calendar/help/api`, and Zoho OAuth, read on
2026-12-03); the test answers are made up.

A Gladys Assistant external integration of type `calendar`: the calendars of
each user's Zoho Calendar account become their Gladys calendars (private until
shared, then usable by the scene trigger "A calendar event is coming"). Read
only.

- Each user enables it in **My calendars** with their own Zoho "Self Client":
  data centre, Client ID, Client Secret and refresh token (kept by Gladys,
  sent only to the accounts server of that data centre). The access token stays
  in memory, renewed about once an hour.
- Every 30 minutes by default, the own calendars (or the names listed) are read
  from 30 days back to 2 months ahead, one instance per occurrence
  (`byinstance=true`, 31 days per request).
- Refused credentials are never sent again until they change; 429/5xx pause the
  account (Retry-After, kept in /data); a 401/403 of the Calendar API is never
  taken for refused credentials.

Guides: [English](docs/en.md) · [Français](docs/fr.md).

## Development

```bash
npm install
npm test                 # node --test, virtual clock, a scripted Zoho, the fake Gladys
npm run lint && npm run format:check
node scripts/mutants.mjs # mutation check of the guards (use memcap)
```

Requires Gladys 5.2.0 or later (`type: calendar`). Licence: Apache-2.0
(`LICENSE`); notices in `THIRD_PARTY_NOTICES.md`.

Zoho and its logo are trademarks of Zoho Corporation Private Limited. This integration is unofficial and is not affiliated with, endorsed or sponsored by Zoho Corporation Private Limited.
