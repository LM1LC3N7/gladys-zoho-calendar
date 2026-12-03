# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration** of type `calendar` (Node.js 22+,
ESM, no build step, sandboxed Docker container, `@gladysassistant/integration-sdk`
0.16). For each user who enabled it, it reads the calendars of their Zoho
Calendar account (official Calendar API, the user's own Zoho "Self Client":
refresh token in the Gladys account values, access token in memory) and pushes
them as Gladys calendars. Unofficial. Read-only.

## Commands

```bash
npm install
npm test                                  # node --test (or gi test)
npm run lint && npm run format:check
memcap node scripts/mutants.mjs           # mutation check, one mutant at a time
```

## Architecture

```
index.js            SDK wiring only (src/handlers.js)
src/app.js          App: lifecycle, config, accounts, /data, schedule, token,
                    refusals, pauses, calendar writes, status
src/zoho.js         token renewal, calendar list, event instances, parsing (pure)
src/windows.js      disjoint sub-windows of at most 500 events (pure)
src/config.js       the settings and the account values normalized
src/http.js         the only network access (User-Agent, bounds, no redirect)
src/store.js        /data state file (missing vs unreadable, atomic write, 0600)
src/i18n.js         status texts (en, fr)
src/constants.js    hosts per data centre, manifest keys, bounds, rhythm
```

## Module rules

- **Secrets**: the Client Secret, the refresh token and the access token never
  in a URL, a log, a status, /data or an error; hosts fixed per data centre.
- **Refusal**: only the token endpoint refuses credentials; a 401/403 of the
  Calendar API never does. Refused values are never sent again until changed.
- **Never more than the interval**: the attempt is in /data before the read; a
  toggle or a reconnection republishes from memory.
- **Never a partial calendar**: a calendar not read in full pushes nothing.
- **Ids are forever**: calendar `<user>:cal-<sha(uid)>`, event
  `<user>:<sha(uid)>-<start>`; config and account keys.
- Bilingual texts (en/fr), CHANGELOG `[Unreleased]`, versions by the Release
  workflow only.

## Rules

- **External ids are forever.** Calendar and event ids are user-scoped
  (`gladys.externalId(`${user}:…`)`, the core's `ext:<selector>:<user>:`
  prefix); changing a rule creates new calendars and orphans the old ones. The
  same goes for every key users store: `config_schema`, `account_schema`.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume. Never log tokens, passwords or API keys.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand — except for a hand-pushed release tag, which bumps all three
  together before tagging (0.1.0 was set that way when leaving the template). `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`type: "calendar"`: 5.2.0). `test/manifest.test.js` ties the manifest to
  the code (defaults, choices, keys, handlers): change both sides together.
- **User-facing text** is bilingual (English and French): status texts,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network.
