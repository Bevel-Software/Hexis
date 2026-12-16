import path from 'node:path';
import { satisfies, validRange } from 'semver';
import type { FileContent } from '@mastra/core/workspace';
import { VersionControlDomainError } from '../../shared/domain-errors.js';

/**
 * A write-time content transform: given the whole-file writes of one
 * operation (one entry for a single write, every entry for a batch), it
 * answers the writes to land in their place. An entry it does not change
 * comes back as the same object. Throw to refuse the operation: nothing
 * lands. `readCurrent` answers the bytes a workspace-relative path holds
 * now, or null, for a file the transform needs beside the ones it was given.
 * The writes come back in the content shapes they came in, so a caller that
 * declared bytes keeps bytes.
 */
export type WriteTransform = <C extends FileContent>(
  writes: readonly { path: string; content: C }[],
  readCurrent: (wsPath: string) => Promise<Buffer | null>,
) => Promise<{ path: string; content: C }[]>;

/** The fields whose versions get installed. `peerDependencies` state compatibility, so a range there stays. */
const PINNED_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

/**
 * Trees that hold generated or installed manifests, not hand-written ones.
 * A `package.json` below one of them is never pinned or refused.
 */
const UNGOVERNED_SEGMENTS = new Set(['node_modules', 'dist']);

/**
 * An exact SemVer version: `x.y.z` with an optional prerelease and build
 * suffix, no leading zeroes in numeric identifiers. Anything else (`^`, `~`,
 * comparators, wildcards, tags, `file:`/`git+`/`npm:` specifiers) is a range.
 */
const EXACT_SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export type UnpinnedDependency = { field: string; dep: string; specifier: string };
export type PinnedDependency = UnpinnedDependency & { version: string };

/**
 * A `package.json` write that declares a version range the server cannot
 * replace with an exact version. 422 with `kind: "package-json-unpinned"`.
 */
export class PackageJsonUnpinnedError extends VersionControlDomainError {
  readonly kind = 'package-json-unpinned' as const;
  constructor(readonly manifestPath: string, readonly unpinned: UnpinnedDependency[]) {
    const list = unpinned.map((u) => `${u.field}.${u.dep} = "${u.specifier}"`).join(', ');
    super(
      `"${manifestPath}" declares dependencies without an exact version: ${list}. ` +
        'Set each one to an exact version (for example 4.4.0), or write the package-lock.json ' +
        'that resolves them before this file or in the same upload. The server then sets the exact versions for you.',
      422,
      { kind: 'package-json-unpinned', path: manifestPath, unpinned },
    );
    this.name = 'PackageJsonUnpinnedError';
  }
}

/** True for a hand-written `package.json`: the files this transform governs. */
export function isGovernedManifest(wsPath: string): boolean {
  const segments = wsPath.split('/');
  return segments[segments.length - 1] === 'package.json' && !segments.some((s) => UNGOVERNED_SEGMENTS.has(s));
}

function asText(content: FileContent): string {
  return typeof content === 'string' ? content : Buffer.from(content).toString('utf8');
}

function parseObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The exact version the lockfile installs for the direct dependency `dep`,
 * or null. Lockfile v2/v3 lists it under `packages["node_modules/<dep>"]`,
 * v1 under `dependencies[<dep>]`.
 */
function lockedVersion(lock: Record<string, unknown> | null, dep: string, specifier: string): string | null {
  if (!lock) return null;
  const pick = (map: unknown): unknown =>
    map !== null && typeof map === 'object' ? (map as Record<string, { version?: unknown }>)[dep]?.version : undefined;
  const packages = lock.packages as Record<string, { version?: unknown }> | undefined;
  const version = packages?.[`node_modules/${dep}`]?.version ?? pick(lock.dependencies);
  if (typeof version !== 'string' || !EXACT_SEMVER.test(version)) return null;
  const range = validRange(specifier);
  if (range !== null) return satisfies(version, range) ? version : null;
  // Registry tags cannot be checked against a version without a registry
  // request. Keep accepting URI-safe tags such as `latest` and `next`.
  return specifier !== '' && encodeURIComponent(specifier) === specifier ? version : null;
}

