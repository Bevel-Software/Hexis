// The workspace module's own suites keep importing the fixture from here; its
// one copy is the composition fixture `src/__tests__/workspace-fixture.ts`,
// which suites of other modules use.
export { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
