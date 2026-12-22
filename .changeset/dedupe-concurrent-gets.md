---
"@bevel-software/platform-core-frontend": patch
---

authFetch shares identical concurrent GET requests: a page that mounts several readers of the same list sends one request instead of one per reader. Each caller still reads its own response body. POSTs and requests with their own signal or other init options are never shared, and nothing is kept after the response arrives.
