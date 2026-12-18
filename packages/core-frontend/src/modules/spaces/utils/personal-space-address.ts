import type { SpaceApp } from '../services/spaces.api';

/**
 * "My personal space of this app", for a link that cannot know its name, or
 * whether it is there yet. Opening it makes the space when the person has
 * none and goes to the space's own address, which is like any space's
 * (`space-address.ts`).
 */
export const PERSONAL_SPACE_ROUTE = '/personal/:app';

export function personalSpaceAddress(app: SpaceApp): string {
  return `/personal/${app}`;
}
