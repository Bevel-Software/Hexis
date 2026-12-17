import path from 'node:path';
import { PERSONAL_DIR } from '@bevel-software/platform-shared';
import { VersionControlValidationError } from '../../shared/domain-errors.js';
import { sanitizedPath } from '../../shared/printable.js';
import { assertTmpRefsTaken, isTmpRef } from './tmp-ref.js';

/**
 * Workspace-relative paths and the repository folder.
 *
 * A workspace directory holds the git clone as `<kbDirName>/` (plus transient
 * scratch such as `tmp/`). The agent filesystem, the lock keys and the human
 * editor all speak WORKSPACE-relative paths, so a path reaches git only when
 * it starts with that folder — and `KnowledgeBase/Foo.md` on its own names a
 * location BESIDE the clone, that nothing commits and nothing pushes.
 *
 * Which is why nothing on this platform resolves a workspace path for itself.
 * Every accepted path goes through {@link normalizeWorkspacePath} first, which
 * places it inside the clone; {@link assertInsideRepo} is then the check that
 * what came out really is in there. A route or a tool that resolved a path of
 * its own would be the drift this file exists to prevent — a `KnowledgeBase/`
 * folder, a `Plugins/` folder and eight uploaded documents sitting beside a
 * staging checkout is what it looked like the last time two spellings of this
 * rule were allowed to exist.
 */

/**
 * NUL, the C0 controls (a line break among them) and DEL — refused in a
 * workspace path wherever one enters.
 *
 * Not merely hygiene about names nobody can type. A `\n` is a SEPARATOR in
 * git's own line-oriented stdin protocols: `cat-file --batch` reads one
 * `<ref>:<path>` object name per LINE, so `Docs/secret.md\nzzz` is TWO specs.
 * Everything upstream — the read gate, the download gate, the not-a-directory
 * check — is then asked about the whole string, which names nothing, while git
 * answers about `Docs/secret.md` and hands over its bytes. A file denied by
 * its own frontmatter inside a folder its reader may list would be readable
 * that way, and in a batch of several specs the extra answer shifts every
 * result after it, so the access resolver reads one directory's `access.md` as
 * another's.
 *
 * Refused HERE, at the normaliser every accepted path goes through, rather
 * than at each route: the fence has to be at the mechanism, because the next
 * caller to assemble a git spec from a path will not remember this. The
 * shared `validateFilename` has always refused the same range per segment, so
 * no name any surface can create is lost — this closes the gap between it and
 * the paths that reach git. U+2028/U+2029 are NOT in it: they are nothing to
 * git's protocols (which read bytes, and a line break there is 0x0A), a name
 * carrying one is creatable today, and refusing it here would make an existing
 * file unreadable. They are escaped for display instead, which is what
 * `sanitizedPath` is for.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\x00-\x1F\x7F]/;

/**
 * Whether `value` carries one of them — THE predicate, so the places that
 * accept a NAME enforce the same rule as the normaliser that joins it into a
 * path. The checkout folder name is the one that matters: it is not a caller's
 * path, it is deployment configuration (`KB_DIR_NAME`, and the `kbDirName`
 * setting), and it is PREFIXED onto every workspace-relative path. A name with
 * a line break in it would therefore make the normaliser emit exactly the path
 * this rule exists to exclude, from inputs that were each clean. Refused where
 * the name is set — at boot in `core-config` and in the settings validator —
 * so the deployment fails loudly instead of serving a path nothing downstream
 * can safely read.
 */
export function hasControlCharacter(value: string): boolean {
  return CONTROL_CHARACTERS.test(value);
}

/**
 * True when `wsPath` is the repository folder or lies under it.
 *
 * Judged segment by segment, not by string prefix: `knowledge-base/../x.md`
 * starts with the folder yet resolves beside it, and the filesystem's own
 * containment is against the WORKSPACE dir, so it would accept that path.
 * `.` and `..` segments (and empty ones from `//`) are therefore refused
 * outright, and so is any backslash: on Windows it separates segments too,
 * so `foo\..\..` would climb the same way. Both match what the commit layer
 * accepts. A single trailing slash on a directory path is tolerated.
 */
