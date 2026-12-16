---
'@bevel-software/platform-core-backend': minor
---

One build of a cache at a time. `TtlCache.getOrLoad` shares the in-flight load, so concurrent callers wait on one read of the source instead of starting one each, and a load that an `invalidate()` straddled still cannot store its stale result. Each build is timed by `cacheBuild`, logged with metadata only (cache name, workspace, generation, duration, outcome, never cache content) and recorded in the in-process diagnostics registry. Existing `get`, `begin`, `set` and `invalidate` behavior and all current callers stay the same.
