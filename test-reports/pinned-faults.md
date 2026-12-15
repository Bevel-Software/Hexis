# Pinned faults (`it.fails`): sort and diagnosis

Branch `test/pinned-faults`, cut from `feat/spaces-and-nodes` at `5c0eecd0d`.
Setup note: `packages/mcp-core` must be built before `core-backend` (`@bevel-software/platform-mcp-core`), else `tsc` fails. The pg suites read `TEST_DATABASE_URL` (`src/__tests__/pg-scratch.ts:21`).

## Part 2A: a draft's removal of the default branch's new file is lost by the bundle (spaces on)

Pin: `packages/core-backend/src/modules/workspace/__tests__/app-saves-without-checkout.pg.test.ts:317`. Status: **open, diagnosed, no code (proposal below)**.

Observed (pin turned to `it.only`): after the child branch is made, the draft reads `'---\nid: news\n---\n# News\n'`. The file comes back **with an id the server stamped on it**, which is the clue.

### What differs with spaces on
With spaces on, every read of the default branch into the nodes (`afterProjection`, `src/core/create-core-services.ts:1938-1949`) runs `IdRepair` (`src/modules/node-projection/id-repair.ts`): a Markdown file with no `id` gets one written into its front matter and **committed on the default branch as the platform** ("Give News.md an id of its own", `create-core-services.ts:1933`). It runs asynchronously after `mainMovesOn`'s pull. Seen in the run: main gets `Give Old.md…`, `Give Guide.md…`, `Give News.md…` commits after "News on main". With `spaces: false` there is no projection, so main never moves under the draft and the same steps pass.

So the default branch changes `News.md` (and `Old.md`, `Guide.md`) **after** the person read/saved over them on the draft. Two routes in `DraftBundler` then drop the removal, depending on timing; both seen in runs:

**Route 1: base mismatch, `draft-bundler.ts:369`** (the line where the two paths part).
The removal save carries `baseBlobId` = the blob of `'# News\n'` (what the draft read; DB row seen: `News.md blob_id=null base_blob_id=e6145…`). In `split()` the save goes to `after` only if `s.baseBlobId === contentOf(now.get(s.path))`. Main now holds the id-stamped blob, so it fails, and the removal falls into `plain` (line 375). `commitsFor(tip, plain)` lays the removal on the draft's tip, which never had `News.md`: the tree is unchanged, `tree === before`, `continue` (line 448). Nothing is committed for it, yet the save is in `landing` and `removeBundled` deletes the row (line 284). Floating reads then serve main's file again. With spaces off, base == main's blob, so the save is `after` + `must`, main is merged in, and the removal is committed over the merge.

**Route 2: merge conflict + settle, `draft-bundler.ts:221-226`.**
When `News.md` is still unstamped at bundle time, the removal is correctly `must`. But the draft also edited `Old.md`, and main's id stamp changed `Old.md` too, so `merge-tree` conflicts and `mergedWith` returns null. Making a branch from the draft bundles with `settle: true` (`create-core-services.ts:3237`; a checkout does the same at 3257), so the `must` save is "committed as it is" (logged: "1 save(s) put a file back… committed as they are and those files follow the default branch: KnowledgeBase/News.md"). As in route 1, that is a no-op on the tip, and the row is removed.

Why the removal is dropped: a removal of a file the draft's tip never had can **only** be kept on top of a merge of main. Every path that does not merge (a base that does not match main's blob now, or a merge that conflicts) commits it "as it is", which commits nothing, and the row is still removed. With spaces on, the platform's own id commits on main make both no-merge paths routine, not rare.

I tried a one-line widening of line 369 (a removal of a file `base` lacked goes to `after` whatever its `baseBlobId`). It fixes route 1 only; route 2 still drops it (seen). So this is not a sure ≤40-line fix, and **no code is committed**.

