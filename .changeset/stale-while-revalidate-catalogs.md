---
'@bevel-software/platform-core-backend': minor
---

Catalog reads no longer wait for a rebuild. After the TTL ends, `TtlCache.getOrLoad` serves the last value while one background reload runs, and callers that need an exact value pass `{ fresh: true }` to wait for that reload. The skills, tool manuals, plugins and plugin-links catalogs use this: listings answer at once after expiry, while writes, deletes, sign-in reads and the catalog revision stay exact. A failed reload keeps the last value and is logged; the next read retries.
