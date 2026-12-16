---
'@bevel-software/platform-core-backend': patch
---

Test runs can write a JSON report. Set `HEXIS_TEST_REPORT_DIR` to a separate directory for each shard; each `vitest run` in the backend package or the server app writes `backend.json` or `server.json` into that directory, so a test run split with `--shard` retains one report per shard. The new `scripts/test-manifest.mjs` turns those reports into a manifest and checks that the shards together ran every backend test file; compare against a collected reference also checks the case list. A database suite must have passed, and only the opt-in `MCP_PERF` timing probe may skip.
