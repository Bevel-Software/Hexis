---
"@bevel-software/platform-core-backend": patch
---

Every `/api` answer now carries `Cache-Control: no-store` unless its route sets its own value. Without a header, a browser caches a response heuristically: Chrome kept a `410` from `/api/workspace?branch=...` on disk, so the change-request dialog showed "HTTP 410" long after the branch existed again. Routes that already set their own `Cache-Control` keep it; answers outside `/api` are untouched.
