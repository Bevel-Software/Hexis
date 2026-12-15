# Agent tool space paths: test report

Branch `test/agent-tool-space-paths`, from `feat/spaces-and-nodes` at `38fbb49f7`.
Environment: Node 22, Postgres 16 in Docker (`TEST_DATABASE_URL`), real git, at most 2 vitest workers.

## Counts

New suite `packages/core-backend/src/core/__tests__/agent-tool-space-paths.pg.test.ts`
(whole server over HTTP, the agent tool routes, real git, scratch Postgres; harness in
`agent-tool-space-paths-platform.ts`): **37 passed, 0 failed**, of which **7 are `it.fails` pins**.

Before the two `fix:` commits below, the same suite had 4 real failures (behaviour 1 and 3 on a space with its own repository).

Wider runs on the final tree:

| Run | Passed | Failed |
| --- | --- | --- |
| `src/modules/spaces`, `version-control/agent-tools`, `workspace.tools`, `agent-downloads`, `write-denial`, `agent-guide` | 749 | 1 (pre-existing, below) |
| `spaces-whole-server`, `grep-on-draft`, `drafts-without-working-copy`, `every-file-in-a-space`, `version-control.several-repositories`, `workspace-tmp.tools` | 137 | 2 (pre-existing, below) |

Typecheck (`tsc --noEmit`) and eslint on the changed files: clean.

## Setup

Two spaces, each with a draft:
- `Sales`: made through `POST /spaces`, kept in a repository of its own (`sales`, folder `""`). Draft `admin/sales-edit`.
- `KnowledgeBase`: a folder of the first, shared repository. Draft `admin/kb-edit`.

Zed, a second person, may read and write `Team` of each space and is denied write on `Team/Locked.md`. Zed may not read `Pricing.md`.

## What is covered (each for both kinds of space)

1. compare_file with plain `from`/`to`: `main..draft` and `draft..main`, on the draft and on `main`. Also the qualified `~key~branch` form.
2. request_file_download on `main` and on the draft. Files, a folder and its `files`, and a refusal (`not found`) are all answered by space path. The link serves the right bytes. One call that mixes both repositories gives one file of each. A path in no space (`knowledge-base/Nowhere/x.md`) and one in a personal space are refused with a reason, and the rest of the call still answers.
3. Refusals:
   - write_file `create` on an existing file (exact sentence and `path`);
   - write_file `update` on a missing file;
   - delete_folder (Zed, on `main`) refused for the child `Team/Locked.md`, naming the child and its folder;
   - move_file to a taken destination in a folder (`A file named Acme.md already exists in Deals.`);
   - the history tools read_file_at, list_file_changes and compare_file (Zed): `read-denied`, `path` and sentence `Sales/Pricing.md`;
   - write_file `write-denied` details `path`;
   - set_access revoke of an inherited grant: `path` of the folder above.
4. branch_status with `branch` and `space`, no path: `uncommittedPaths` right after a save, then `changedPaths` once committed, all `Sales/...` (`KnowledgeBase/...` for the shared one). `uncommittedPaths` is `[]` after the commit.

## Production fixes (for review)

- `189764843` fix: compare_file reads a plain `from: main` in the workspace's repository.
  The tool handler's `inward` turns `from` (a branch input) named `main` into `~primary~main`. `to` is not a branch input, so it stays plain. compare_file kept a qualified name as it came. So on a space with its own repository, `compare_file {branch: "admin/sales-edit", path: "knowledge-base/Sales/Pricing.md", from: "main", to: "admin/sales-edit"}` answered `400 {"error":"unknown branch: main"}`. With `from` and `to` swapped, the same call worked. Behaviour 1 was therefore still broken for `from`.
  Fix (`version-control.tools.ts`): a `from` or `to` equal to the deployment's default branch, in a workspace of another repository, means that repository's default. This is the rule `branchInRepository` already applies to `branch`.
  Side effect to review: an explicit `~primary~main` passed for a file of `Sales` now also compares Sales' `main`. Before, it was always "unknown branch".
- `15a1aaa41` fix: a refusal names the space path in its fields and in a history tool's sentence (`tool-space-paths.ts`, `workspace.tools.ts`, `version-control.tools.ts`). Before it, on `Sales`:
  - `read_file_at` / `list_file_changes` / `compare_file` (Zed) → `403 {"kind":"read-denied","path":"Pricing.md","error":"You don't have permission to read \"Pricing.md\"."}`. The history tools name the path with no repository folder in front, so the turn never matched it. Now an opt-in `bareNames` option (history tools only) turns that form: quoted in the sentence, and as a whole field, the path passed or one below it.
  - `set_access {path: "knowledge-base/Sales/Team/Plan.md", action: "revoke", ...}` → `409 {"kind":"inherited","path":"knowledge-base/Team", ...}`. A domain refusal carries its fields as `payload`, not `details`. Both are turned now.
  - `write_file` (Zed, overwrite `Sales/Pricing.md` on the draft) → `403 {"kind":"write-denied","path":"knowledge-base/Pricing.md", ...}`. The write denial is built after the turn, from the handler's own error. Now the denial is turned, exactly once.

