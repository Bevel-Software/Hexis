# Test report: the first spaces are ordinary spaces (`c4fe85ba9`)

Branch `test/first-spaces-ordinary`, from `origin/feat/spaces-and-nodes` at `c4fe85ba9`, with
`feat/spaces-and-nodes` at `8b7d71cc3` merged in (`cf05aeede`, no conflicts). The head is the commit
that adds this report; its parent is `cf05aeede`.

## Suites run (final run, on the merged tree)

| Package | Suites | Passed | Pinned | Failed |
|---|---|---|---|---|
| core-frontend | `tsc --noEmit -p .` (tests included) | clean | - | - |
| core-frontend | `modules/spaces`, `modules/onboarding`, `LibraryRoutes`, `FileExplorer`, `FileExplorer.spaces`, `kb-routes`, `CoreAppShell.root-claims` (26 files) | 832 | 0 | 0 |
| core-backend | `modules/spaces/*` (13 files), `modules/onboarding/*` (3), `workspace/first-run`, `workspace.tools`, `start-session.default-branch`, `core/spaces-whole-server.pg` (20 files) | 557 | 1 | 0 |

Backend: 558 tests in all, and one of them is an `it.fails` pin. Postgres 16 ran in Docker on port 55432 (`TEST_DATABASE_URL`), at most 2 workers. Lint was clean on the changed backend test files.

## What changed in the tests

- Frontend fixtures: `source: 'first'` is now `'hexis'` in seven files. `SpaceSettingsPage` and `LibraryRoutes` now assert that the App select is enabled and Delete is offered for a first space.
- `spaces.service.pg`:
  - Updated tests: first spaces list as `mirror`, with the mirror block, when the repository is on a host, and as `hexis` when Hexis keeps it (new `firstSource` switch in the harness). They can change app and back, and can be removed while the repository row stays. Removal does not bring them back at the next seed. On a host they take `syncDirection: 'both'`; kept by Hexis they are refused with `space-not-a-mirror`.
  - A mirror of the first repository's own address becomes another folder of `primary`.
  - Not part of this feature: "is written from the settings once" asserted the behaviour from before `dbb02f371`, where the row followed the settings at every start. It now asserts the row is read once.
- `space-sync`: `checkAll` exchanges `primary` (external, `both`, shown by a space).
- `space-source-change.pg`:
  - New: a first space's content moves to a repository Hexis keeps, all three of them in turn. The first repository stays, and no error is logged.
  - New: a first space is purged by the bin after 30 days, and `primary` stays. `discardRepository(primary)` is refused with `repository-primary-reserved`.
  - New, pinned: see below.
- Onboarding: `starter-pack.service` tests now say an older deployment is never offered a pack (409 with the new text). It stays offered while the only team spaces have a pack's name. `first-run` and `start_session` tests now use `firstRunNote(starter)`. An older deployment with an empty knowledge folder and no chosen pack gets no note.
- `spaces-whole-server.pg`: `startPlatform` gained `keptByHexis` (bare repo placed at `backups/managed-repository/knowledge-base.git`, no address in the settings) and `newDeployment` (no template folders). New tests:
  - Kept by Hexis: three spaces listed as `hexis` with no mirror block. One changes app and back (200). One is removed (204) and is gone from the list, and the `repositories` row is still there. After `bin.empty()` with the clock 31 days on, the space row is purged, the `primary` row is still there, and its files are intact.
  - On a host (a bare repo in a temp folder): every space carries `mirror` (`url`, `branch: main`, `hasToken: false`). `PATCH { syncDirection: 'both' }` is saved on the row and on every space. A commit pushed to the host appears on the default branch after `spaces.sync.checkAll()`.
  - Starter pack through `/api/onboarding/starter-packs` and `/api/onboarding/starter-pack`: offered with no space, and still offered after a personal space and a pack-named space are created. It is no longer offered once a team space exists (`Handbook`), and choosing then gives 409 with "This deployment already has a space, so starter pages are no longer offered." It is not offered on the seeded older deployment, which also answers 409.

## Pins

1. Fixed by the lead in `8b7d71cc3`, now an ordinary test that passes: `space-source-change.pg.test.ts`, "moves its content to a repository Hexis keeps, like any folder of a mirror; ...". Before the fix, `DbRepositoryWork.of` (`repository-work.ts:35`) threw `"primary" is not the key of a repository beside the first`, called from `refuseOpenWork` (`space-source-change.ts:310`).
2. Still pinned: `space-source-change.pg.test.ts`, "a space the deployment was set up with > does not come back at the next start once every first space was removed and the bin purged them".
   - What happens: `seedFirstSpaces` (`spaces.service.ts`) makes the first spaces whenever `spaces.list({ includeDeleted: true })` is empty. Once every first space has been removed and the bin has purged them (and no other space was ever made), the next start makes all three again: `expected [ Array(3) ] to deep equal []`.
   - Why it is not fixed here: it needs a durable "already seeded" mark, and I am not sure of the right one.

## Production fixes for review

None.

## Question 5: after the `Skills` space of an older deployment is removed

Found, not fixed. This is asserted in `spaces-whole-server.pg`, "after its Skills space is removed: ...":

- Neither `list_skills` nor `GET /api/skills` serves a skill from the first repository's `Skills/` folder any more. Both listed it before the removal and neither lists it right after `DELETE` (204).
- The files stay in the first repository: `Skills/brief-writer/SKILL.md` is still on `main`.
- The name `Skills` stays taken: `POST /spaces { name: 'Skills' }` answers 409 `space-name-taken` (`refuseNameOfFirstRepositoryEntry`).
- So the skills are hidden but kept, and they can only come back through a space under another name. On a host that is a mirror of the first repository's address with `folder: 'Skills'`. When Hexis keeps the first repository it has no address to mirror, so I found no route through the API to show that folder again.

## Not run

- Full package runs, which were out of scope.
- `89a210ce6` (staged files) and `9b0cb4429` (`KbContext` members removed), which came in with the merge and belong to other sessions. The suites above that touch them passed after the merge.
