---
'@bevel-software/platform-core-backend': minor
---

Adds in-process diagnostics collectors for slow work. A registry holds the git commands in flight, plus bounded per-subcommand totals over the last minute. It holds the cache builds in flight and the last 50 that finished. It holds the requests in flight by route pattern and user id, and the last 50 slow requests. Git argument lists lose every credential: the leading `-c` and `-C` pairs, every bare word after the subcommand, every value a flag carries, and everything after `--`. A `ProcessStats` class folds the event-loop delay histogram into 5 s buckets, and 12 buckets give a minute. It also samples CPU use. Nothing here reads a file, starts a git process or calls the network.
