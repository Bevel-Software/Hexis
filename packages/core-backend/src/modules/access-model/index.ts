/**
 * The access model's public entry: what another module imports of it.
 *
 * The module is the grammar of `access.md` (how principals, roles, groups
 * and verbs are spelled), the errors a refused access is reported with, the
 * gate a change is read through, and the single-path read verdict every
 * surface shares, so a module that must hide what a person may not read asks
 * the same question the file routes ask. A consumer outside the module
 * imports from here, not from the files; the files are the module's own
 * layout and free to move. The `access` module's own files predate this
 * entry and still import the files directly — they move here as they are
 * touched.
 */
export * from './access-grammar.js';
export * from './access-errors.js';
export type { ChangeReadVerdict, ChangeTargetKind, IChangeReadGate } from './change-gate.js';
// The refusal of a write the write rule refused, read gate first: the lock's and the write tools' one answer.
export { unwritableRefusal } from './write-refusal.js';
export { canReadWorkspacePath } from './kb-read-filter.js';
// Reached by other modules; exported here so they stop importing the files.
export { AccessSpliceError, spliceGrant, spliceRevoke, validatePrincipal } from './access-splice.js';
export type { Principal, TokenMatch } from './access-splice.js';
export { freshAccessMd } from './access-template.js';
export { creatorPrincipal } from './creator.js';
export type { CreationGrantPlan, Creator, ICreatorAccess } from './creator.js';
export { scanFrontmatter } from './frontmatter-lines.js';
export { GROUPS_YAML, SYNCED_GROUPS_YAML, parseGroupsFile, unsafeNameReason, validateGroupsFile } from './group-files.js';
export type { GroupsIndex } from './group-files.js';
export { resolveReadableMap, toKbRelative } from './kb-read-filter.js';
export { accessSourceOf, decidesListing, FIXED_NAME_SOURCES, fencedHead, listingUnchangedBy } from './listing-deciders.js';
export { synthesizePluginPrincipals } from './plugin-principals.js';
export { renderRolesYaml } from './render-roles-yaml.js';
export { ROLES_YAML_BASENAME, assertRolesYamlParsable, isRolesYamlPath, makeAgentRolesYamlWriteValidator, makeRolesYamlWriteValidator } from './roles-yaml-guard.js';
