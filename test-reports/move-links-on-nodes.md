# move_file rewrites links on a default branch (92e552ba6), compare_file settles first (466b24d65)

Branch `test/move-links-on-nodes`, from `origin/feat/spaces-and-nodes` at `92e552ba6`.
Whole server on Postgres 16 with real git (`startPersonalPlatform`), at most 2 vitest workers.

New suite: `packages/core-backend/src/core/__tests__/move-links-on-nodes.pg.test.ts`.
The move cases run in a space that is a folder of the first repository (`KnowledgeBase`), in a space kept by
Hexis in a repository of its own (`Hand Book`), and in a personal space.

## Harness (local fix, the version from `test/start-writes-nothing` wins at merge)

At `92e552ba6` the harness did not load (`defaultKbTemplateDir` is gone). Smallest local fix:
`personal-platform.ts` and `spaces-whole-server.pg.test.ts` drop the `kbTemplateDir` line, and a new deployment's
seed is an empty folder in place of `cp(defaultKbTemplateDir(), …)`; `__tests__/existing-deployment.ts` makes the
folder in place of copying the template.

## Results, part A and B (at the fix commit `9f56f9f8a`)

| Suite | Passed | Pinned (`it.fails`) | Failed |
|---|---|---|---|
| `move-links-on-nodes.pg.test.ts` (new) | 31 | 4 | 0 |
| `tools-over-nodes.pg.test.ts` | 214 | 0 | 2 (the old move_file answer, updated and passing since; see below) |
| `modules/workspace/__tests__/move-links.test.ts` | 14 | 0 | 0 |
| `drafts-without-working-copy.pg.test.ts` (other session's, run for the compare fix) | 8 | — | 5, see below |

- `tools-over-nodes` "move_file: moves the node, says links are not rewritten…" expected the old answer. I updated it
  to the new one: `links` (with the `unsearched` sentence, since Wes may not read the whole space) and
  `message: 'Moved.'`. "write_files over nodes … one commit by the caller follows" failed once, in one run, for a
  space kept by Hexis: the last commit was the rules' `access.md` commit landing in between (`git log -1` with no
  path). A race in that test, not this feature; it passed in the final run.
- `drafts-without-working-copy`: 4 of its `it.fails` pins now pass, which vitest reports as failures ("Expect test
  to fail"): the two "compares a file that is only a save on the draft (not bundled yet)…" pins (fixed by 466b24d65
  plus the fix below), "merges a change request whose target is a draft" and "names a tool declared only on a
  draft in list_tool_setup (onBranchOnly)". The fifth failure, "lives through the app routes… zip", answers
  `403 Download permission required` and is not about this feature. That session keeps its own tests, so I left
  them unchanged.

### What was confirmed

- A1: a file moved to another folder and renamed. The link to it, the anchor link and the relative link out of it
  are rewritten. The nodes hold the new text at once. There is exactly one new queue entry and one new commit,
  `Move M1/Docs/target.md to M1/Archive/2026/renamed.md`, holding the add, the delete, the edited page and a
  `.gitkeep` for the emptied folder (a folder is a node of its own since 54944219e). Git holds what the nodes hold.
  This holds in both repository spaces. In the personal space: the same rewrite, the personal-space sentence after
  `Moved.`, nothing queued.
- A2: a folder moved: links between its files stay as they are; links into it and out of it are rewritten; one
  commit. The same in the personal space.
- A3: relative, angle-bracket, anchor, percent-encoded, root-absolute, reference-style and image links (`.svg`,
  with and without a title). On the folder space the default branch gives the same `links` report and the same
  page text as a draft given the same content and the same two moves. For a space kept by Hexis, see pin 1.
- A4: `rewriteLinks: false` moves, answers no `links`, and leaves the page as it was. `dryRun: true` answers the
  same `links` report as the real move afterwards; nothing moves, no queue entry, no commit.
- A5: a page Wes may read but not write is under `notRewritten` with `no write access` and its link, and the move
  happens. A page Wes may not read is named nowhere (neither its folder nor its name is in the answer), and
  `unsearched` carries the sentence.
- A6: a concurrent `edit_file` through the tool, run in the same instant as the move. The first rounds answer 409
  with the exact sentence; nothing is moved and the edit is kept. See pin 2 for the case that loses the rewrite.
- A7: 201 linking pages: the dry run answers `allowed: false` with the cap sentence, and the move answers 400 with
  it. Nothing moved, no queue entry, no commit. The same in the personal space.