export function isInsideRepo(wsPath: string, kbDirName: string): boolean {
  if (typeof wsPath !== 'string' || wsPath.includes('\\')) return false;
  // A control character is not a spelling of any path under the repository —
  // see {@link CONTROL_CHARACTERS}. Refused here too, so the check AFTER the
  // normaliser cannot pass one that somehow skipped it.
  if (CONTROL_CHARACTERS.test(wsPath)) return false;
  const segments = wsPath.replace(/\/$/, '').split('/');
  if (segments[0] !== kbDirName) return false;
  return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * Refuse a workspace-relative path that would land outside the repository.
 * The message carries the corrected path so an agent can retry without
 * guessing; the payload carries a typed discriminator for callers that
 * switch on it, plus the same corrected path on its own, for a consumer
 * that cannot rely on the message surviving intact (the pending-commits
 * worker stores a sanitized, truncated copy).
 *
 * This is the check AFTER {@link normalizeWorkspacePath}, not instead of it:
 * the normaliser has already placed an unprefixed path inside the repository,
 * so what reaches here and still fails is a path no spelling can rescue.
 */
export function assertInsideRepo(wsPath: string, kbDirName: string): void {
  if (isInsideRepo(wsPath, kbDirName)) return;
  // Said as what it is, before the suggestion below: a control character is
  // not a path that landed in the wrong place, and a "use this instead"
  // carrying an invisible character back to the caller would be nonsense.
  if (typeof wsPath === 'string' && CONTROL_CHARACTERS.test(wsPath)) {
    // Through `sanitizedPath`, like every other refusal that names a path: the
    // character that makes this path invalid is also the character that would
    // forge a second line of the answer, in the message and in the `path` a
    // JSON consumer reads.
    const shown = sanitizedPath(wsPath);
    throw new VersionControlValidationError(
      `"${shown}" contains a control character: a line break, a NUL or another invisible byte is not part of any ` +
        'file name, and git reads a line break in a path as the end of one object name and the start of another. ' +
        'Remove it and send the name as it is written.',
      { kind: 'path-control-character', path: shown, kbDirName },
    );
  }
  // The suggestion collapses what made the path wrong: backslashes, leading
  // `./` or `/`, and any `..` climbing back out (a bare `..` included, so the
  // suggestion is never itself a climb). The agent gets a path it can use.
  const normalized = path.posix
    .normalize(String(wsPath).replace(/\\/g, '/').replace(/^(\.\/|\/)+/, ''))
    .replace(/^(\.\.(\/|$))+/, '')
    .replace(/^\.$/, '');
  const corrected = isInsideRepo(normalized, kbDirName) ? normalized : `${kbDirName}/${normalized}`;
  throw new VersionControlValidationError(
    `"${wsPath}" is outside the knowledge base repository: paths are workspace-relative, must start with "${kbDirName}/" and may not contain "." or ".." segments or backslashes. ` +
      `Use "${corrected}" instead. A file written without that prefix lands beside the repository, where it is never committed or pushed.`,
    { kind: 'path-outside-repo', path: wsPath, kbDirName, corrected },
  );
}

/**
 * THE normaliser: any accepted workspace path as a REPOSITORY path.
 *
 * Three cases, and only three:
 *  - Already under `<kbDirName>/` (the root-anchored `/<kbDirName>/…` form the
 *    app's Copy path gives included, because that is the form a Markdown link
 *    resolves from and people paste the same text into an agent): returned as
 *    it is.
 *  - Anything else: placed under `<kbDirName>/`. `KnowledgeBase/Report.md` is
 *    not a location beside the clone any more — it is the page of that name
 *    inside it, which is what every caller that ever sent it meant.
 *  - `.` or `..` segments, a backslash, or an absolute path: refused, with
 *    {@link assertInsideRepo}'s message. Those are not spellings of a
 *    repository path, they are attempts to leave one, and a normaliser that
 *    "fixed" them would launder a traversal into a write.
 *
 * A leading `./` and repeated slashes are stripped rather than refused — they
 * are spellings of one path, which is what `canonicalRelativePath` has always
 * said, and ONE identity per file is what the write turns and the lock rows
 * coordinate on. Every other `.` segment is a refusal.
 */
export function normalizeWorkspacePath(wsPath: string, kbDirName: string): string {
  /** The refusal, with {@link assertInsideRepo}'s message and corrected path. */
  const refuse = (): never => {
    assertInsideRepo(wsPath, kbDirName);
    // Unreachable: everything that gets here fails `isInsideRepo` by
    // construction. Spelled out rather than trusted, so a future edit that
    // breaks the correspondence fails loudly instead of returning a bad path.
    throw new Error(`unreachable: "${wsPath}" was refused but is inside the repository`);
  };
  // A non-string arrives from JSON, not from TypeScript: refuse it as the path
  // it is not, rather than crash on `.startsWith`.
  if (typeof wsPath !== 'string') refuse();
  // `\` separates segments on Windows, so `foo\..\..` is a climb this cannot
  // read. Refused before anything is collapsed, never rewritten to `/`.
  if (wsPath.includes('\\')) refuse();
  // A line break (or any other control character) is a SEPARATOR to git, not
  // part of a name — see {@link CONTROL_CHARACTERS}. Refused before the path
  // is normalised, so no gate downstream is ever asked about a string that
  // means one thing to it and two things to git.
  if (CONTROL_CHARACTERS.test(wsPath)) refuse();
  // …and the FOLDER NAME, which is prefixed onto the result rather than read
  // from it: a clean path joined to `kb\nname` comes out carrying the line
  // break, so the normaliser would itself emit what the check above refuses.
  // Said as the configuration error it is — the caller's path is fine, and an
  // operator reading a refusal about their own path would have nothing to fix.
  // `core-config` and the `kbDirName` setting validator both refuse this at
  // the point it is SET, so reaching here means the two drifted.
  if (CONTROL_CHARACTERS.test(kbDirName)) {
    throw new VersionControlValidationError(
      `the configured checkout folder name (kbDirName / KB_DIR_NAME) contains a control character: "${sanitizedPath(kbDirName)}". ` +
        'Every workspace path is prefixed with it, so no path can be resolved until the setting is corrected.',
      { kind: 'kb-dir-name-control-character', kbDirName: sanitizedPath(kbDirName) },
    );
  }
  // The root-anchored form, and ONLY for the repository folder: `/<kbDirName>/…`
  // is what the app's Copy path gives (it is the form a Markdown link resolves
  // from) and names the same workspace path. `/tmp/x` and `//x` are not that
  // form; they stay absolute, which is a refusal — `path.resolve` lets an
  // absolute path win over the workspace dir, so laundering one would be the
  // whole bug.
  const rooted =
    wsPath === `/${kbDirName}` || wsPath.startsWith(`/${kbDirName}/`) ? wsPath.slice(1) : wsPath;
  // `C:/Windows/System32` and the drive-relative `C:x` are absolute too, and
  // carry neither a leading slash nor a backslash — so they are named here
  // rather than left to the two checks above. On Windows `path.resolve` reads
  // the drive and the workspace dir loses; refused, like every other absolute.
  if (rooted.startsWith('/') || /^[A-Za-z]:/.test(rooted)) refuse();
  // A leading `./` and repeated slashes are SPELLINGS, not paths: `x/a.md`,
  // `./x/a.md` and `x//a.md` are one file, which is what `canonicalRelativePath`
  // has always said and what the write turns and the lock rows coordinate on.
  // Collapsed here so one identity comes out whichever way it went in.
  const segments = rooted.replace(/^\.\//, '').split('/').filter((segment) => segment !== '');
  // `.` deeper in, and `..` anywhere, are not spellings of the same path —
  // `knowledge-base/Public/../Locked/x.md` is judged under one folder and
  // written in another — so they are refused rather than resolved.
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) refuse();
  // A directory path may carry a single trailing slash; keep the caller's.
  const canonical = segments.join('/') + (rooted.endsWith('/') ? '/' : '');
  return segments[0] === kbDirName ? canonical : `${kbDirName}/${canonical}`;
}

/**
 * Refuse a repository-root folder named exactly `<kbDirName>`.
 *
 * Consequence of normalising rather than refusing: `knowledge-base/x` has to
 * mean ONE thing, and it means the repository's own `x`. A repository folder
 * called `knowledge-base` would therefore be ambiguous — `knowledge-base/x`
 * is read as the checkout's `x`, and the folder is reachable only by spelling
 * the prefix twice — so the name is reserved at the root rather than left
 * ambiguous. An existing one is left alone: nothing here deletes it, and a
 * delete or a move OUT of it stays possible so an operator can clean it up.
 *
 * Case-INSENSITIVELY, whatever this host's filesystem does. On macOS or
 * Windows `Knowledge-Base/` and `knowledge-base/` are one folder, so a
 * case variant would create exactly the unreachable folder this refuses; on
 * Linux they are two, and refusing the variant costs a name nobody should
 * want at the root of a repository that is cloned onto all three.
 */
export function assertRepoRootNameFree(wsPath: string, kbDirName: string, pluginsDir: string): void {
  const segments = String(wsPath).replace(/\/+$/, '').split('/');
  assertPersonalPluginsNameFree(segments, kbDirName, pluginsDir);
  const reserved = kbDirName.toLowerCase();
  if (segments[0] !== kbDirName || segments[1]?.toLowerCase() !== reserved) return;
  throw new VersionControlValidationError(
    `"${segments[1]}" is reserved: it is the checkout folder's name. A folder of that name at the repository root ` +
      `could never be reached — every workspace path starting with "${kbDirName}/" names the checkout itself — so it cannot be created, moved to or renamed to.` +
      // Said only when the caller spelled it differently, so the ordinary
      // refusal stays one sentence about one name.
      (segments[1] === kbDirName ? '' : ` A different case is the same folder wherever the repository is cloned onto a case-insensitive filesystem, so "${kbDirName}" is refused in every spelling.`),
    { kind: 'reserved-root-name', path: wsPath, kbDirName },
  );
}

/**
 * Refuse `<plugins root>/personal` as something to CREATE, move or rename
 * to, in every case. It is the folder that holds everyone's personal plugin
 * (`personal/<email part>-<id>/`), made by the platform; a plugin or a
 * folder put there by hand would claim every one of them as its own. The
 * same destinations as the checkout's name, so both surfaces meet it here.
 * Anything DIRECTLY in it is refused too: a file there is what makes the
 * folder read as a plugin claiming the name (`claimedBy`). A deeper path is
 * not refused: it is a personal plugin's own file, or it makes a
 * `personal/<leaf>/` folder by the way, which discovery and the start-up
 * steps read as a personal folder, never as a plugin named `personal`.
 * Whether someone may write there is the access rules' answer; a leaf made
 * before its owner's first use is not refused here (that is
 * hx-personal-plugin-folder-never-pre-seeded). A move out of it is not
 * refused either. Case-insensitively, for the reason
 * {@link assertRepoRootNameFree} gives.
 */
function assertPersonalPluginsNameFree(segments: string[], kbDirName: string, pluginsDir: string): void {
  if (segments.length < 3 || segments.length > 4 || segments[0] !== kbDirName) return;
  if (segments[1]!.toLowerCase() !== pluginsDir.toLowerCase() || segments[2]!.toLowerCase() !== PERSONAL_DIR) return;
  throw new VersionControlValidationError(
    `"${pluginsDir}/${segments[2]}" is reserved: the folder "${PERSONAL_DIR}" directly under ${pluginsDir}/ holds everyone's personal plugin, ` +
      'so nothing can be created, moved to or renamed to that name, nor put directly in it. Pick another name.',
    { kind: 'reserved-root-name', path: segments.join('/'), kbDirName },
  );
}

/**
 * {@link assertRepoRootNameFree} over the arguments of a tool call that CREATES
 * something — `keys` names the inputs that are destinations (`path` of a
 * write or a mkdir, `dest` of a copy or a move, `destination` of an unzip, and
 * `files` for each `files[].path` of a batch write). Never a source: a move or
 * a delete OUT of an existing reserved folder is how it gets cleaned up.
 *
 * The routes enforce the reservation inside `WorkspaceService`; the MCP tools
 * write through the locking filesystem, which never enters that service, so
 * this is where the same rule meets them — after {@link normalizePathArgs},
 * on the normalised path.
 */
export function assertRepoRootNameFreeArgs(
  args: Record<string, unknown>,
  kbDirName: string,
  keys: readonly string[],
  /** The deployment's plugins root, whose `personal` folder is reserved too. */
  pluginsDir: string,
): void {
  for (const key of keys) {
    if (key === 'files') {
      if (!Array.isArray(args.files)) continue;
      for (const f of args.files) {
        const p = f && typeof f === 'object' ? (f as Record<string, unknown>).path : undefined;
        if (typeof p === 'string') assertRepoRootNameFree(p, kbDirName, pluginsDir);
      }
      continue;
    }
    const value = args[key];
    if (typeof value === 'string' && value.length > 0) assertRepoRootNameFree(value, kbDirName, pluginsDir);
  }
}

/**
 * Refuse a checkout folder name that is also one of the repository's own root
 * names (the knowledge, skills or plugins root, or the agent guide's file).
 *
 * The normaliser reads a path whose first segment is `<kbDirName>` as already
 * inside the checkout. Were the checkout folder called `KnowledgeBase` — the
 * default name of the knowledge root — `KnowledgeBase/Report.md` would mean
 * the checkout's OWN `Report.md`, never the page under the knowledge root, and
 * {@link assertRepoRootNameFree} would refuse the knowledge root itself as a
 * reserved name. Both settings are the operator's to choose, so the collision
 * is refused at boot, by name, rather than discovered one misplaced write at a
 * time. Case-insensitive, for the same reason the reservation is.
 */
export function assertKbDirNameFree(
  kbDirName: string,
  layout: { knowledgeBaseDir: string; skillsDir: string; pluginsDir: string; agentsFile: string },
): void {
  const taken = kbDirName.toLowerCase();
  const collision = (
    [
      ['knowledgeBaseDir', layout.knowledgeBaseDir],
      ['skillsDir', layout.skillsDir],
      ['pluginsDir', layout.pluginsDir],
      ['agentsFile', layout.agentsFile],
    ] as const
  ).find(([, name]) => name.toLowerCase() === taken);
  if (!collision) return;
  throw new Error(
    `The checkout folder name (kbDirName / KB_DIR_NAME) is "${kbDirName}", which is also the repository's ` +
      `${collision[0]} ("${collision[1]}"). Every workspace path starting with that name is read as the checkout itself, ` +
      `so the repository's own "${collision[1]}" could never be named. Give the checkout folder a name none of the ` +
      `repository's root folders or files use.`,
  );
}

/** How {@link normalizePathArgs} treats one tool's call. */
export interface NormalizePathArgsOptions {
  /** The tool the call is to, named in a tmp-ref refusal. */
  tool: string;
  /** The inputs of `tool` that take a tmp ref (`__tmp__/…`); every other refuses one. */
  tmpRefInputs?: readonly string[];
  /** A value that is no workspace path at all, passed to the handler as written. */
  skip?: (value: string) => boolean;
}

/** The tool inputs that carry a workspace path. */
const PATH_ARG_KEYS = ['path', 'src', 'dest', 'destination'] as const;

/**
 * {@link normalizeWorkspacePath} over a tool call's arguments: every
 * path-shaped input, including each `files[].path` of a batch write and each
 * `paths[]` entry of a batch delete. Returns a
 * copy. This is where the MCP surface meets the normaliser — one call, before
 * any handler runs, so no tool keeps a resolver of its own.
 *
 * It is also where a tmp ref (`__tmp__/…`) is admitted or refused, first:
 * {@link assertTmpRefsTaken} refuses one in every input of `tool` that
 * `tmpRefInputs` does not name, and a ref in an input that does name it
 * reaches the handler as written — so no tool whose paths pass through here
 * can read the ref as the repository path `<kbDirName>/__tmp__/…`.
 *
 * `skip` is for an input that is not a workspace path at all and must reach
 * the handler as written. An absent or non-string value is left alone too —
 * the handler's own required-argument message is better than a path refusal
 * about `undefined`.
 *
 * The earlier call form — a `skip` predicate (or nothing) as the third
 * argument — is still taken, for a distribution's own tool written against
 * it: such a call names no tool and takes a tmp ref in no input, so the ref is
 * refused there as read-only, under the name "this tool".
 */
export function normalizePathArgs(
  args: Record<string, unknown>,
  kbDirName: string,
  options?: NormalizePathArgsOptions | ((value: string) => boolean),
): Record<string, unknown> {
  const { tool, tmpRefInputs, skip } =
    typeof options === 'object' ? options : { tool: 'this tool', tmpRefInputs: undefined, skip: options };
  assertTmpRefsTaken(tool, args, tmpRefInputs);
  // Every tmp ref still here is in an input that takes one.
  const one = (value: unknown): unknown =>
    typeof value !== 'string' || value.length === 0 || isTmpRef(value) || skip?.(value)
      ? value
      : normalizeWorkspacePath(value, kbDirName);
  const out: Record<string, unknown> = { ...args };
  for (const key of PATH_ARG_KEYS) {
    if (key in out) out[key] = one(out[key]);
  }
  if (Array.isArray(out.files)) {
    out.files = out.files.map((f: unknown) =>
      f && typeof f === 'object' && 'path' in f
        ? { ...(f as Record<string, unknown>), path: one((f as Record<string, unknown>).path) }
        : f,
    );
  }
  if (Array.isArray(out.paths)) out.paths = out.paths.map(one);
  return out;
}
