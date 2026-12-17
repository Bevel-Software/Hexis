---
"@bevel-software/platform-core-backend": patch
"@bevel-software/platform-core-frontend": patch
---

One request lists the open join requests of every plugin the caller manages. The Library landing page showed one banner per managed plugin, and each banner asked for its own plugin's requests, so a manager of many plugins sent one listing per plugin per page load, each repeating the manager check and the change-request lookup. The banners now share one listing; a plugin the bulk answer does not name, and the refetch after an access edit or an accept, still asks the per-plugin route. `GET /api/plugins/join-requests` answers `{ byPlugin }` with an entry for every managed plugin, an empty list included.
