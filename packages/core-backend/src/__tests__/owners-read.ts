import type { PersonalSkillsDeps } from '../modules/skills/personal-skills.js';
import type { SpaceView } from '../modules/spaces/index.js';
import { databaseSpaceRef } from '../shared/workspace-id.js';

/** The rules a personal space starts with: its owner reads everything in it, nobody else reads anything. */
export function ownersRead(views: readonly SpaceView[], ids: ReadonlyMap<string, string>): PersonalSkillsDeps['access'] {
  const owns = (email: string, space: SpaceView | undefined): boolean => space !== undefined && space.ownerUserId === ids.get(email);
  return {
    readsWithin: async (email, spaceId) => owns(email, views.find((space) => space.id === spaceId)),
    canReadBatch: async (workspaceId, email, paths) => {
      const allowed = owns(email, views.find((space) => databaseSpaceRef(space.id) === workspaceId));
      return new Map(paths.map((path) => [path, allowed]));
    },
  };
}
