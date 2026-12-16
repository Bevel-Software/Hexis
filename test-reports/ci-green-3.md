# CI green 3: feat/spaces-and-nodes

Branch `test/ci-green-3`, merged with e73f20401. Current state only; history is in git.
All local runs: 2 workers, postgres 16.

## Round 2 (lead's list after e73f20401)
1. AppChrome 'closes a manually opened sidebar…' (a6e28646c, pushed alone): the test now flushes pending renders and effects (`await act(async () => {})`) and confirms 'collapsed' before the Toggle click. The harness appears in the render of the first spaces answer, which lands outside act while findByRole waits. NOT reproduced locally: 12 runs of the file under CPU load and 3 full core-frontend passes (4738/4738) were all green. With logging, the narrow-screen effect ran exactly twice (mount, navigation) every time. I found no path where the component undoes a click, so nothing is pinned.
2. spaces-whole-server 'ignore rules…' (74fa90070): a TEST race. `Skills/Team/access.md` was seeded as `---\n---\n` (grants nothing). The server writes access files from the rules in its own commit ('Update access.md from the access settings') and removes one that grants nothing. Reproduced every time by settling before the draft: host commit 5431008 deletes `Skills/Team/access.md`, and main's tree then lacks it too (`['Skills/.bevelignore','Skills/Team/Guide.md','Skills/access.md']`), so both views agree. The file now holds a rule, and the case waits for the server's access files on the host first. 3/3, plus 1/1 with the extra delay that failed before.
3. save-meets-git 'conflicts' (30995d151): the runner pushes, then marks the entry applied (`drainNow`); the test now waits for that. The same wait is added in 'merges'. 18/18.
4. change-runner.pg: 19/19 on e73f20401. Confirmed.

## Round 1 (merged)
1. save-meets-git: green. New case 8e89b48df (fails with becfa1dfb's ChangeRunner hunk reverted).
2–3, 5. Stale text, grep truncation, md-links-rooted, agent-tool-space-paths: 98374666b.
6. several-repositories (640f58583): the extra ref is `refs/remotes/origin/HEAD`, which git ≥2.48 writes on the first fetch into the repository made with `init --bare` (CI has a newer git; checked with 2.56). No Hexis commit brought it; the assertion came in with c616888d0. Not a production fault (the server's branch listings skip origin/HEAD).
7. personal-folder-move (a8d107d2e): old folders are seeded as fixture set-up (committed on the git host, plus their private rules written with `seedFolderRules`, the writer the removed routes used); everything after uses public routes and tools. 12/12, three runs.
   - **PIN, production, cause not found**: call `get_access({ path: "knowledge-base/Plugins/personal/lu-<id>" })` as Lu, whose account and rules name her "Lu Named". Answer: `"read":[{"principal":"lu <lu@example.com>",…}]`, while the folder's access.md says `Lu Named <lu@example.com>`. Later the access.md is rewritten with "lu", at a moment of its own.
   - Lead to check: `create-core-services.ts` `grantOwner` names a space's maker `displayName: creator.email.split('@')[0]`, and a person's display name is one value shared by all their rules (the latest named write wins). The not-text case now allows that one access.md commit and checks every other file.

## Left to their session
app-saves-without-checkout, workspace.routes.read-gate, workspace.routes.delete.

## Full core-backend pass (a45d363bb, 2 workers)
608 files, 10117 tests: 6 failed, then 3 of them fixed:
- Three it.fails pins that becfa1dfb fixed now pass, and are ordinary tests (see the commit after a45d363bb): links-by-space-move B1 (own repository), move-links-on-nodes A3 (own repository), no-deployment-default-branch open_page of a path in no space. The pin expecting open_page to read a personal page is now a test of the decided refusal. B1 for a folder space is still a pin. 60/60 in those three files.
- Left, another session's: workspace.routes.read-gate (2), workspace.routes.delete (1).

## CI: run 49759195765 on b1719fe88 (has none of round 2)
mcp-core 502, hexis-mcp 348, core-frontend 4746/4746: green (AppChrome passed there too). core-backend: 9 failed of 10116, in 8 files:
- Fixed on this branch, not yet merged: personal-folder-move (a8d107d2e), spaces-whole-server ignore rules (74fa90070), and the three pins becfa1dfb fixed: links-by-space-move B1, move-links-on-nodes A3, no-deployment-default-branch open_page (c808bcfe3).
- New, fixed (see the commit after 8796b6d0e): move-links-on-nodes A1, own repository. main's tip was an 'Update access.md from the access settings' commit that landed after the move. The test now shows the last commit that is not the mirror's.
- Another session's, left: app-saves-without-checkout (401 "Invalid or expired token"; a change of kind other than 'modified'), workspace.routes.delete (1), workspace.routes.read-gate (2). app-saves-without-checkout still fails after test/removal-on-a-draft was merged.
- So once this branch is merged, CI's core-backend should fail only on those three files.