- A8/A9: `transcripts/` and `probes/` pages are neither searched nor rewritten. An HTML page is under
  `notRewritten` with `html page` and its `href`.
- A10: the moved page keeps `id:` in its frontmatter. A page linking by id is untouched, and
  `GET /workspace/:id/resolve-id/:id` answers the new path. The personal space keeps the id too; resolve-id
  answers only for a repository, so it was not asked there.
- A11: a move into another space is refused with `cross_space_move`. A page in another space linking to the moved
  file by root-absolute path is NOT rewritten: confirmed, as intended for now. A draft's move would rewrite it,
  because its planner sees every file of the repository.
- B: on a draft, a new file, an edit and a delete, each compared at once (not bundled; the bundle window is set to
  10 min) through `compare_file` by plain names, `compare_file` by references, the app route by plain names and the
  app route by references: the diff shows each change. On a default branch, a write and then an immediate compare
  from a draft made before it shows the write, by tool and by route. A compare when nothing waits makes no commit
  on either side.
- The app route names a file of a space kept by Hexis by its path in that repository (`knowledge-base/<path>`),
  as resolve-id answers it. With the tool's address (`knowledge-base/Hand Book/<path>`) it answers an empty diff.

## Production fixes for the lead to review

- `9f56f9f8a` fix: compare_file settles a side named plainly in the workspace's repository
  (`version-control.service.ts`, `compareFile`). 466b24d65 settled each side by the name given. The app route
  passes `from=main` plainly, and a plain name is neither a default branch nor a draft, so every compare through
  the route answered `404 {"kind":"branch-not-found","branch":"main","error":"There is no branch named main."}`.
  Each side is now resolved with `branchInRepositoryOf(branchForWorkspaceId(workspaceId), side)` before it is
  settled; a side in another repository is skipped, and the diff refuses it as before. Shown by "route, plain
  names: …" here and by drafts-without-working-copy "compares the same file once the saves are bundled, by tool
  and by route…", which failed at 92e552ba6 and passes with the fix.

## Pins

1. `A3 every link form …`, space kept by Hexis only. A draft takes a root-absolute link as
   `/knowledge-base/<path in the repository>`; the default branch takes it as `/knowledge-base/<space name>/<path in
   space>`. Each rewrites the form the other leaves. After the same move, the draft has
   `[abs](/knowledge-base/F3/Sub/your%20target.md)` and leaves `[abs-name](/knowledge-base/Hand%20Book/F3/my%20target.md)`;
   the default branch has `[abs](/knowledge-base/F3/my%20target.md)` and
   `[abs-name](/knowledge-base/Hand%20Book/F3/Sub/your%20target.md)`. Source: `database-space-tools.ts` `planLinksOf`
   passes `src`/`dest` as `pathOf(space, …)` (the tool's address), while a draft's planner works in repository
   paths. Which form is canonical is the lead's call: resolve-id and the app route use the repository path.
2. `A6 a page edited at the same moment as the move …` (both repository spaces). A move answered 200 with
   `{"filesEdited":1,…,"edits":[{"path":"…/A6/in.md","from":"t.md","to":"r1/t.md"}]}`, yet the page then held
   `[t](t.md) stamp0 stamp1 tail`: the rewrite was lost and the page links to where the file was. `edit_file` read
   the page before the move's change and wrote after it. `database-space-tools.ts` `edit` writes with
   `files.write(…)` and no expectation of the text it read, so it overwrites the move's edit. Not fixed: it needs a
   decision on what a stale edit answers (a 409 sentence). The 409 path itself works (the first rounds of every
   run).
3. `B … tool, plain names: …`, space kept by Hexis only. `create_branch` there answers
   a plain draft name (`admin/x`); `compare_file` with `branch: 'admin/x', from: 'main', to: 'admin/x'` answers
   `400 {"error":"unknown branch: main"}` (`git.service.ts` `resolveBranchRef`). The tool maps plain names into
   the repository only when `branch` is a reference (`version-control.tools.ts` compare_file `inRepository`).
   With references, and through the route, it answers. Older than this feature.

Pins in the new suite: 4 tests (A3 kept; A6 in both repository spaces; B "tool, plain names" kept).

## Could not run

- Pushing with plain `git push`: no credential in the container. Pushed with the knowledge-base `git_push` tool,
  which passes `--force-with-lease`; only new commits were ever pushed.
