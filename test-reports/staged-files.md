# Test report: staged files (commit 89a210ce6)

Branch `test/staged-files`, from `origin/feat/spaces-and-nodes` at `89a210ce6`.
The head is the commit that adds this report (see `git log`). There are no
production fixes and no pins.

## Suites run (core-backend, vitest, 2 workers)

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| modules/workspace/__tests__/workspace-tmp.tools.test.ts | 68 | 0 | 0 |
| modules/workspace/__tests__/workspace.service.store-reads.test.ts | 30 | 0 | 0 |
| modules/code-mode/__tests__/file-bodies.test.ts, code-mode.tool.test.ts, modules/kb-fs/__tests__/repo-path.test.ts, modules/spaces/__tests__/tool-space-paths.test.ts, modules/agent-instructions/__tests__/shared-file-rules.test.ts, modules/workspace/__tests__/agent-uploads.test.ts | 218 | 0 | 0 |
| modules/mcp/__tests__/mcp.service.test.ts, mcp.e2e.test.ts, version-control.tools.test.ts, embed.tools.test.ts, access-control.preview-relocation.test.ts, modules/agent-guide (all 6 files, including guide-budget and tool-surface) | 275 (+1 skipped, as before) | 0 | 0 |
| modules/mcp/__tests__/mcp.file-bodies.e2e.test.ts, modules/workspace/__tests__/escape-sequences.routes.test.ts | 19 | 0 | 0 |

The agent-guide budget test passes, so the tool list still fits in 19,000 tokens.

## Changes to tests

- `src/__tests__/workspace-service.ts` (test helper): `newWorkspaceService` now passes
  each service its own staged-files folder, `<workspaces root>.staged-files`
  (`testStagedFilesRoot`), and removes it with the suite's repositories. Without
  this, the constructor's default `<root>/../staged-files` is `/tmp/staged-files`
  for every suite whose root is made in the system temp folder. Every suite on the
  machine would share that folder, and nothing would ever remove it.
- workspace-tmp.tools: the helpers stage under the staged-files folder. Removed:
  "reads the named branch, then the default branch's, and no other"; the
  invalid-workspace-id checks; the uncloned-branch staging case; and the "link
  where tmp/ should be, in a workspace" case. That last case was moved to the
  staged-files folder. The sweep now expects one count (`removed: 5` for both
  owners' old entries and the emptied old folders). The rule test checks the new
  wording ("to you and to no branch", no "default branch", no "`tmp/` folder").
- New tests:
  - A file staged for an owner reads through `read_file`, `file_stat`, `grep` and
    `copy_file` when the call names a default branch, a draft, or
    `~second~main` (a branch of a second repository).
  - Another owner gets a 404 that names the ref, through all four tools and on
    all three branches.
  - Parked results read back from three branches.
  - The constructor's default places files at `<root>/../staged-files`, and the
    workspaces root stays empty.
  - `removeFormerTmpFolders`: two workspace directories with `tmp/` both lose it
    whole (a fresh file included). The directory without one, the plain file at
    the root, the checkout and the new staged-files folder are left alone. A
    missing root resolves with nothing done. A folder whose `rm` fails is logged
    (`the former tmp folder of "<id>" could not be removed`) and the other one
    still goes.
  - The sweep removes an 8-day-old entry and keeps a 1-day-old one, in the new
    folder.
- store-reads: a staged file lands in the staged-files folder, nothing appears in
  the workspace directory or listing, and no checkout is made.
- file-bodies: the stub's `readTmpFile` takes `(ownerId, ref)`.
- repo-path: the `tmp-ref-read-only` refusal text is now "a staged file is
  read-only through the ref".

## Work item 3: the staged-files folder as a path

These path forms are refused (status 400 or higher) by `read_file`, `file_stat`,
`grep` and `copy_file`, and none of them returns the staged bytes:
- `../staged-files/...`
- `../../<root>.staged-files/...`
- `knowledge-base/../../../...`
- `KnowledgeBase/../../../../...`
- the absolute path of the folder

A symlink inside the space that points at the folder, or at a staged file, is
also refused by read_file, file_stat and copy_file. grep returns nothing from it,
and a grep over the whole space does not find the staged text. Nothing was
copied. This is consistent with the earlier behaviour.

## For review (not pinned, no test fails)

- Agent-facing refusals in `workspace-tmp.ts` still name a workspace:
  - line 97: `could not be read from the workspace's tmp folder`
  - line 120: `a path inside the workspace's tmp folder`
  - line 130: `inside the workspace's tmp folder`
  - line 145: `its tmp folder is not a folder of this workspace's own`

  `kb-fs/tmp-ref.ts:16` has the same wording in a comment. All of these contradict
  "belongs to you and to no branch". The brief calls the helpers unchanged, so I
  left them as they are.
- No guard checks where the staged-files folder sits. If `BACKUPS_ROOT` is set to
  `WORKSPACES_ROOT` itself, the staged files are kept in
  `<workspaces root>/staged-files/tmp/`. `removeFormerTmpFolders` treats
  `staged-files` as a workspace directory, so it would delete every staged file at
  each start. Uploads have `assertUploadsRootOutsideWorkspaces`, but nothing like
  it exists for the staged-files root. This is an unlikely configuration and has
  no test.

## Not run

Postgres suites (none needed for this feature). The full package was not run, as
instructed.
