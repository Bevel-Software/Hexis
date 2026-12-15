# Links by space (plan D31) — test report

Branch `test/links-by-space` from `feat/spaces-and-nodes` @ 32e1287b3. Workers: 2.

## Shared — `md-links.ts` (`packages/core-backend/src/modules/workspace/__tests__/md-links-rooted.test.ts`)
13 tests: 12 pass, 1 pin (`it.fails`).
- `rewriteMdLinks` with `rooted`: space-form root link followed, kept in space form; repository-form root link followed, rewritten to space form; anchor + angle brackets kept; unrelated root links (both forms) untouched; root link into another space untouched; relative links as before (with and without `rooted`); a moving page's relative link re-based while its space-form root link stays; app-address link (`/workspace/<branch>/…`) not passed through `rooted`; image root link in space form followed.
- Without `rooted`: space form not seen; repository form stays repository form (old behaviour).
- `htmlLinksAffectedByMove` with `rooted`: reports space-form, repository-form root and relative links to the moved file; without `rooted` the space form is missed.

### Pins
- **P1 bare `knowledge-base/<Space>/…` link not followed on a draft.** The web app (`resolveKbHref`) marks a link written `<kb folder>/…` without a leading slash as `rooted`, so it opens by its space. The link engine (`resolveMdLink`) gives it form `relative`, and `rooted.read` applies to form `root` only. On a draft of a space with its own repository, `move_file` does not see `[p](knowledge-base/Sales/Old/Plan.md)` as a link to `Old/Plan.md`, and the link goes stale. Fix options: treat a `<kb>/…` relative link as `root` in `resolveMdLink` (the rewrite would then add a leading `/`), or apply `rooted.read` to it too. Not fixed: this is a design choice.
