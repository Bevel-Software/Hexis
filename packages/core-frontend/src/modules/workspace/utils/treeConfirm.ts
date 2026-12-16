import {
  currentKbLayout,
  isPlatformFile,
  platformFileRefusal,
  type FileTreeEntry,
} from '@bevel-software/platform-shared';
import {
  parsePluginPrincipalToken,
  pluginPrincipalLabel,
  type AccessPrincipalRef,
  type HolderChangeRef,
  type HolderChanges,
  type ProspectiveAccess,
} from '../../access';
import { currentSpaceAddresses } from '../../spaces/utils/space-address';
import { pathBelowKbDir, spaceHolding, type ReachableSpace } from '../../spaces/utils/space-location';

// What the tree's delete and move confirmations say — see
// `components/TreeActionConfirm.tsx` for the dialog that says it.

/** The repo-relative form of a workspace-relative path, or null outside the KB clone. */
function repoRelative(wsRelativePath: string, kbDirName: string | null): string | null {
  if (!kbDirName) return null;
  const prefix = `${kbDirName}/`;
  return wsRelativePath.startsWith(prefix) ? wsRelativePath.slice(prefix.length) : null;
}

/**
 * Whether `path` names an `access.md`, in any folder. Exact spelling, as
 * Hexis writes it and as the server judges it.
 */
function isAccessFile(path: string): boolean {
  return path.slice(path.lastIndexOf('/') + 1) === 'access.md';
}

/**
 * Why nobody renames, moves or deletes an `access.md`: Hexis writes it from
 * the access settings. The server refuses each of them (kind
 * `access-file-not-edited`); the tree says so on the row, without a round
 * trip.
 */
export const ACCESS_FILE_REFUSAL =
  'access.md is written by Hexis from the access settings and is not edited. Change access with Manage access.';

/**
 * Why this row may not be renamed, moved or dragged, or null when it may.
 *
 * An `access.md` is written by Hexis and stays where it is. A platform file
 * (`.bevelignore`) is refused with the sentence the server refuses with.
 *
 * Judged on the path's REPO-relative form, because that is what the platform
 * reads. (A file under the
 * guide's name — `AGENTS.md`, or the name a deployment saved for the guide —
 * is content wherever it sits: the platform's guide is served from code, not
 * written to the tree.) Outside the KB clone, and before `kbDirName` is
 * known, nothing is refused here — the server is the gate and says its own
 * sentence.
 */
export function platformFileMoveRefusal(
  wsRelativePath: string,
  kbDirName: string | null,
): string | null {
  const rel = repoRelative(wsRelativePath, kbDirName);
  if (rel === null) return null;
  if (isAccessFile(rel)) return ACCESS_FILE_REFUSAL;
  return isPlatformFile(rel, currentKbLayout()) ? platformFileRefusal(rel) : null;
}

/**
 * Why this row may not be DELETED whoever asks, or null when the caller's
 * write access decides. An `access.md` is deleted by nobody, in any folder:
 * it goes only with its whole folder.
 */
export function platformFileDeleteRefusal(wsRelativePath: string, kbDirName: string | null): string | null {
  const rel = repoRelative(wsRelativePath, kbDirName);
  if (rel === null) return null;
  return isAccessFile(rel) ? ACCESS_FILE_REFUSAL : null;
}

/**
 * Every file under a folder, at any depth — what a folder delete takes with it.
 * `isProposed` names the rows that are only proposed (a change request's file
 * this branch does not have): they are not on the branch, so the delete does
 * not take them, and they are not counted.
 */
export function countFiles(entry: FileTreeEntry, isProposed: (path: string) => boolean = () => false): number {
  if (entry.type === 'file') return isProposed(entry.relativePath) ? 0 : 1;
  return (entry.children ?? []).reduce((n, child) => n + countFiles(child, isProposed), 0);
}

/**
 * The space a workspace-relative path on `branch` lies in, or null when no
 * space holds it (outside the KB clone, or no branch to ask). Asked of the
 * spaces, never of a folder's name: in a space of its own repository a top
 * folder called `Skills` or `Data` is a folder like any other.
 */
function spaceOfPath(path: string, kbDirName: string | null, branch: string | null): ReachableSpace | null {
  const repositoryPath = pathBelowKbDir(path, kbDirName);
  if (repositoryPath === null) return null;
  return spaceHolding(currentSpaceAddresses().spaces, branch, repositoryPath);
}

