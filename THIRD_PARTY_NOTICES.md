# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`). Its
code is its own: no third-party code is copied or ported. The only runtime
dependency is `@gladysassistant/integration-sdk` (Apache-2.0).

## Zoho Calendar API and Zoho OAuth (service)

At run time the integration calls, for each user who enabled it, the official
Zoho Calendar API (`https://calendar.zoho.<domain>/api/v1`, documented at
<https://www.zoho.com/calendar/help/api/introduction.html>) and the Zoho
accounts server (`https://accounts.zoho.<domain>/oauth/v2/token`, documented at
<https://www.zoho.com/accounts/protocol/oauth.html>), with the credentials of
that user's own Zoho "Self Client". Using them means accepting the Zoho terms
of service. "Zoho" and "Zoho Calendar" are names of Zoho Corporation, used here
only to say which service is read; this integration is not affiliated with Zoho.

The calendars and events read are the user's own data, pushed only to their own
Gladys calendars. Nothing of these data is shipped in this repository nor in
the Docker image (the test answers are made up).

Zoho and its logo are trademarks of Zoho Corporation Private Limited. This integration is unofficial and is not affiliated with, endorsed or sponsored by Zoho Corporation Private Limited.
