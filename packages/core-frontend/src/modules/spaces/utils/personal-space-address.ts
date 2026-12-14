import type { SpaceApp } from '../services/spaces.api';

/**
 * Where a person's personal space of an app is shown. It is kept in the
 * database and has no branch, so it has an address of its own, outside the
 * addresses of the spaces that are read on a branch (`space-address.ts`).
 * The rest of the address is the open file or folder.
 */
export const PERSONAL_SPACE_ROUTE = '/personal/:app/*';

const encodePath = (path: string): string => path.split('/').filter(Boolean).map(encodeURIComponent).join('/');

/** The address of a file or folder of the person's personal space of `app`. `''` is its top. */
export function personalSpaceAddress(app: SpaceApp, path = ''): string {
  return `/personal/${app}${path ? `/${encodePath(path)}` : ''}`;
}