const possessive = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/**
 * The delete question. A folder's count is of the files this listing SHOWS:
 * when the caller's read rules kept entries out of THIS folder (`partial`),
 * the delete still takes every file under it, seen or not, so the sentence
 * says "everything in it" and gives the visible count as what it is.
 */
export function deleteSentence(
  entry: FileTreeEntry,
  isProposed?: (path: string) => boolean,
  partial = false,
): string {
  if (entry.type === 'file') return `Delete ${entry.name}?`;
  const n = countFiles(entry, isProposed);
  const files = `${n} ${n === 1 ? 'file' : 'files'}`;
  // "On this branch": a proposed-only row is shown but not counted, since the
  // delete does not take it.
  if (partial) return `Delete ${entry.name} and everything in it? (${files} on this branch you can see; it holds more you can't.)`;
  return `Delete ${entry.name} and its ${files}?`;
}

/** `#12 "Title" by Ana (2 files)` — one open change request as a folder delete names it. */
export function folderRequestLine(request: {
  number: number;
  title: string;
  authorName: string | null;
  mine: boolean;
  paths: string[];
}): string {
  const by = request.mine ? 'by you' : request.authorName ? `by ${request.authorName}` : null;
  const n = request.paths.length;
  return `#${request.number} “${request.title}”${by ? ` ${by}` : ''} (${n} proposed ${n === 1 ? 'file' : 'files'})`;
}

/**
 * The move question on its own. The dialog follows it with what the access
 * lookup found: the lose and gain blocks, "Nobody's access changes.", or —
 * when the lookup could not answer — {@link moveSentence}'s older sentence
 * and a note saying so.
 */
export function moveQuestion(name: string, destination: string): string {
  return `Move ${name} to ${destination}?`;
}

/**
 * The move question with the one sentence it used to carry alone. Still what
 * the dialog says when the access change is not known: a tester read this as
 * unclear, which is why the blocks exist, but it is honest where a list of
 * names would be a guess.
 */
export function moveSentence(name: string, destination: string): string {
  return `${moveQuestion(name, destination)} Access to it will follow ${possessive(destination)} rules from now on.`;
}

/** What the dialog reads when the lookup answered and found no change. */
export const NO_ACCESS_CHANGE = "Nobody's access changes.";

/** What the dialog reads when the lookup failed or ran out of its two seconds. */
export const ACCESS_CHANGE_UNKNOWN = "Couldn't work out the access change.";

/**
 * The whole budget for the access lookup. Past it the dialog stops claiming to
 * know: a confirmation the user is staring at may not wait on a resolver.
 */
export const ACCESS_LOOKUP_TIMEOUT_MS = 2000;

/** Lines past this many are folded into "and N more". */
const ACCESS_BLOCK_CAP = 6;

/** The two verbs the move compares, in the order their lines are listed. */
const ACCESS_VERBS = ['read', 'write'] as const;

/** How each verb reads to someone who is not thinking about access grammar. */
const VERB_WORD: Record<(typeof ACCESS_VERBS)[number], string> = {
  read: 'open',
  write: 'edit',
};

/**
 * A principal as the Manage access dialog names it — the same spelling in both
 * places, so the confirmation and the sheet never describe one grant two ways.
 * A plugin principal's raw `plugin/<Name>/<verb>` token becomes "GTM ·
 * readers"; the built-in `everyone` role becomes "Everyone".
 */
export function principalLabel(principal: AccessPrincipalRef): string {
  if (principal.kind === 'plugin') {
    const parsed = parsePluginPrincipalToken(principal.name);
    return parsed ? pluginPrincipalLabel(parsed.plugin, parsed.verb) : principal.name;
  }
  if (principal.kind === 'role' && principal.name.trim().toLowerCase() === 'everyone') {
    return 'Everyone';
  }
  // A person granted directly, with no display name on record, is still
  // someone: their email names them better than a blank line does.
  if (principal.kind === 'person') return principal.name || (principal.email ?? '');
  return principal.name;
}

/**
 * One principal's identity across the two sides of the move. People are the
 * same person at the same address whatever name each side carries; a
 * collective is the same principal at the same name and kind — a group and a
 * role sharing a name are two principals, as everywhere else in access.
 */
function principalKey(principal: AccessPrincipalRef): string {
  return principal.kind === 'person'
    ? `person:${(principal.email ?? principal.name).toLowerCase()}`
    : `${principal.kind}:${principal.name.toLowerCase()}`;
}

/** The lose and gain blocks of one move, each already capped. */
export interface AccessChange {
  lose: string[];
  gain: string[];
}

