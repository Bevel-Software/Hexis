# Test report: the interface reads no deployment-wide default branch (58406b1ac)

Branch `test/interface-no-default-branch`, from `origin/feat/spaces-and-nodes` at `58406b1ac`. Package `packages/core-frontend`.

## A. Typecheck
14 errors, all in tests, brought to the new signatures:
- `change-requests/__tests__/knowledge-branch.test.ts`: passes the home branch (`~<key>~main`) instead of configuring the branch model.
- `change-requests/__tests__/propose.test.ts`, `propose.concurrent.test.ts`: pass `homeBranch` (`~primary~main`); the target carries `targetBranch`.
`pnpm exec tsc --noEmit -p .`: no error.

## B. Stale tests brought to the model
- `ChangeRequestDialog.{access-rules,moved,hidden-lines,unreadable}.test.tsx` (11 tests): the before-side was answered on `~primary~target-company-state` (the old deployment default) while the request's `base` was `~primary~main`. The dialog now reads `cr.base`, so the fixture reads on the base.
- `workspace/components/__tests__/FileViewer.test.tsx` (9 tests): the harness defaulted the workspace branch to the bare name `'main'`, which is no reference. It now defaults to the branch git status reports. The starter-pack suite stands on the default branch (`branch` and `workspaceBranch` both `~primary~target-company-state`). "Knowledge with no space" now uses `workspaceBranch=""`, which is what a deployment with no space has. The proposal test also expects `homeBranch`.
- Deleted tests: none. No test used `useDefaultBranchFile` / `useDefaultBranchFileRead`.
- Flaky under load: `ChangeRequestDialog.brings-itself-up-to-date.test.tsx` > "on a deleted file …" failed once on a 1 s `findByText` timeout while the module ran. It passed alone, in its file and in every later run. No change made.
- Stale comments (production, not changed): `change-requests/hooks/useCrFileDiffs.ts:126` and `library/hooks/useToolSource.ts:20` still name the removed `useDefaultBranchFile`.

Full frontend suite after A+B: 301 files, 4628 passed, 0 failed.
