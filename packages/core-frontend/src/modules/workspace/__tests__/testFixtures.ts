// A re-export of the one copy of the fixture, the composition fixture
// `src/__tests__/workspace-fixture.ts`. The workspace module's own suites
// import it from here, and so do older suites of other modules that predate
// the composition fixture; a suite outside the workspace module imports the
// composition fixture instead.
export { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
