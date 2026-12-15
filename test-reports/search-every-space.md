# search-every-space test report

Base: `feat/spaces-and-nodes` @ 447246c22 (feature commit 69667a9dd). The remote feature branch has since moved to 0ca8a15e4; not merged here.

## 1. Leak (open): a person can learn that files they may not read exist

`findFiles` in `core/create-core-server.ts` takes the first 400 nodes by `(char_length(name), name, id)` and judges read access afterwards. Files the caller may not read still take those 400 places.

Reproduction (pinned in `search-every-space.pg.test.ts`):
- Gus has `Kiwi.md` and `Kiwi of Gus, a longer name.md` in his personal space. `GET /api/spaces/files?q=kiwi&app=knowledge` answers both.
- 400 nodes `Vault/Kiwi0.md` .. `Kiwi399.md` are added in `KnowledgeBase/Vault`, which Gus may not read (`read: deny everyone, Admin`). Gus is answered none of them (`q=kiwi7` answers `[]`).
- The same request now answers only `["Kiwi.md"]`. His long-named file is gone.

What this gives away: with files of his own, a person can tell whether at least 400 unreadable files match a text with a name shorter than (or sorting before) a name he picks. Changing the length or name of his own file and searching again narrows down how many there are and how their names sort. Two-character texts make 400 matches easy to reach in a large deployment.
- The "as it is today" test asserts the current answer. The `it.fails` test asserts the intended one: own files are answered whatever unreadable files match first.
- A fix needs the read check before the limit, either in SQL or by paging until 30 are readable. That is not a small change, so it is left open.

## 2. Fix: ab2102301 `fix: the file search spends its 400 places only in spaces the person may be answered from`

Another person's personal space, and the other app when `app` is given, were dropped only after the 400 were taken. Bob's 400 personal `Kiwi*.md` files hid Gus's own page, which is the same oracle for personal spaces. A Skills space full of `SKILL.md`-like matches could also push Knowledge pages out, though the route's comment says that should not happen.
- The fix: `INodeStore.findFilesByName(text, limit, tx?, spaceIds?)` filters on `space_id IN (...)`. The server passes the spaces of the asked app, keeping only shared spaces and the caller's own personal space.
- The test fails without the fix and passes with it. `src/modules/nodes`, `src/modules/spaces` and `personal-space-routes`: 180/180 pass. tsc is clean.
- Still true after the fix: `access.md` and `.gitkeep` nodes are dropped after the limit, so they also take places. That only crowds results out; it gives nothing away.

## 3. Backend tests: `packages/core-backend/src/core/__tests__/search-every-space.pg.test.ts` (13 pass, Postgres 16)

Everything goes through the whole server (`startPersonalPlatform`), plus `DbNodeStore` directly:
- A page in a folder space (KnowledgeBase, including in subfolders), in a space with its own repository (answered to its maker, not to Gus), in Skills, and in the caller's own personal space.
- Never answered: another person's personal page (not even to Admin), or a file in a read-denied folder.
- Response fields are exactly `{spaceId, space, app, path, name}`.
- Case-insensitive. `%`, `_` and `\` match literally (`k\s` does not match `backslash.md`; a path cannot hold a backslash).
- `app=skills` / `app=knowledge` filter; an unknown `app` gets 400.
- `q` with 1 character, 201 characters, `" q "`, missing, or repeated gets 400. 2 and 200 characters are accepted.
- Deleted files, folders, `access.md` and `.gitkeep` are left out. The store still returns `access.md` and `.gitkeep`; the route drops them.
- A page written only on a draft is not found.
- Store: shortest name first, `limit` honoured, wildcards literal.
- 35 matches give 30 answers, shortest first.
- The leak tests from section 1.

## 4. Frontend tests: `packages/core-frontend/src/modules/toolbar/components/__tests__/SearchPalette.every-space.test.tsx` (8 pass)

Run through the rendered palette with `findFilesInSpaces` mocked:
- No request for 1 character (or `"p "`).
- One request `('pricing','knowledge')` after typing 7 characters.
- Hits are merged and ranked with local pages, and the location reads "Sales Handbook / Deals".
- A hit of the repository on screen is not doubled.
- Another space's hit opens at `addressInSpace`; a personal hit opens at `personalSpaceAddress`.
- A failed request leaves the local rows.
- An answer is kept while the text still starts with it, and dropped for text it does not fit.
- A late answer for an earlier text is never shown.

Mutation check: removing the `startsWith` check, the `stale` guard, or the same-repository drop makes 3 of these tests fail. The whole toolbar suite passes (207).

## Not tested

- Timing as an oracle: no assertion. The judging cost grows with the number of shared matches up to 400, so timing likely tracks the same count as section 1.
