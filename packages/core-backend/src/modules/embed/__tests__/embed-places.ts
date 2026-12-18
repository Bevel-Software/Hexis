import { firstRepositorySpaces, releasedPlacesOf } from '../../../__tests__/released-places.js';
import { PRIMARY_REPOSITORY_KEY } from '../../../shared/workspace-id.js';
import type { ReleasedPlaces, SpaceView } from '../../spaces/index.js';

/**
 * Where the embed's pages are kept, as the composition root tells it: the
 * real `ReleasedPlaces` over the first spaces and the Knowledge space `Data`
 * the embed suites write their pages in, plus any further space a suite names.
 */
export function embedPlaces(
  kb: Parameters<typeof releasedPlacesOf>[0],
  more: readonly SpaceView[] = [],
): ReleasedPlaces {
  const data: SpaceView = {
    id: 'space-Data',
    app: 'knowledge',
    name: 'Data',
    kind: 'space',
    repositoryKey: PRIMARY_REPOSITORY_KEY,
    folder: 'Data',
    formerNames: [],
  };
  return releasedPlacesOf(kb, [...firstRepositorySpaces(kb.layout), data, ...more]);
}
