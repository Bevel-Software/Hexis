---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

The Audit log records what admins do to app registrations. Registering an app, extending its secret, issuing a new secret and removing it each record one entry when they succeed: the admin, the action, the registration's client ID and its name at that moment, and the time. No entry holds a secret. Entries keep the admin's and the app's names as they were, and are pruned with the Audit log's other records, by the same retention window.

For admins, the Audit log page has a closed row "Admin actions" at its top: closed, it says when the latest action was; open, it lists them newest first, twenty at a time. `GET /api/audit/admin-actions` serves it and refuses anyone who is not an admin. Adds the `admin_actions` table (migration `0028_admin_actions`).