/** Six lines, then "and N more" for the rest. */
function capped(lines: string[]): string[] {
  if (lines.length <= ACCESS_BLOCK_CAP) return lines;
  return [...lines.slice(0, ACCESS_BLOCK_CAP), `and ${lines.length - ACCESS_BLOCK_CAP} more`];
}

/**
 * The lines of who loses and who gains access in one move, from the
 * resolver's own verdicts (`changes`, the server's `prospectiveHolderChanges`
 * — the same answer the agent's `move_file` gives). Nothing is derived here
 * from the holder lists: those name grants, so a diff of them misses a
 * person the destination denies by name and shows a writer leaving a folder
 * everyone reads as losing `read`.
 *
 * Lines are grouped by principal in the order the changes name them — the
 * resolver's order, collectives before people — and within a principal,
 * opening before editing. A principal that loses one verb and gains another
 * appears in both blocks, which is what happened.
 */
export function accessChangeLines(changes: HolderChanges): AccessChange {
  const lose: string[] = [];
  const gain: string[] = [];
  // First-seen order over both lists, so a principal's lines sit together
  // wherever the verb that introduced it came from.
  const order: AccessPrincipalRef[] = [];
  const seen = new Set<string>();
  for (const change of [...changes.lose, ...changes.gain]) {
    const key = principalKey(change);
    if (seen.has(key)) continue;
    seen.add(key);
    order.push(change);
  }
  const has = (list: HolderChangeRef[], key: string, verb: 'read' | 'write') =>
    list.some((c) => c.verb === verb && principalKey(c) === key);
  for (const principal of order) {
    const key = principalKey(principal);
    const label = principalLabel(principal);
    for (const verb of ACCESS_VERBS) {
      if (has(changes.lose, key, verb)) lose.push(`${label}: can no longer ${VERB_WORD[verb]}`);
      if (has(changes.gain, key, verb)) gain.push(`${label}: can ${VERB_WORD[verb]}`);
    }
  }
  return { lose: capped(lose), gain: capped(gain) };
}

/** {@link accessChangeLines} over a whole prospective-access answer. */
export function accessChangeOf(access: ProspectiveAccess): AccessChange {
  return accessChangeLines(access.changes);
}

/**
 * The warnings that apply to one move, in a fixed order.
 *
 * `canWrite` is the caller's write permission on the destination: `false`
 * adds the refusal warning, `null` (not known yet, or the lookup failed) adds
 * nothing — the dialog never blocks on it, and the server stays the gate.
 * A move into a folder the caller may not write is REFUSED today: the move
 * route acquires the write lock on both ends, and the lock gate throws
 * AccessDeniedError on a protected branch (`VersionControlService.acquireLock`).
 * Only uploads are rerouted to a suggestion; a move is not.
 */
export function moveWarnings(opts: {
  sourcePath: string;
  targetDir: string;
  destinationLabel: string;
  kbDirName: string | null;
  /** The branch the tree is on: which space holds each end is asked on it. */
  branch: string | null;
  canWrite: boolean | null;
}): string[] {
  const name = opts.sourcePath.split('/').pop() ?? opts.sourcePath;
  const warnings: string[] = [];
  if (opts.canWrite === false) {
    warnings.push(`You can't write to ${opts.destinationLabel} — the move will be refused.`);
  }
  // No platform-file warning here: moving one out of its folder breaks the
  // workspace, so the tree refuses it outright (`platformFileMoveRefusal`)
  // instead of offering it as something to confirm.
  // Two spaces of one repository (before spaces: `KnowledgeBase/` and
  // `Plugins/`) are handled differently; two folders of one space are not.
  const from = spaceOfPath(opts.sourcePath, opts.kbDirName, opts.branch);
  const to = spaceOfPath(opts.targetDir ? `${opts.targetDir}/${name}` : name, opts.kbDirName, opts.branch);
  if (from && to && from.id !== to.id) {
    warnings.push(`This moves it out of ${from.name} into ${to.name} — the two spaces are handled differently.`);
  }
  return warnings;
}

/**
 * What a withdraw asks before it takes a suggestion back.
 *
 * Withdrawal is per REQUEST, never per file: a multi-file drop became ONE
 * change request, and cancelling it cancels all of it. The user right-clicked
 * a single row, so the count is said out loud — learning afterwards that two
 * other files went with it is the one outcome this sentence exists to prevent.
 */
export function withdrawSentence(files: string[]): string {
  if (files.length > 1) return `This withdraws the whole suggestion: ${files.length} files`;
  const name = files[0]?.split('/').pop();
  return name ? `Withdraw ${name}?` : 'Withdraw this suggestion?';
}
