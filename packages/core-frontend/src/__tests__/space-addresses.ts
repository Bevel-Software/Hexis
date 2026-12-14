// The spaces an address can name, for a suite that builds or reads one.
//
// In the browser `SpacesProvider` says them once the list has answered.
// Here `test-setup.ts` says the spaces every deployment starts with before
// each test, on the suite's default branch, so a link to a file of
// `KnowledgeBase/`, `Skills/` or `Plugins/` has an address in any suite. A
// suite that needs other spaces, or the first ones on another branch, calls
// `configureSpaces` itself. The pure module is imported, not the spaces barrel:
// this runs before every test file.

import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { configureSpaceAddresses } from '../modules/spaces/utils/space-address';
import type { ReachableSpace } from '../modules/spaces/utils/space-location';

/** The folder of a workspace that holds the repository, as the suites spell it. */
export const TEST_KB_DIR = 'knowledge-base';

/** A space, from the fields a test cares about. */
export function spaceFixture(over: Partial<ReachableSpace> & Pick<ReachableSpace, 'id' | 'name'>): ReachableSpace {
  return {
    app: 'knowledge',
    description: '',
    owned: false,
    kind: 'space',
    source: 'hexis',
    repositoryKey: 'primary',
    defaultBranch: DEFAULT_BRANCH,
    folder: over.name,
    mirror: null,
    ...over,
  };
}

/** The spaces a deployment starts with: one per top folder, named after it, read on `defaultBranch`. */
export function firstSpaces(defaultBranch: string = DEFAULT_BRANCH): ReachableSpace[] {
  return [
    spaceFixture({ id: 'sp-kb', name: 'KnowledgeBase', defaultBranch }),
    spaceFixture({ id: 'sp-skills', app: 'skills', name: 'Skills', defaultBranch }),
    spaceFixture({ id: 'sp-plugins', app: 'skills', name: 'Plugins', defaultBranch }),
  ];
}

/** Say which spaces an address can name from here on. Answers the list, for a test that hands it on. */
export function configureSpaces(spaces: ReachableSpace[], kbDirName: string = TEST_KB_DIR): ReachableSpace[] {
  configureSpaceAddresses({ spaces, kbDirName });
  return spaces;
}
