# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-09

### Changed

- Trademark notice for Zoho (no logo: its terms require prior permission)

## [0.1.1] - 2026-12-03

### Added

- Zoho Calendar calendars as Gladys calendars (`type: calendar`), read only:
  each user enables the integration in "My calendars" with their own Zoho
  "Self Client" (data centre, Client ID, Client Secret, refresh token) and,
  optionally, the names of the calendars to read.
- Read every 30 minutes by default (15 min to 3 h), from 30 days back to
  2 months ahead (1 month to 1 year), recurrences expanded by Zoho, 31 days per
  request; title, times, all-day, place and link kept.
- The access token kept in memory and renewed at most once a minute per
  account; refused credentials never sent again (across restarts) until they
  change; a 401/403 of the Calendar API never taken for refused credentials.
- 429 and 5xx pause the account (Retry-After bounded 1 min-6 h, else 10 min
  doubled), kept in /data; the attempt dated in /data before each read.
- Events deleted in Zoho pruned; a calendar gone from Zoho deleted after two
  reads; a calendar that cannot be read keeps its events.

[Unreleased]: https://github.com/LM1LC3N7/gladys-zoho-calendar/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-zoho-calendar/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-zoho-calendar/releases/tag/v0.1.1
