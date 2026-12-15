# Listing, embedded-page links, dialog focus — test report

Branch `test/listing-and-embed-links`, cut from `feat/spaces-and-nodes` at `b34846519`.
Postgres 16 in docker, vitest at most 2 workers. No `fix:` commit.

## Counts

| Suite | Passed | Failed |
|---|---|---|
| `core-backend` `tools-over-nodes.pg.test.ts` (whole file) | 221 | 2 (an older pin, see below) |
| `core-frontend` whole suite | 4721 | 1 (an older pin, see below) |

My new and changed cases all pass. Each `it.fails` pin passes because the fault is still there.

## 1. Listing on a default branch (0ca8a15e4, 8e7dc4f5d)

`tools-over-nodes.pg.test.ts`, under `access > a folder closed to the caller in a listing`. It runs in both repository spaces (kept by Hexis, and a folder of the first repository). Setup: the admin writes `Lst/Closed/x.txt`, `Lst/Path/top.txt`, `Lst/Path/Other/y.txt`, `Lst/Path/Inner/{mine,other}.txt`. Rita gets read and write on `Lst/Path/Inner/mine.txt` only.

- `list_files Lst` (Rita) → `[{Path, directory, canWrite:false}]`. `Closed` is not named, and `access.md` is not listed either.
- `list_files Lst/Closed` (Rita) → 403 `You don't have permission to read ".../Lst/Closed".` `list_files Lst` (Nora, no rules) → 403.
- `list_files Lst/Path` (Rita) → `[{Inner, directory, canWrite:false}]`. `list_files Lst/Path/Inner` → `[{mine.txt, file, canWrite:true}]`. `list_files Lst/Path/Other` → 403.
- `read_file` of `Inner/other.txt`, `Path/top.txt`, `Other/y.txt`, `Closed/x.txt` (Rita) → 403 each. `read_file` of `mine.txt` → 200, `canWrite:true`. Probe: `read_file` of `access.md` at each level → 403.
- Admin: `Lst` → `Closed`, `Path`. `Lst/Path` → `Inner`, `Other`, `top.txt`. `Inner` → `mine.txt`, `other.txt`. Every entry has `canWrite:true`.
- Personal space (`in a personal space > a listing is unchanged`): the owner lists `Deep` → `Inner`, `Other`, and `Deep/Inner` → `one.txt`, `two.txt`. Another person listing the space, `Deep` or `Deep/Inner` → 404 `Nothing to list…`, with no entries and no file names. That code path is untouched by the diff.
- Updated test: `list_files of a folder the caller may not read, above one they may`. It used to accept "every folder is named" (or a 403). It now expects exactly `Folder`, `Solo.txt`; the `Mixed` folder, which holds nothing of Rita's, is no longer named.

## 2. Embedded-page links (b34846519)

`space-address.test.ts` (`a link from an embedded page (b34846519)`) and `ShellRoutes.test.tsx` (`ShellRoutes: a link from an embedded page`).

- A space named first, in any case, still wins: `main/knowledge-base/KNOWLEDGEBASE/Team/Plan.md ?a=1 #b` → `/knowledge/KnowledgeBase/Team/Plan.md?a=1#b`.
- Default branch, with the query and fragment kept:
  - `~team-handbook~main/knowledge-base/access.md` → `/knowledge/Team%20Handbook/access.md` (the space is its whole repository).
  - Encoded names: `My%20Notes/a%20b.md` → `/knowledge/Team%20Handbook/My%20Notes/a%20b.md`.
  - `~guides~main/knowledge-base/docs/field/a/b.md` → `/knowledge/Field%20Guide/a/b.md` (a folder space of another repository).
  - `main/knowledge-base/Teams/Sales/Q1.md` → `/knowledge/Sales%20Team/Q1.md` (a nested folder space).
  - Through the shell route (REPLACE): `/workspace/~team-handbook~main/knowledge-base/Guides/a.md?fullscreen=1#goals` → `/knowledge/Team%20Handbook/Guides/a.md?fullscreen=1#goals`.
- These give `null` from the helper, and the shell sends them home (`/knowledge`):
  - `~nowhere~main/…` (a branch of no repository)
  - `~guides~main/knowledge-base/docs/other.md` and `main/knowledge-base/Teams/Ops/x.md` (a path in no space)
  - `~team-handbook~main/elsewhere/access.md`
- The id form is unchanged: `idOfOldLink('~team-handbook~main/service-terms')` → `service-terms`. The existing id-route shell tests pass.
- Updated test: `reads no other old form` listed `~team-handbook~main/knowledge-base/access.md` as expecting `null`. That test **failed at head**, and the case is now covered by the positive test above.

**PIN** (`it.fails 'on a draft, the query is kept as a query of its own'`):
`addressOfOldLink('~team-handbook~ali%2Ffix/knowledge-base/Guides/a.md', '?x=1', '#y')` → `/knowledge/Team%20Handbook/Guides/a.md?draft=ali%2Ffix?x=1#y`. The address has two `?`, so `x=1` ends up inside the draft's name. This only happens on a draft branch (not the default branch) with a query. I made no fix: it needs a decision on whether to keep the draft (merge with `&`) or leave the branch behind, as the space-named reading does.

**Observation, not pinned** (the spec's precedence rule): an embedded page in another repository whose folder name matches a first-repository space opens the wrong space. `~community~release/knowledge-base/skills/pdf/SKILL.md` → `/skills-and-tools/Skills/pdf/SKILL.md`: the first repository's `Skills` space, not the mirror space `Community` (folder `skills`) that holds the path on that branch. Also, `~team-handbook~main/knowledge-base` alone (the root of a whole-repository space) → `null` (home).

## 3. Dialog focus (05f06b287)

New `shared/components/__tests__/Dialog.focus.test.tsx`:
- With an `autoFocus` field, the field has the focus after opening, typing `Sales` lands in it, and Enter does not close the dialog.
- With no `autoFocus` field, the first control has the focus.
- Tab past the last control goes to the first, and Shift+Tab goes back to the last.
- Escape from the `autoFocus` field closes the dialog. With no `autoFocus` field, the opener gets the focus back on close.

**PIN** (`it.fails 'with an autoFocus field, gives the focus back to the opener on close'`): open from a button, the dialog has an `autoFocus` field, press Escape → the opener does **not** have the focus. React focuses the `autoFocus` field while committing, before the dialog's `useEffect` runs, so `previouslyFocused` records the field, not the opener. Without `autoFocus` the same check passes. This probably predates 05f06b287 and affects every `autoFocus` dialog. No fix: the opener has to be captured before the children commit, which is more than a sure few-line change.

Sweep: `autoFocus` is used in NewSpaceDialog, PersonalSpacePage, OpenChangeRequestDialog, FileExplorer (2), the Markdown, CSV and HTML renderers, DirectoryGroupsPage, NewPluginDialog, AgentInstructionsCard and BranchSwitcher. Checked through rendered dialogs:
- `NewPluginDialog`: focus is in `Plugin name` on open, and typing `Design` lands there.
- `NewSpaceDialog`, step 2: focus is in `Name`, and typing `Sales` lands there.
- `PersonalSpacePage`: its updated tests pass.

## Older pins that now pass (not mine, left untouched)

- `tools-over-nodes.pg.test.ts` › `the catalogues over nodes, in a skills space …` › `it.fails('a .tool file written with write_file is listed at once by the tool catalogue')` (34839dbe6), in both space kinds. The fault seems fixed, so the pin should be flipped to `it`.
- `links-by-space-readers.test.tsx` › `PIN R1: a space-form root image src loads the file of that space` (1c98c5476). It also passes at head without my changes, so the same applies.
