---
'@bevel-software/platform-core-backend': minor
---

At most one build of a cache runs per generation. `TtlCache.getOrLoad` shares the in-flight load for that generation, so concurrent callers wait on one read of the source instead of starting one each. After an `invalidate()`, a replacement build can start while the old load is still settling, but the old result cannot be stored. Each build started through `TtlCache.getOrLoad` is timed by `cacheBuild`, logged with metadata only (cache name, workspace, generation, duration, outcome, never cache content) and recorded in the in-process diagnostics registry. Existing `get`, `begin`, `set` and `invalidate` behavior and all current callers stay the same.
