---
'@bevel-software/platform-core-backend': patch
---

The auth middleware resolves the session once per HTTP request. It is mounted once per route group, so one request passed it several times and each mount resolved the session again, each resolution reading the account row from the database. A later mount now reuses the first resolution while the credential and the verifier stay the same, and asks for itself when either changes. The next request is read fresh again, so a password change or a switch-off still ends a session at its next request.
