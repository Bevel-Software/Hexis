# Test report: one change queue (dc0ef05c8, the old commit queue is removed)

Branch `test/one-change-queue`, from `feat/spaces-and-nodes` at `764b3e968`.

## Round 1

Head of the branch with the work of this round: `7ab4af846` (tests), plus this report's commit.

### Suites run

43 files of `packages/core-backend`: every suite in part A and every suite part B adds to. Run with Postgres 16 on port 55432 and at most 2 workers.

- **Totals:** 1143 passed, 1 pinned (`it.fails`, counted among the passed), 56 failed.
- **The 56 failures:** none comes from this feature. All are in four suites and come from `4fa0b2562` ("A draft never has a working copy"). See "Failing, not this feature" below.

Suites new or rewritten here:

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| core/one-change-queue-whole-server.pg (new) | 10 | 1 | 0 |
| version-control.service.releaseLock | 30 | 0 | 0 |
| version-control.service.facade | 120 | 0 | 0 |
| version-control.service.sync | 22 | 0 | 0 |
| version-control.service.update-from-target | 32 | 0 | 0 |
| version-control.service.delete-branch | 56 | 0 | 0 |
| version-control.service.folder-proposals | 27 | 0 | 0 |
| version-control.service.repository-replaced | 9 | 0 | 0 |
| version-control.routes.lock-path | 47 | 0 | 0 |
| version-control.tools | 80 | 0 | 0 |
| made-by-erasure.pg | 5 | 0 | 0 |
| account-erasure.approval-gate | 4 | 0 | 0 |
| account-erasure.draft-saves.pg (B7, already complete) | 5 | 0 | 0 |
| change-queue.store.pg | 13 | 0 | 0 |
| pii-backfill.pg | 19 | 0 | 0 |
| locking-filesystem | 56 | 0 | 0 |
| tools-over-nodes.pg | 216 | 0 | 0 |
| personal-folder-move.pg | 11 | 0 | 0 |
| kb-startup-runner | 48 | 0 | 4 (not this feature) |
| app-saves-without-checkout.pg | 14 | 0 | 1 (not this feature) |
| workspace.service.several-repositories | 4 | 0 | 3 (not this feature) |
| unzip-lands-as-one-commit | 6 | 0 | 48 (not this feature) |
| kb-sync.routes, readiness, tenant-runtime, tenant-host, and the other version-control suites | all | 0 | 0 |

`version-control.service.stuck-saves.pg.test.ts` is deleted. Every test in it was about `pending_commits` rows needing attention.

### Pins

