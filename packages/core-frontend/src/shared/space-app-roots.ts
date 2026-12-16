/**
 * Where each app that holds spaces is mounted. A space's address starts with
 * its app's root.
 *
 * Its own small module, with no imports, so that code which must load
 * without React or the app (the HTML page's frame builder) can know the
 * roots. The spaces module re-exports it as `SPACE_APP_ROOT`.
 */
export const SPACE_APP_ROOT = { knowledge: '/knowledge', skills: '/skills-and-tools' } as const;
