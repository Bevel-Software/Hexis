/**
 * The access rules as files: one generated `access.md` per folder of a
 * space's repository that has rules, written from the rows. The rows are the
 * truth; nothing reads a rule back from these files.
 */
export { ACCESS_MIRROR_EVERY_MS, AccessMirror, type AccessMirrorDeps, type MirrorOutcome, type MirroredSpace } from './access-mirror.js';