1. **The merge answers without a write the runner could not commit.**
   - File: `packages/core-backend/src/core/__tests__/one-change-queue-whole-server.pg.test.ts`
   - Test: "a merge out of the default branch whose waiting write cannot be committed refuses, or says so, instead of answering without it" (`it.fails`).
   - What happens: a write to `main` waits in the change queue, and the runner fails on it ("the working copy is away"). `merge_branch {source: main, target: admin/ocq-failing}` then answers 200 `{"outcome":{"kind":"nothing-to-merge",...}}`, and the target does not hold the write.
   - Where it comes from: `VersionControlService.settleWrites` (version-control.service.ts, "A failure is said, never acted past") awaits `queueDrain`. That is wired to `ChangeRunner.drain` (create-core-services.ts:2046), which never rejects. `drainNow` marks the entry failed, retries up to `ATTEMPTS = 3`, logs, and returns. So the merge goes on.
   - What this contradicts: UPGRADING ("What waits on a branch is committed before the merge") and the `merge_branch` description ("What was written to `source` and is not committed yet is committed first").
   - Nothing is lost: the node holds the write, and the entry stays `failed` with its reason. After `requeueFailed` (the runner's slow pass does this every minute), the next merge holds it. The test beside the pin asserts all of this.
   - Not fixed here: it needs a decision on what the drain reports (reject on an entry left failed, or answer a refusal kind), and changes to the tool schemas.

### Production fixes for the lead to review

1. `0b586358c` **fix: a pull conflict no longer says a recovery was queued.**
   - `syncConflictMessage` (the sync banner and the kb-sync answer) said "Recovery is queued; if this stays, open the files ...".
   - `PullRebaseConflictError` (a 409) said "Automatic background recovery has been queued."
   - Nothing is queued since dc0ef05c8. Both now say "Open the files on <branch> in Hexis, keep what you want, and save."
   - Shown by `version-control.service.sync.test.ts`, which pins the sentence. Tests updated in `db73f61e1` (sync, kb-sync.routes, releaseLock).

### What part B found (passing)

- **B1:** a write to `main`, then `merge_branch` and/or `update_branch` out of it at once (also both concurrently). Each waits for the held runner and holds the write; the write is committed once, by its writer. With a draft as the source, its saves are bundled before the merge. With a failing runner: see pin 1.
- **B2:** `merge_branch` answers `merged | nothing-to-merge | conflicts-need-resolution`; `update_branch` answers `merged | nothing-to-merge | conflicts`. Neither schema nor description names `pending-commits`, `pending`, `needsAttention`, `stuck` or "waits up to" (internal and external catalogs).
- **B3:** a lock, a write under it, the release: one commit by the writer, on `main` (through the runner) and on a draft (through its bundle). A lock taken and released with no write: no commit.
- **B4:** start-up carry-over.
  - An uncommitted file and an edited file are committed in one commit by "Bevel Workflow", "Keep the changes saved before the upgrade", and pushed. The nodes hold the file after the start, and the next start carries nothing.
  - With an entry waiting in the change queue (`changesWaitFor` true), the working copy is left alone.
  - A push refused by a pre-receive hook: a warning, the start goes on, the commit is kept locally, and the next start pushes it.
- **B5:**
  - 0043 on a database with `pending_commits` rows (one `pending`, one `needs_attention`, table as in the 0042 snapshot): it applies, the start runs, a write reaches git, and a second start is ready.
  - A database from before sealing (history before 0016, rows planted in clear): one `runCoreMigrations` drops the table and seals `users`; a second writes nothing.
- **B6:**
  - `/api/ready` with only a draft's save waiting: `commitQueue.ok`, `oldestPendingSeconds: null`.
  - With a default branch's entry held: its age is reported. Backdated 11 minutes: `degraded`, `ok: false`.
  - `oldestWaitingAt`: no ids answers the oldest of all; `[]` answers null; both spellings of a slashed workspace id find the same entry. Waiting, applying and failed entries count; applied and conflict entries do not.
- **B7:** covered by `account-erasure.draft-saves.pg` ("and the change queue": waiting, applied and bot entries; entries queued while the erasure ran, as author and as the person behind a bot), all passing. `account-erasure.approval-gate` now asserts the two after-commit sweeps of `change_queue`.

### Readable text that still names the old queue (part C)

Fixed: the two sentences above (`0b586358c`).

Not changed (operator-facing logs):
- `git.service.ts:5210` logs "working tree is dirty while pending commits drain (expected — the background worker is catching up)".
- `git.service.ts:5216` logs "... with NO queued pending commits — ... likely indicates a missed lock-release commit". The probe is now the change queue or a held lock, so both sentences name a queue and a worker that are gone.
- `recovery-bot.ts:22` logs under the category `pending-commits`.
- `lifecycle.ts:399` (`CommitsNotHeldError`, a 503 a caller can read) says "another process is still writing queued commits". This is arguably still true of the change queue, so left as is.

Tool descriptions (`merge_branch`, `update_branch`, `delete_branch`, `branch_status`) and the agent guide: nothing names the old queue.

### Failing, not this feature (not pinned)

All fail because a draft no longer has a working copy (`4fa0b2562`, before dc0ef05c8). The tests ask for a checkout of a draft or of `current-company-state`, which is an ordinary branch in the suite:
- `unzip-lands-as-one-commit` (48): `Error: "drop-draft" is a draft: it has no working copy on disk`.
- `workspace.service.several-repositories` (3): `BranchNotFoundError: There is no branch named alice/x`. Its `knownWorkspaces` assertions were replaced by `listClonedWorkspaces`.
- `kb-startup-runner`, the "credentials" block (4): `BranchNotFoundError: There is no branch named current-company-state`.
- `app-saves-without-checkout.pg` (1): line 391 expects `getOrCreateForBranch(draft)` to make a checkout.

### Not run

- `hexis-mcp/src/__tests__/catalog-watch.test.ts`, `core-frontend/.../Toolbar.test.tsx`, `git.service.pull.test.ts`, `git.service.commitFile.strayPath.test.ts`, `repo-path.test.ts` and `workspace.routes.file-writes.test.ts` name the old queue in comments only. They were not changed; the last four ran as part of part A and pass.
- Full package runs (not asked for).
