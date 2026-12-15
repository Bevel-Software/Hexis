# Test report: personal skills in the marketplace

Base: `9cbcacd7b` (feat/spaces-and-nodes; the remote head has since moved to `56e89d2e6`).
Tests: `packages/core-backend/src/modules/plugins/__tests__/personal-skills-in-marketplace.pg.test.ts`. It uses the real `PersonalSkills` and `SpaceFiles` over Postgres 16, the real `MarketplaceCompilerService` over a repository on disk, and the real `MarketplaceRepoService` with `NodeGitRunner`. 7/7 pass with `TEST_DATABASE_URL` set. The existing marketplace and compile suites pass too (56 tests). `tsc --noEmit` is clean.

## Part 1: compiler and repo service (done)
- Own skill ships to its owner in `plugins/skills-and-knowledge/skills/<name>/`. SKILL.md and a bundled non-ASCII script match the stored nodes byte for byte. Bob does not get it, and neither does the everyone audience. The shared tree is intact. PASS
- A personal skill named like a released one is left out; its bundled file and body are absent. PASS
- A skill at the space root (named by its id; path = space name, docs/a.md ships) and a nested `team/eng/review` skill. PASS
- No personal space, an empty one, or one with no SKILL.md: `sourceCommit` is the bare head, and the tree is byte-identical to a compiler without the reader. PASS
- A reader that throws: `sourceCommit` = head, and the shared tree compiles. PASS
- `ensureCompiled`: no recompile when nothing changed. A recompile with a new `sourceCommit` after editing SKILL.md, adding a bundled file, adding a skill, or removing a skill. Bob's namespace never recompiles and stays at the bare head. PASS

## Faults
- FIXED (`fix:` commit after `d5e8ba628`): a bundled file that is not text (a node with `content: null` and a `blobId`, which `SpaceFiles.writeBytes` makes when file storage is set up) was listed by the personal walk. `read` then threw `"<space>/deploy/diagram.png" is not a file of this skill`, so the person's whole compile failed. Now only text files are listed; the binary file is left out of the tree.
- Observation (pre-existing, not this commit): `SpaceFiles.write` gives each Markdown file an `id` that is unique across the whole database, and `PersonalSkills` names the skill by that id. So a second person's `deploy/SKILL.md` ships as `deploy2`: a skill's name depends on other people's files.
- Note: the freshness digest hashes `''` for a non-text file, so changing only a binary file does not trigger a recompile. Since such files no longer ship, this is harmless.

## Part 2: bringing back a removed file (56e89d2e6), on aca6cf32d (merged into this branch)
Tests: `packages/core-backend/src/modules/space-files/__tests__/space-files-bring-back.pg.test.ts`. It mounts `createSpaceFilesRoutes` on Express and uses the real `SpaceFiles` and node stores over Postgres 16. 9/9 pass. With the space-files, marketplace and part-1 suites the total is 122/122. `tsc --noEmit` is clean.
- Delete then restore: same node id and frontmatter id, same text; every earlier version is kept, and the removal adds one `deleted: true` version. The file leaves the list, and a second restore gives 404. PASS
- Restoring a file into a folder that was removed with it: the parent folders get nodes again and show in `GET /files`. The sibling file stays listed and restores next to it. PASS
- A folder removal lists each file, not the folders (an empty subfolder made with `makeFolder` is not listed). PASS
- Two removed files that had one path are listed last removed first. After the older one is back, the newer one is refused 409 `space-path-taken`, and the restored file is untouched. PASS
- A path taken by a new file, or by a new folder: 409 `space-path-taken`, and what is there is left alone. A parent path now held by a file: refused with a 4xx, not a 500. PASS
- Editing a restored file through `PUT /file` works, and no version number is used twice. PASS
- Another person, an admin, and a caller with no user: 404 on list and restore, and nothing is restored. Another space's node id through one's own space: 404 `space-file-not-found`, and the other file stays removed. A removed folder node cannot be brought back (null). PASS
- A space kept in a repository: 400 `space-kept-in-repository`. PASS
- After a retention sweep inside the window the file is still listed. After a sweep 366 days later it is gone from the list, and restore gives 404. PASS
- No production fault found in this part.

## Part 3: through the real server (my_plugin, write_file, fetch the marketplace)
Not done.