## Existing tests updated

- `spaces-whole-server.pg.test.ts`, "request_file_download finds a file of a space kept in a repository of its own": this was an `it.fails` pin of the old answer (`refused: not found`). It passes since `f2226ec21`, so it is now a plain `it`.

## Pins (`it.fails`): still in repository form on a space with its own repository

Each pin sits beside the same call on `KnowledgeBase`, which passes as a plain test.

1. **set_access, inherited grant sentence.** `set_access {path: "knowledge-base/Sales/Team/Plan.md", action: "revoke", verb: "write", principal: "Zed <zed@example.com>"}` → `error: This access comes from the folder "knowledge-base/Team". ...` (the `path` field is fixed). The sentence names an ancestor of the passed path, and the turn only matches the passed paths and the paths below them.
2. **move_file / copy_file to a taken destination at the top of the space.** `move_file {branch: "admin/sales-edit", src: "knowledge-base/Sales/Free-Sales.md", dest: "knowledge-base/Sales/Pricing.md"}` → `409 A file named Pricing.md already exists in knowledge-base.` The shared space answers `... in KnowledgeBase.` Here `entryExistsMessage` names the repository folder.
3. **move_file of a file with rules of its own, on a draft.** `move_file {branch: "admin/sales-edit", src: "knowledge-base/Sales/Pricing.md", dest: "knowledge-base/Sales/Moved.md"}` → `400 "Pricing.md" has access rules of its own, ...`. The shared space answers `"KnowledgeBase/Pricing.md"`.
4. **write-denied `reason`.** `write_file` (Zed, `Sales/Pricing.md`, draft) → `reason: You don't have read access to "Pricing.md"; ...`. The shared space answers `"KnowledgeBase/Pricing.md"`. The `path` field and the error sentence are fixed.
5. **write_files, refused item `message`** (an answer, not a refusal). `write_files {branch: "admin/sales-edit", files: [{path: "knowledge-base/Sales/Pricing.md", mode: "create", ...}]}` → `files[0].message: "\"knowledge-base/Pricing.md\" already exists — ..."` (the item's `path` is right).
6. **delete_folder awaiting confirm, `message`** (an answer). `delete_folder {branch: "admin/sales-edit", path: "knowledge-base/Sales/Deals"}` → `message: Nothing was deleted: "knowledge-base/Deals" holds 1 file, ...`. Seen in a probe, not pinned: after `confirm: true` the message is `Deleted "knowledge-base/Team" and its 2 files.`
7. **request_file_download folder zip entries.** The `Sales/Deals` zip holds `Deals/Acme.md`, and the `KnowledgeBase/Deals` zip holds `KnowledgeBase/Deals/Acme.md`. Following the tool description (put it back with apply_file_upload at `knowledge-base/`), the Sales zip would land in a space `Deals`.

## Other observations (not pinned)

- On a **draft**, Zed's `delete_folder {path: ".../Team", confirm: true}` deleted `Team/Locked.md`, a file Zed is denied write on. This happened in both kinds of space. On `main` the same call is refused. I am not sure whether drafts are meant to enforce a deny, so it is reported only.
- `compare_file` output schema still says `path` is "The file, repository-relative". It answers `Sales/Pricing.md`.
- `commit_change {branch: <draft>}` answers **500** `"admin/sales-edit" is a draft: it has no working copy on disk`. `write_file` / `mkdir` under a path whose parent is a file answer **500** `Path is not a directory: ...`. Both happen in both kinds of space. They are status-code issues, not path issues.
- The diff header of `compare_file {from: <draft>, to: "main"}` on the draft reads `diff --git b/Pricing.md a/Pricing.md`, with a/b reversed.
- Draft saves become a commit only when something settles them (for example compare_file). With no such call, `changedPaths` stayed empty for over 100 s.

## Pre-existing failures (also fail at `38fbb49f7` without my changes)

- `version-control.tools.store-reads.test.ts` "answer as they answer on its checkout ...": `expect(await exists(checkoutDir())).toBe(true)` gets false.
- `spaces-whole-server.pg.test.ts` "keeps a 0.46 repository's files as they are ...": a list `toEqual([StringContaining "marker", ...])` mismatch at line ~1322.
- `drafts-without-working-copy.pg.test.ts` "retires the source branch of a change request merged into a draft": an `it.fails` pin that now passes ("Expect test to fail"). The pin is stale, it is outside these four behaviours, and I left it as it is.

## Not run

- The full core-backend suite and the agent-guide benchmark (private repository). Only the suites listed above were run.
- Windows and case-insensitive filesystems.
