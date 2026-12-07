---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

The Deployment page has a row "App registrations" for admins: every client that signs in with a client ID and secret (Microsoft Copilot's kind), however it was registered, with its secret's state. Closed, the row says when a secret has expired or expires within 30 days, and for which app. An admin can extend a secret by a year while keeping it, register an app with a secret that lasts a year (with no redirect URL, Microsoft's Copilot redirect address is used), issue a new secret, show the client ID and URLs to paste into the agent, and remove a registration, which ends its sign-ins, refreshes and live connections. A secret is shown once, in the answer to Register or New secret. Each of the four actions writes one line to the server log, without the secret. Clients that register themselves through `/register` keep the 30 days they get today.