/**
 * A registry range (`^4.4.0`, `~1.2`, `>=1 <2`, `*`, `latest`) can take the
 * version its lockfile installs. A specifier with `:` or `/` names a source
 * (`file:`, `git+…`, `npm:` aliases, `user/repo`, a path), and a version
 * there would change what gets installed, so it is never rewritten.
 */
function isRegistryRange(specifier: string): boolean {
  return !/[:/]/.test(specifier);
}

/** `text` in the shape `content` came in, so a write that declared bytes keeps bytes. */
function inContentShape<C extends FileContent>(content: C, text: string): C {
  // A Buffer is a Uint8Array, so this covers every non-string FileContent.
  return (typeof content === 'string' ? text : Buffer.from(text, 'utf8')) as C;
}

/**
 * Pin the ranges in `manifestText` to the versions `lockText` installs.
 * Answers the new text (null when nothing changed or the manifest is not a
 * JSON object), what was pinned, and what could not be. The new text keeps
 * the manifest's indentation, line endings and final newline.
 */
export function pinManifest(
  manifestText: string,
  lockText: string | null,
): { text: string | null; pinned: PinnedDependency[]; unpinned: UnpinnedDependency[] } {
  const manifest = parseObject(manifestText);
  if (!manifest) return { text: null, pinned: [], unpinned: [] };
  const lock = parseObject(lockText);
  const pinned: PinnedDependency[] = [];
  const unpinned: UnpinnedDependency[] = [];
  for (const field of PINNED_FIELDS) {
    const deps = manifest[field];
    if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) continue;
    for (const [dep, specifier] of Object.entries(deps as Record<string, unknown>)) {
      // A specifier that is not a string is a manifest npm itself refuses to
      // install, so it can never be given an exact version: refuse it like a
      // range no lockfile resolves.
      if (typeof specifier !== 'string') {
        unpinned.push({ field, dep, specifier: String(specifier) });
        continue;
      }
      if (EXACT_SEMVER.test(specifier)) continue;
      const version = isRegistryRange(specifier) ? lockedVersion(lock, dep, specifier) : null;
      if (version === null) {
        unpinned.push({ field, dep, specifier });
      } else {
        (deps as Record<string, unknown>)[dep] = version;
        pinned.push({ field, dep, specifier, version });
      }
    }
  }
  if (pinned.length === 0) return { text: null, pinned, unpinned };
  // No indentation found: the manifest is minified, and JSON.stringify with
  // no indent keeps it that way.
  const indent = /^([ \t]+)"/m.exec(manifestText)?.[1] ?? undefined;
  const eol = manifestText.includes('\r\n') ? '\r\n' : '\n';
  let text = JSON.stringify(manifest, null, indent).replace(/\n/g, eol);
  if (/\r?\n$/.test(manifestText)) text += eol;
  return { text, pinned, unpinned };
}

/**
 * The deployment's pinning transform (`PIN_PACKAGE_JSON_DEPENDENCIES=true`).
 * Each governed `package.json` in the writes gets the exact versions of its
 * sibling `package-lock.json`: the one written in the same operation when
 * there is one, else the one on disk. A range that no lockfile resolves
 * refuses the whole operation with {@link PackageJsonUnpinnedError}.
 */
export function makePackageJsonPinTransform(): WriteTransform {
  return async (writes, readCurrent) => {
    if (!writes.some((w) => isGovernedManifest(w.path))) return [...writes];
    const byPath = new Map(writes.map((w) => [w.path, w]));
    const result: { path: string; content: typeof writes[number]['content'] }[] = [];
    for (const w of writes) {
      if (!isGovernedManifest(w.path)) {
        result.push(w);
        continue;
      }
      const lockPath = path.posix.join(path.posix.dirname(w.path), 'package-lock.json');
      const inBatch = byPath.get(lockPath);
      const lockBytes = inBatch ? inBatch.content : await readCurrent(lockPath);
      const { text, unpinned } = pinManifest(asText(w.content), lockBytes === null ? null : asText(lockBytes));
      if (unpinned.length > 0) throw new PackageJsonUnpinnedError(w.path, unpinned);
      result.push(text === null ? w : { path: w.path, content: inContentShape(w.content, text) });
    }
    return result;
  };
}
