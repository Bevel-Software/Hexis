# CI green 3: feat/spaces-and-nodes

Branch `test/ci-green-3`, cut from 44ee705a9. Current state only; history is in git.

## Done (each suite green locally, 2 workers, postgres 16)
1. save-meets-git-whole-server: green. New case (8e89b48df): a conflicting save whose draft is made inside the drain ends, the two saves queued behind it reach git, queue empty. Fails with becfa1dfb's ChangeRunner hunk reverted.
2. Stale text (98374666b): agent-guide, guide-matches-code (no mcp-description.md, no reserved-folder names since 42093f2e9), workspace.tools 'delete_folder states …' (shared rules: "The root, a space's own top folder, git metadata").
3. workspace.tools grep (98374666b): `truncated` false where nothing was left out (5c0eecd0d).
5. search-every-space, reserved-roots-by-repository: green as they are. md-links-rooted: a move leaves a picture's root path as written (82cddc33d). agent-tool-space-paths: the last pin is an ordinary test, "already exists in knowledge-base." (accepted wording).
6. several-repositories (640f58583): the third ref is `refs/remotes/origin/HEAD`. Git 2.48+ writes it on the first `fetch` into the repository `kb-repository.ts` makes with `init --bare` (remote.<name>.followRemoteHEAD=create). CI's git does; 2.39 does not (checked with git 2.56 in docker). No Hexis commit brought it; the assertion (c616888d0) counted every ref. Not a production fault: a symref to origin/main, and the server's branch listings (git.service, store-branch-sync) already skip origin/HEAD. The test now leaves symbolic refs out.

## In progress
7. personal-folder-move.pg.test.ts.

## Left to their session
app-saves-without-checkout, workspace.routes.read-gate, workspace.routes.delete.