### Harness race (affects the pin's meaning)
In about 3 of 4 runs the pin "fails as expected" for the wrong reason: `mainMovesOn` (`app-saves-without-checkout.pg.test.ts:155-163`) does `pull --rebase` then `push HEAD:main`, and the server's async id-repair push lands in between: `! [rejected] HEAD -> main (fetch first)`. The pin is green whether or not the bundler is fixed. Suggested test fix: retry pull+push on `fetch first`, or wait for id-repair to settle before `mainMovesOn`.

### Options (lead decides)
1. **Never drop a no-op removal.** In `bundleOnce`, a save whose commit changed nothing (a removal of a path absent at the commit it was laid on) is not removed from the queue; it stays a save (held), or on `settle` it is written as a removal into the checkout after the checkout takes main in. Cost: about 20-40 lines in `draft-bundler.ts` plus the checkout-making path (`create-core-services.ts:3230-3260`). This closes both routes for removals. Edits are already safe, because committed on the tip they meet main as a conflict.
2. **Widen `split()` for removals** (my one-liner: `s.blobId === null && then.get(path) === undefined` goes to `after`/`must`) **plus** treat an id-only front-matter change on main as no change when merging (resolve a `merge-tree` conflict where one side only added `id:`, by adding the id to the draft's text). Cost: the one-liner is trivial; the id-aware merge is medium and touches every draft/main merge. Risk: a removal then silently wins over a human edit made on main after the person read the file.
3. **Stop IdRepair committing to the default branch under live drafts:** keep the id in the node store and write it into the file on the file's next real save (or on the next merge). Cost: a design change to D78-D87 id persistence. It removes the trigger of both routes and the harness race, but not the latent bundler hole (any human edit on main between read and delete still loses the removal by route 1).

Recommendation: 1 (closes the hole whatever moves main), and 3 or the id-aware merge later for the conflicts the id stamps cause on every edited page.

## Part 2B: change-runner revives an entry a live runner holds

Pin: `packages/core-backend/src/modules/change-queue/__tests__/change-runner.pg.test.ts:552`. Status: **fixed already (by `40bf61b0b`), pin was stale but could not turn by itself; turned in `a76c290cc`**.

What tells a live holder from a dead one is already in the code: a **timed claim**, the same "lease by timestamp" idea as a lock with an expiry.
- `claimNext` marks the entry `applying` with `claimedAt = date_trunc('milliseconds', now())` (`change-queue.store.ts:95`).
- `reviveApplying(olderThanMs)` puts back only claims older than `STALE_CLAIM_MS` = 2 min, or with no claim time (`change-queue.store.ts:228-236`; called from `drainAll`, `change-runner.ts:242`).
- Just before committing, the runner asks `holds(entry)`, which checks `status = 'applying' AND claimedAt = <its own claimedAt>` (`change-queue.store.ts:243-248`). A runner whose claim was taken back throws `ClaimLost` and settles nothing (`change-runner.ts:180`, `:158`).

Why the pin stayed "failing": its middle assertion (`expect(history).toEqual(['One','Two'])` right after the second runner's `drainAll`) asserted the **faulty** behaviour, where the new runner applies both. With the fix, the new runner leaves the young claim alone and commits nothing, so that line failed and kept the `it.fails` green. With the line changed to `[]` the test passes 3 of 3 runs, and the whole file passes (19/19). No `fix:` commit was needed.

Residual risks (no code, for the lead):
1. `holds()` and the commit are not atomic: a claim that turns 2 minutes old between the check and `deps.commit` can still be committed twice. That needs a runner slow by about 2 minutes at exactly that moment. To close it: do the commit under the deployment's keyed lock (`contracts/state`), keyed by workspace, or re-check `holds` after the commit and before `markApplied`/push. Cost: small, but it touches the push path.
2. No heartbeat: an apply that is legitimately longer than 2 minutes (a slow `checkoutDir` clone, a push that keeps retrying) loses its claim and its work is redone by another runner. This is safe (`ClaimLost`), but files it already wrote stay in the shared working tree uncommitted until the next entry for that path overwrites them. A heartbeat that refreshes `claimedAt` during `apply` would fix both, at about 20 lines plus a test.

## Part 1: the pins
(in progress)
