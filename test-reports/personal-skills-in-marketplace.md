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

## Part 2: through the real server
Not done yet.
