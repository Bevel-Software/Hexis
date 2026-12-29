import nodeFs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { dirname as pathDirname, isAbsolute, join, posix, relative, sep } from 'node:path';
import AdmZip from 'adm-zip';
import type { Router, RequestHandler } from 'express';
import type { LocalFilesystem } from '@mastra/core/workspace';
import type { IToolRegistry, JsonSchema } from '../tool-registry/index.js';
import { hasHttpStatus, ToolError, type ToolContext, type ToolHandler, BRANCH_INPUT, toolDef, CAN_WRITE_CLAUSE, defaultBranchWriteVerdicts } from '../tool-helpers/index.js';
import {
  notifyAgentRead,
  assertAgentWriteAllowed,
  SESSION_ID_INPUT,
  type AgentAccessGate,
} from './agent-access.gate.js';
import type { IRoutineWritePolicy } from './routine-write-policy.js';
import type { ToolHandlerFactory } from '../tool-helpers/index.js';
import { requireInternalSource, requireExternalSource } from '../tool-auth/index.js';
import { databaseSpaceIdOf, databaseSpaceRef, homeKeyOf, workspaceIdForBranch } from '../../shared/workspace-id.js';
import { ANSWERED_PATH_KEYS, SENTENCE_KEYS, toWorkspaceArgs, withOutwardPaths, type ISpaceDirectory } from '../spaces/index.js';
import { parseNodeAddress, type AddressableKinds } from '../nodes/index.js';
import { createNodeAddressTools } from './node-address-tools.js';
import { IN_GIT, createDatabaseSpaceTools, type SearchOnDraft } from './database-space-tools.js';
import type { SpaceFiles } from '../space-files/index.js';
import { STORED_FILE_READ_MAX_BYTES, notInObjectStorage } from '../file-storage/index.js';
import { MAX_UPLOAD_BYTES } from './upload-limits.js';
import { BranchNotFoundError, GitInternalsError, PushNeedsAgentResolutionError, VersionControlValidationError } from '../../shared/domain-errors.js';
import { landingObstacle } from './landing-obstacle.js';
// Leaf-level shared primitive (same exception `workspace.service.ts` already
// relies on) — not a version-control service, so this stays inside the module boundary.
import {
  assertInsideRepo,
  assertRepoRootNameFree,
  assertRepoRootNameFreeArgs,
  hasControlCharacter,
  isTmpRef,
  normalizePathArgs,
  normalizeWorkspacePath,
} from '../kb-fs/index.js';
import { ACCESS_FILE_REFUSAL, AccessFileNotEditedError, GitGuardedFilesystem, MoveLockedError, MoveRacedError, isAccessFile, type LockingFilesystem } from '../kb-fs/index.js';
import { assertNoGitInternalsSegment, assertNotGitInternals, hasGitInternalsSegment } from '../../shared/git-internals.js';
import { toKbRelative, resolveReadableMap, AccessDeniedError, unwritableRefusal } from '../access-model/index.js';
import type { ISessionSink } from './session-sink.js';
import { isAbsence, type EntryStat, type ITreeWalker } from '../../shared/fs.contract.js';
import { StoreLockingFilesystem } from './store-locking-filesystem.js';
import { StoreReadFilesystem } from './store-read-filesystem.js';
import { DraftSearch, type DraftSearchPlace } from './draft-search.js';
import { ruledMoveInDraft } from './ruled-move.js';
import type { AccessAction, AccessDecisionSource, AccessTargetKind, IAccessControl, createAccessTools } from '../access/index.js';
import { accessRoster, resolveAccessView } from '../access/index.js';
import type { DocExtractService } from './file-readers/doc-extract.service.js';
import { displayPath, type FileKind, type FileReader, type FileReaderRegistry, type ReadOrigin, type ReadResult } from './file-readers/file-reader.js';
import { fileTypeOf, needsContent } from './file-readers/content-mode.js';
import { createFileReaderRegistry } from './file-readers/file-reader.registry.js';
import { DocumentReader } from './file-readers/document-reader.js';
import { TextReader, isTextBytes } from './file-readers/text-reader.js';
import { mcpImageResult } from '@bevel-software/platform-mcp-core';
import {
  folderPlaceholderPath,
  isFolderPlaceholder,
  isPlatformFile,
  platformFileCreationRefusal,
  platformFileRefusal,
  platformFolderRefusal,
  entryExistsMessage,
  PERSONAL_DIR,
  type ExistingEntryKind,
} from '@bevel-software/platform-shared';
import type { KbContext } from '../../shared/kb-context.js';
import { removeEmptyDirs } from './empty-dirs.js';
import {
  compareSearchPaths,
  PATTERN_DIALECT,
  type IPatternMatcher,
  type IPatternSearch,
  type TreeScope,
} from './pattern-matcher.contract.js';
import { holdsNul } from './nul-scan.js';
import { FIRST_RUN_SECTION_ID, firstRunNote, knowledgeFolderIsNew, type FirstRunStarterSource } from './first-run.js';
import { planMoveLinks } from './move-links.js';
import { rethrowAsWriteDenial } from './write-denial.js';
import type { IChangeReadGate } from '../access-model/index.js';
import { MISSING_LEAD, notFound, orDeclaredNotFound, orNotFound } from './not-found.js';
import { sliceContent } from './content-slice.js';
import { logger } from '../../shared/logging.js';
import { printable } from '../../shared/printable.js';
import { DestinationTakenError, inspectDestination } from '../../shared/rename-no-replace.js';
import type { AgentUploadStore} from './agent-upload.store.js';
import { type ClaimedUpload } from './agent-upload.store.js';
import { DOWNLOAD_TOKEN_TTL_MS, type IAgentDownloadStore } from './agent-download.store.js';
import { attachmentDisposition } from './agent-download.routes.js';
import { buildDownload } from './agent-download.builder.js';
import {
  ArchiveRefusedError,
  DOWNLOAD_MAX_FILES,
  ONE_COMMIT_LIMITS,
  ZIP_DOWNLOAD_MAX_BYTES,
  type ArchiveEntryJudge,
  type KeptIncomingFile,
  type StoreReadFiles,
} from './workspace.service.js';

/**
 * Where the moves and deletes look at a branch: its workspace folder, and,
 * for a draft with no checkout, its files (its commit with its saves), read
 * in place of the disk. `nodes` is the same for a space kept in the database,
 * which has nothing on disk.
 */
interface ToolPlace {
  readonly root: string;
  readonly files: StoreReadFiles | null;
  readonly nodes: Pick<StoreReadFiles, 'lstatOrNull'> | null;
}
import { planZipEntries, type ZipPlanSkip } from './zip-entry-rules.js';

const log = logger('workspace-tools');

/** Types that run scripts wherever they are opened, sent by `request_file_download` as plain bytes. */
const ACTIVE_CONTENT_TYPES = new Set(['image/svg+xml', 'text/html', 'application/xhtml+xml']);

/** The caller's verdict per access verb on one path. */
interface AccessVerbs {
  read: boolean;
  write: boolean;
  download: boolean;
  owner: boolean;
}


/**
 * The caller's verdicts on a file you staged in the workspace's tmp folder: it
 * may be read (and copied out), nothing else — the folder is read-only
 * through the ref, and `request_file_download` does not take one.
 */
const TMP_ACCESS: AccessVerbs = { read: true, write: false, download: false, owner: false };
/** How many files `file_stat` counts under a folder before it stops and says so. */
const DESCENDANTS_CAP = 10_000;

/** How many of a folder's files a `delete_folder` answer names. */
const LISTED_FILES_CAP = 100;

/** A directory entry as returned by `LocalFilesystem.readdir`. */
interface DirEntry {
  name: string;
  type: 'file' | 'directory';
  size?: number;
  isSymlink?: boolean;
}

/**
 * Per-call read-permission gate. Built inside each read handler from the
 * caller's identity (`ctx.user.email`) and the branch they targeted, then
 * threaded into the filesystem walk so `read_file` / `list_files` / `grep`
 * never surface a KB node the user may not read.
 */
interface ReadGate {
  accessControl: IAccessControl;
  kbDirName: string;
  workspaceId: string;
  userEmail: string;
}

/** Throw a 403 ToolError if the gate denies reading `wsPath` (a KB node). */
async function assertCanRead(gate: ReadGate, wsPath: string): Promise<void> {
  const rel = toKbRelative(wsPath, gate.kbDirName);
  if (rel === null) return; // not a KB node — not governed by read rules
  const ok = await gate.accessControl.canRead(gate.workspaceId, gate.userEmail, rel);
  if (!ok) throw new ToolError(`You don't have permission to read "${wsPath}".`, 403);
}

/**
 * Drop the file entries the caller may not read from a directory listing.
 * Directory ENTRIES and non-KB files are always kept: an entry that is a
 * directory is not judged here, so the listing of a folder the caller may
 * read names every subfolder. Whether a folder may be listed at all is
 * decided before this runs, by `list_files`'s read gate on the requested
 * path; a subfolder the caller may not read answers that denial when it is
 * listed itself; `list_files` narrows a listing of `<root>/personal/` to
 * the way to what the caller may read. This is the AGENT's inclusion policy;
 * the explorer tree keeps its own (`WorkspaceService.buildFileTree`). Uses the FULL `canReadBatch`
 * (per-node frontmatter honoured), via the shared `resolveReadableMap`. One
 * batched ACL load per directory.
 */
async function filterReadableEntries(
  gate: ReadGate,
  dir: string,
  entries: DirEntry[],
): Promise<DirEntry[]> {
  const fileWsPaths: string[] = [];
  for (const e of entries) {
    if (e.type === 'directory') continue;
    fileWsPaths.push(dir ? `${dir}/${e.name}` : e.name);
  }
  if (fileWsPaths.length === 0) return entries;
  const readable = await readableFiles(gate, fileWsPaths);
  return entries.filter((e) => e.type === 'directory' || readable.has(dir ? `${dir}/${e.name}` : e.name));
}

/**
 * The FILES among `wsPaths` the caller may read, judged in one batched ACL
 * load by the FULL `canReadBatch` (per-node frontmatter honoured), via the
 * shared `resolveReadableMap`. A path the verdict does not name is unreadable.
 */
async function readableFiles(gate: ReadGate, wsPaths: string[]): Promise<Set<string>> {
  if (wsPaths.length === 0) return new Set();
  const verdict = await resolveReadableMap(
    (wid, email, rels) => gate.accessControl.canReadBatch(wid, email, rels),
    gate.workspaceId,
    gate.userEmail,
    gate.kbDirName,
    wsPaths,
  );
  return new Set(wsPaths.filter((p) => verdict.get(p) === true));
}

/**
 * Drop the empty-folder placeholder from a directory listing: it keeps a
 * folder alive in git and is never content (see `placeholder.ts`).
 */
function withoutPlaceholder(entries: DirEntry[]): DirEntry[] {
  return entries.filter((e) => e.type === 'directory' || !isFolderPlaceholder(e.name));
}

/**
 * Keep the folder a removal just emptied. A folder exists until it is deleted
 * explicitly, so when deleting or moving out its last entry leaves it empty it
 * gets the placeholder, written through the same filesystem (the agent's
 * lock-aware one commits it) within the same tool call. Only folders inside
 * the repository qualify, never the clone folder itself.
 *
 * It runs in the folder's turn, which the explicit folder delete also takes,
 * and looks inside it: a folder that is gone by then was deleted explicitly
 * and stays gone. A failure fails the call — the removal landed, but the
 * folder would vanish on the next clone, and the agent must hear that.
 */
async function keepFolderOf(
  fs: LocalFilesystem,
  ctx: ToolContext,
  branch: string,
  removedPath: string,
  kbDirName: string,
): Promise<void> {
  const trimmed = removedPath.replace(/^\/+/, '').replace(/\/+$/, '');
  const dir = trimmed.includes('/') ? trimmed.slice(0, trimmed.lastIndexOf('/')) : '';
  if (!dir.startsWith(`${kbDirName}/`)) return;
  try {
    await ctx.workspaceService.withFolderTurn(workspaceIdForBranch(branch), dir, async () => {
      let entries: unknown[];
      try {
        entries = await fs.readdir(dir);
      } catch (err) {
        // A draft with no checkout has a folder while a file is in it: the
        // removal that emptied the folder took it away, and the placeholder
        // brings it back. A checkout keeps the emptied folder on disk.
        if (!isAbsence(err) || !(fs instanceof StoreLockingFilesystem)) {
          if (isAbsence(err)) return;
          throw err;
        }
        entries = [];
      }
      if (entries.length > 0) return;
      await fs.writeFile(folderPlaceholderPath(dir), '');
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    log.error(`could not keep the folder ${printable(dir)} after removing ${printable(removedPath)}: ${printable(reason)}`);
    const message = `"${removedPath}" was removed, but its folder "${dir}" could not be kept: ${reason}`;
    // The original error keeps its status (a lock held elsewhere stays a 409).
    if (!(err instanceof Error)) throw new ToolError(message, 500);
    err.message = message;
    throw err;
  }
}

const int = (description: string): JsonSchema => ({ type: 'integer', description });

const str = (description: string): JsonSchema => ({ type: 'string', description });

/**
 * A write to the default branch is live at once, so it is only what the person asked for. Said
 * on the four tools behind 87 of the 91 writes there in the agent-guide benchmark (2026-10-26).
 * Until 30 Nov 2026 the sentence had the agent ask where the change should go. A person who does
 * not know the platform cannot answer that, and where their access allows the write the answer
 * changes nothing; where it does not, the refusal says how to propose it.
 */
const DEFAULT_BRANCH_IS_LIVE =
  ' On the default branch a write is live for everyone at once: write only what the person asked for, without asking them where it should go.';

/** `delete_file`'s `permanently`: what it removes, and that it is only for a person who asked for it. */
const PERMANENTLY_INPUT =
  'Set true ONLY when the person asked for the file to be gone for good. For a file kept in the object storage (a large file that is not text): ' +
  'besides the delete, every state and earlier version of it is removed from the storage, on every branch, and nothing brings it back. ' +
  'Works on the default branch only. Refused, with nothing deleted, for a file that is not kept there: its earlier states stay in the history.';

/**
 * The upload route, named on every tool that takes content as a JSON string.
 *
 * ONE sentence, and the tools' own: it is what stops the three failures the
 * route was built for. An agent landing 27 files read each one and typed it
 * out again as a tool argument: a 37 KB write was truncated mid-answer, a page
 * of regex backslashes failed to parse as a JSON parameter, and a PNG could not
 * be sent at all. None of that is discoverable from a refusal — a truncated
 * write reports success — so the tools that invite it name where the bytes
 * should go instead, in the description itself, for a client that reads
 * nothing else. WHY, and how the route is used, is one of the shared rules
 * (`agent-instructions/shared-file-rules.ts`): said in full on three
 * descriptions it took each of them past the length a client cuts at.
 */
const UPLOAD_ROUTE_NOTE =
  ' Large, escape-heavy or binary content does not go through here: use `request_file_upload` + `apply_file_upload`.';

/**
 * A path input that names the clone folder, and says what happens when it does
 * not. The tools are rooted at the WORKSPACE dir, one level above the git clone,
 * so a path reaches git only when it starts with that folder — and a path that
 * does not name it is PLACED under it now rather than refused, by the one
 * normaliser every route and tool goes through. An agent that reads
 * `KnowledgeBase/Foo.md` in a URL or a doc and passes it verbatim gets the page
 * of that name in the repository, which is what it meant; it no longer gets a
 * refusal, and it never again gets a file written beside the repository where
 * nothing commits it. Saying so in the input itself, not only in prose, is what
 * the agent actually sees when it fills the argument.
 *
 * ONE sentence for every input, where there used to be a shorter second form for
 * the ones that could legitimately name a stray (a source to rescue, a file to
 * remove). Nothing can name a stray any more. Traversal (`.`/`..`), backslashes
 * and absolute paths are still refused, everywhere.
 */
const wsPath = (kbDirName: string, what: string): JsonSchema =>
  str(
    `${what}: under \`${kbDirName}/\` (e.g. \`${kbDirName}/KnowledgeBase/Foo.md\`), with or without a leading slash (\`/${kbDirName}/…\` is the same path). ` +
      `A path without that prefix is placed under \`${kbDirName}/\`, so \`KnowledgeBase/Foo.md\` means \`${kbDirName}/KnowledgeBase/Foo.md\`; \`.\` or \`..\` segments, backslashes and absolute paths are refused.`,
  );

/**
 * The inputs each tool CREATES at, for the reserved-root-name rule (see
 * `assertRepoRootNameFreeArgs`). Destinations only: `src` of a copy or a move,
 * and the path of a delete, are left out on purpose, so an existing reserved
 * folder can be moved out of or removed. A tool absent here creates nothing.
 */
const RESERVED_ROOT_NAME_TARGETS: Readonly<Record<string, readonly string[]>> = {
  write_file: ['path'],
  write_files: ['files'],
  edit_file: ['path'],
  mkdir: ['path'],
  copy_file: ['dest'],
  move_file: ['dest'],
  unzip: ['destination'],
  // The folder the upload lands in. Each of its own paths is checked again
  // inside the handler — an archive chooses its entry names, not the caller.
  apply_file_upload: ['destination'],
};

/**
 * The inputs that take a tmp ref (`__tmp__/<path>`, see `workspace-tmp.ts`)
 * beside a repository path — the four reads of the one file it names. Every
 * other tool, and every other input of these four (`copy_file`'s `dest`
 * among them), refuses a ref before anything else runs — in
 * `normalizePathArgs`, through the one admission gate (`kb-fs/tmp-ref.ts`):
 * the folder is read-only through the ref, and `copy_file` to a repository
 * path is how a file is kept.
 */

const TMP_REF_INPUTS: Readonly<Record<string, readonly string[]>> = {
  read_file: ['path'],
  file_stat: ['path'],
  grep: ['path'],
  copy_file: ['src'],
};

/**
 * A path input that also takes a tmp ref (see `TMP_REF_INPUTS`): said on the
 * input, because the descriptions of the tools that take one have no room
 * left, and what the ref is is in the shared rules.
 */
const orTmpRef = (schema: JsonSchema): JsonSchema => ({
  ...schema,
  description: `${schema.description ?? ''} Or a \`__tmp__/…\` ref to one file you staged.`,
});

function asText(content: string | Buffer): string {
  return typeof content === 'string' ? content : content.toString('utf8');
}

function asBytes(content: string | Buffer): Buffer {
  return Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
}

/**
 * How many NOT-yet-cached documents one `grep` call will extract. Extraction
 * is the expensive step (unzip + parse; pdf.js for PDFs) and a cold grep over
 * a document-heavy KB would otherwise extract the whole tree inside a single
 * walk. Cached extractions are always searched (a cache hit costs one small
 * JSON read); beyond the budget the walk skips the document and the result
 * carries a note with the count, so the caller knows a re-run (or a
 * `read_file`, which extracts unbudgeted) will cover the rest.
 */
const UNCACHED_DOCS_PER_GREP = 20;

/** Per-grep-walk extraction state: the shared budget + how many documents it left unsearched. */
interface DocGrepState {
  readers: FileReaderRegistry;
  /** The workspace searched — where a document that fails to extract during the walk is reported. */
  origin: ReadOrigin;
  uncachedBudget: number;
  skippedUncached: number;
}

/** What a `binary_not_writable` refusal points to, in the order to try them. */
const BINARY_USE_INSTEAD = ['upload', 'copy_file', 'move_file'] as const;

/**
 * The ONE refusal the text tools give for content they must not write: status
 * 415, kind `binary_not_writable`, the file's kind, and the tools to use
 * instead — upload for new bytes, copy_file/move_file for bytes already in
 * the workspace. `explanation` is the format-specific why.
 */
function binaryNotWritable(fileKind: FileKind, explanation: string): ToolError {
  return new ToolError(
    `${explanation} [binary_not_writable: this file's kind is ${fileKind}; write_file, write_files and edit_file accept text only. ` +
      'Use upload for new bytes (`request_file_upload` + `apply_file_upload`, or Upload in the app), ' +
      'or copy_file / move_file to place bytes that are already in the workspace.]',
    415,
    { kind: 'binary_not_writable', fileKind, useInstead: [...BINARY_USE_INSTEAD] },
  );
}

/** The generic why, for a reader without format-specific refusal copy. */
const KIND_EXPLANATION: Record<FileKind, (path: string) => string> = {
  text: (p) => `"${p}" cannot be written as text.`,
  document: (p) =>
    `"${p}" is an office document/PDF. read_file returns EXTRACTED text for it — not the file's real ` +
    'content — so text written back cannot round-trip and would corrupt the document. To change it, ' +
    'replace the document by uploading a new version.',
  image: (p) => `"${p}" is an image. Its content is bytes, and text written to it could only produce a broken picture.`,
  archive: (p) => `"${p}" is an archive. Its content is bytes, and text written to it could only produce a broken archive.`,
  binary: (p) => `"${p}" is a binary file. Its content is bytes, and text written to it could only produce a broken file.`,
};

/**
 * The write-refusal by FORMAT on the agent TEXT-editing tools (write_file /
 * write_files / edit_file): documents (read_file returns an EXTRACTION, so
 * text written back would silently destroy the real document), images,
 * archives and other binary formats — every reader that declares
 * `textEditable: false`. Uploads and the plain HTTP write routes are
 * untouched — humans replacing a file is exactly the right move — and the
 * byte tools (copy/move/delete/unzip) never ask.
 */
function assertNotDocumentEdit(readers: FileReaderRegistry, path: string): void {
  const reader = readers.readerFor(path);
  if (reader.textEditable) return;
  const shown = displayPath(path);
  throw binaryNotWritable(reader.fileKind, reader.editRefusal?.(shown) ?? KIND_EXPLANATION[reader.fileKind](shown));
}

/**
 * The write-refusal for what a path ALREADY holds, as opposed to what its
 * extension means (see `assertNotDocumentEdit` for that half). Only the
 * fallback reader answers here today: an extensionless file may hold anything,
 * and `read_file` refuses binary content — so a write gate that never asked
 * would let an agent overwrite bytes it was not allowed to read.
 *
 * Costs one read of the existing file, and only for readers that ask the
 * question. A path with nothing at it is a CREATE: there is nothing to destroy.
 * For the tools that REPLACE a file without needing what it held (`write_file`,
 * `write_files`); `edit_file` holds the bytes already and asks
 * `assertBytesTextEditable` of each reading it takes.
 */
async function assertNotBinaryOverwrite(
  readers: FileReaderRegistry,
  path: string,
  fs: { readFile(p: string): Promise<string | Buffer> },
): Promise<void> {
  const reader = readers.readerFor(path);
  if (reader.editRefusalForExisting === undefined) return;
  let existing: Buffer;
  try {
    existing = asBytes(await fs.readFile(path));
  } catch (err) {
    // Only a MISSING file is a create (both raw Node errors and Mastra's
    // FileNotFoundError carry the disk's absence codes). Any other failure —
    // permissions, I/O — means the existing content could not be inspected:
    // propagate it rather than let the write destroy bytes the gate never saw.
    if (isAbsence(err)) return; // nothing there yet
    throw err;
  }
  assertBytesTextEditable(readers, path, existing);
}

/**
 * The same refusal, over bytes the caller already holds. Split out for a tool
 * that reads the file itself — `edit_file`, once, under the path's lock — so
 * the bytes it replaces are judged by the one rule the gate above applies.
 */
function assertBytesTextEditable(readers: FileReaderRegistry, path: string, existing: Buffer): void {
  const refusal = readers.readerFor(path).editRefusalForExisting?.(existing, path) ?? null;
  if (refusal !== null) throw binaryNotWritable('binary', refusal);
}

/**
 * The write-refusal for the TEXT a tool was handed, as opposed to what the
 * path's extension means or what it already holds (the gates above). A NUL
 * character is the one thing a string can carry that is not text by
 * `isTextBytes`: written, it makes the file binary from then on, so
 * `read_file` answers with a notice instead of the content and the text tools
 * refuse every attempt to repair it. A model writes one now and then where it
 * meant another character, so the refusal says which argument holds it and
 * where, and nothing lands.
 */
function assertTextContent(path: string, text: string, argument: 'content' | 'new_string'): void {
  // Whether this is text is `isTextBytes`' answer, the same one every reader
  // gives about the file afterwards. `indexOf` only says where the NUL is.
  if (isTextBytes(Buffer.from(text, 'utf8'))) return;
  const offset = text.indexOf('\u0000');
  throw new ToolError(
    `"${displayPath(path)}" was not written: \`${argument}\` holds a NUL character (U+0000) at offset ${offset}, and a file ` +
      'holding one is binary, not text. Send the text again without it. [nul_in_text]',
    400,
    { kind: 'nul_in_text', path, argument, offset },
  );
}

/** What a write is ALLOWED to do at a path. `create` is the default everywhere. */
export type WriteMode = 'create' | 'overwrite' | 'update';

/** What a write actually DID at a path, in the answer the caller reads. */
export type WriteOutcome = 'created' | 'replaced' | 'updated';

/**
 * The `mode` input, on both write tools. Stated on the input itself and not
 * only in the description, because the argument is where an agent decides:
 * the default refuses to replace anything, so "write this here" can no longer
 * destroy a page the agent never read.
 */
const WRITE_MODE_INPUT: JsonSchema = {
  type: 'string',
  enum: ['create', 'overwrite', 'update'],
  description:
    'What the write may do at the path, default `create`: `create` writes a NEW file and refuses (`exists`) a path that already ' +
    'holds something; `overwrite` replaces what is there, and creates the file when there is nothing; `update` replaces an ' +
    'EXISTING file and refuses (`missing`) a path that holds nothing.',
};

/** The refusal `create` gives on a path that already holds something. */
function pathExists(path: string): ToolError {
  return new ToolError(
    `"${displayPath(path)}" already exists — pass mode: overwrite to replace it, or write to a different path.`,
    409,
    { code: 'exists', path },
  );
}

/** The refusal `update` gives on a path that holds nothing. */
function pathMissing(path: string): ToolError {
  return new ToolError(
    `"${displayPath(path)}" does not exist — pass mode: create to create it.`,
    404,
    { code: 'missing', path },
  );
}

/**
 * The mode gate for ONE path: refuses the write the mode does not allow, or
 * names what it is about to do. `create` on something that exists and `update`
 * on something that does not are the two refusals; everything else writes, and
 * the outcome distinguishes a file that was there from one that was not.
 */
function decideWrite(mode: WriteMode, path: string, exists: boolean): WriteOutcome {
  if (mode === 'create' && exists) throw pathExists(path);
  if (mode === 'update' && !exists) throw pathMissing(path);
  if (mode === 'update') return 'updated';
  return exists ? 'replaced' : 'created';
}

/**
 * How many of an upload's paths the answer NAMES before it stops and says how
 * many there were. A 300-file zip's full outcome list is pages of text an agent
 * pays for on every call; 25 is enough to see the shape of what happened, and
 * `total` plus `truncated` say that there is more. `all: true` asks for the
 * rest, for a caller that really does have to read each one.
 */
const APPLY_ANSWER_CAP = 25;

/**
 * One path of an upload, as `apply_file_upload` plans it: the bytes to write,
 * or the reason this path is refused before any gate is asked. A refused path
 * carries the name the archive held rather than a workspace path, because for
 * those the whole problem is that no workspace path can be built from it.
 */
interface PlannedUploadPath {
  path: string;
  content?: Buffer;
  error?: string;
  message?: string;
  /**
   * Where a refused entry would have landed, when its name gives it a place:
   * what the archive judge reads to tell whether the refusal decides the
   * whole upload. Never part of the answer.
   */
  at?: string;
}

/**
 * The `error` and `message` an upload's path gets for an entry the archive's
 * plan skipped, or null for a directory entry skipped because a file of the
 * archive lands at its path: `apply_file_upload` lands no folder of its own (a
 * folder comes into being with the files under it, the write path mkdirs each
 * parent), so it ignores that entry as it ignores each directory entry the
 * plan keeps.
 */
function applySkipRefusal(step: ZipPlanSkip): { error: string; message: string } | null {
  switch (step.reason) {
    case 'too_many_entries':
      return {
        error: 'too_many_entries',
        message: `This archive holds more than ${ONE_COMMIT_LIMITS.entries} entries; the rest were not applied.`,
      };
    case 'invalid_name':
      return { error: 'invalid_entry', message: step.detail };
    case 'escapes_destination':
      return { error: 'invalid_entry', message: 'Path escapes destination' };
    case 'link':
      return { error: 'link', message: `"${step.name}" is a symbolic link, not a file; an upload lands files, never links.` };
    case 'directory_is_a_file':
      return null;
    case 'entry_too_large':
      return {
        error: 'too_large',
        message: `This entry expands past the ${ONE_COMMIT_LIMITS.entryBytes} bytes one file may hold in one commit; this entry was not applied.`,
      };
    case 'total_too_large':
      return {
        error: 'too_large',
        message: `This archive expands past the ${ONE_COMMIT_LIMITS.totalBytes} byte total the apply lands in one commit; this entry was not applied.`,
      };
    case 'unreadable':
      return { error: 'unreadable_entry', message: `"${step.name}" could not be read: ${step.detail}.` };
  }
}

/**
 * Turn a stored upload into one planned path per file.
 *
 * A single file is one path: the destination plus the name it was sent with.
 * A zip is one path per entry of the archive plan `unzip` lands too
 * (`planZipEntries`), with the entry's folder structure kept under the
 * destination. A directory entry is ignored, unless the plan skips it for a
 * reason a file can be skipped for too (see `applySkipRefusal`).
 */
async function planUpload(upload: ClaimedUpload, destination: string, keptElsewhere = false): Promise<PlannedUploadPath[]> {
  // A file the file storage keeps as it is read: its content is its address, written once the storage has it.
  if (keptElsewhere) return [{ path: `${destination}/${upload.filename}`, content: Buffer.alloc(0) }];
  const bytes = await nodeFs.readFile(upload.absolutePath);
  if (upload.kind !== 'zip') {
    return [{ path: `${destination}/${upload.filename}`, content: bytes }];
  }
  let zip: AdmZip;
  try {
    zip = new AdmZip(bytes);
  } catch (err) {
    throw new ToolError(
      `"${upload.filename}" could not be opened as a .zip archive: ${err instanceof Error ? err.message : String(err)}`,
      422,
      { code: 'unreadable_archive' },
    );
  }
  const planned: PlannedUploadPath[] = [];
  for (const step of planZipEntries(zip, destination, ONE_COMMIT_LIMITS)) {
    if (step.kind === 'file') {
      planned.push({ path: step.target, content: step.data });
      continue;
    }
    // A directory entry the plan keeps is nothing the apply lands (see `applySkipRefusal`).
    const refusal = step.kind === 'skip' ? applySkipRefusal(step) : null;
    if (refusal !== null) planned.push({ path: step.name, ...refusal, at: step.target ?? undefined });
  }
  return planned;
}

/**
 * Record on `entry` that this path was refused, saying what the gate that
 * refused it said. Four kinds of refusal count as one path's outcome: a
 * typed tool refusal (`exists`, the mode gate), a permission
 * refusal (the caller may not write this path, where the DESTINATION was
 * writable), the git folder in any spelling, and a path-shape refusal from the
 * repository rules. Anything else
 * is not a verdict about this path — it is a gate failing — so it travels on
 * and the whole apply fails loudly, exactly as it does in `write_files`.
 */
function refuseEntry(entry: Record<string, unknown>, err: unknown): void {
  entry.outcome = 'refused';
  if (err instanceof ToolError) {
    const details = (err.details ?? {}) as { code?: string; kind?: string };
    entry.error = details.code ?? details.kind ?? 'refused';
    entry.message = err.message;
    return;
  }
  if (err instanceof AccessDeniedError) {
    entry.error = 'write-denied';
    entry.message = err.message;
    return;
  }
  if (err instanceof GitInternalsError || err instanceof VersionControlValidationError || err instanceof AccessFileNotEditedError) {
    entry.error = (err.payload as { kind?: string } | undefined)?.kind ?? 'refused';
    entry.message = err.message;
    return;
  }
  throw err;
}

/** The three modes, as a set the handler can check a raw argument against. */
const WRITE_MODES: readonly WriteMode[] = ['create', 'overwrite', 'update'];

/**
 * The call's mode — `create` when it says nothing, which is the whole point of
 * the default. A mode that is not one of the three is REFUSED rather than
 * treated as the nearest thing: a tool that quietly read `replace` as
 * "overwrite" would put the silent overwrite back, by a different door.
 */
function modeOf(a: Record<string, unknown>): WriteMode {
  if (a.mode === undefined || a.mode === null) return 'create';
  if (typeof a.mode === 'string' && (WRITE_MODES as readonly string[]).includes(a.mode)) return a.mode as WriteMode;
  throw new ToolError(
    `"${String(a.mode)}" is not a write mode: use ${WRITE_MODES.map((m) => `\`${m}\``).join(', ')} (default \`create\`).`,
    400,
    { code: 'bad_mode' },
  );
}

/**
 * What a file holds for `grep` to search. The walk ignores the difference
 * between the last two (a file with nothing searchable is just a file with no
 * matches), but a grep whose path NAMES that one file has nothing else to
 * report: without it, it could only answer an empty match list, which reads as
 * "your pattern is not in there" when the truth is "there was never any text
 * to look at".
 */
type SearchableText =
  /** Text to search. */
  | { kind: 'text'; text: string }
  /** No searchable text at all: an image, binary content, a corrupt document (remembered or fresh). */
  | { kind: 'no-text' }
  /** A cold document the per-call extraction budget could not afford (counted in `docs`). */
  | { kind: 'budget-skipped' };

/** One line of a grep answer: that path, the 1-based line number, the line cut to {@link GREP_LINE_CHARS}. */
interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

/** The longest stretch of a matching line a grep answer carries. */
const GREP_LINE_CHARS = 300;

/** {@link searchableText}'s `bytesOf` for a repository path: the workspace filesystem's own read. */
function fileBytes(fs: LocalFilesystem): (path: string) => Promise<Buffer> {
  return async (path) => asBytes(await fs.readFile(path));
}

/**
 * Files the text pass judges, then searches, at a time: first this many, then
 * twice as many each time, up to {@link GREP_MAX_BATCH}. A verdict reads the
 * file's own access rules, so a batch costs one read of each of its files.
 * Its names also go to ripgrep on the command line, so a batch also ends
 * once they reach {@link GREP_BATCH_CHARS}, well inside the system's limit.
 */
const GREP_FIRST_BATCH = 256;
const GREP_MAX_BATCH = 2_048;
const GREP_BATCH_CHARS = 256 * 1024;

/**
 * The text ONE file holds for `grep`, read through its reader: the text
 * content for a text reader (none on NUL bytes / invalid UTF-8 — binary is not
 * searchable), the EXTRACTION for a document reader (marker line included, so
 * the `[slide N]`/`[sheet: …]`/`[page N]` lines are themselves searchable and
 * line numbers match what read_file returns), nothing for images.
 *
 * Throws whatever reading the file throws — the caller decides whether that is
 * a file to skip (a tree search) or an error to surface (a single-file grep).
 * `bytesOf` is where the file's bytes come from: the workspace filesystem for
 * a repository path, the tmp resolver for a tmp ref.
 */
async function searchableText(
  bytesOf: (path: string) => Promise<Buffer>,
  path: string,
  docs: DocGrepState,
): Promise<SearchableText> {
  const reader = docs.readers.readerFor(path);
  const bytes = await bytesOf(path);
  let content: string | null;
  if (reader instanceof DocumentReader) {
    // What the cache remembers is free — an extraction is searched, a failure
    // (a damaged file, or one that overran its budget within the hour) is
    // skipped without extracting it again. A cold document draws on the
    // per-call budget (see UNCACHED_DOCS_PER_GREP) — beyond it the search
    // skips the document and counts it.
    let res = await reader.cachedRead(bytes, path);
    if (res === undefined) {
      if (docs.uncachedBudget <= 0) {
        docs.skippedUncached++;
        return { kind: 'budget-skipped' };
      }
      docs.uncachedBudget--;
      res = await reader.read(bytes, path, docs.origin);
    }
    // A non-text outcome is a document that could not be read — nothing searchable.
    content = res.kind === 'text' ? res.text : null;
  } else {
    content = reader.greppableText ? await reader.greppableText(bytes, path) : null;
  }
  return content === null ? { kind: 'no-text' } : { kind: 'text', text: content };
}

/**
 * grep over the one text file `path`, by ripgrep from the folder holding it,
 * its lines pushed onto `out`, when it is a regular file; `null`, with
 * nothing searched, for anything else (a link, one that loops, a file gone
 * since), which is read as read_file reads it instead. A file that answers no
 * line has no text when ripgrep finds it binary: it holds a NUL, which
 * {@link holdsNul} looks for in the very file that was judged.
 */
async function grepTextFile(
  look: GrepLook,
  path: string,
  search: IPatternSearch,
  max: number,
  out: GrepMatch[],
): Promise<{ kind: 'searched' } | { kind: 'no-text' } | null> {
  const slash = path.lastIndexOf('/');
  const scope = await look.scope(slash < 0 ? '' : path.slice(0, slash));
  const name = path.slice(slash + 1);
  const judged = await look.regularFile(scope, name);
  if (judged === null) return null;
  const from = out.length;
  for await (const file of search.files(scope, { only: [name], maxLinesPerFile: max })) {
    for (const l of file.lines) out.push({ path, line: l.line, text: l.text.slice(0, GREP_LINE_CHARS) });
  }
  if (out.length > from) return { kind: 'searched' };
  const binary = await orNotFound(path, () => judged.holdsNul(search), 'Nothing to search');
  return binary ? { kind: 'no-text' } : { kind: 'searched' };
}

/**
 * How grep looks at the files ripgrep searches: on the disk, in the
 * checkout, or, for a draft with no checkout, in the repository
 * (`WorkspaceService.searchPlaceOf`), where no folder of the draft is.
 */
interface GrepLook {
  /** Where ripgrep searches the directory `root` (see {@link treeScope}). */
  scope(root: string): Promise<TreeScope>;
  /**
   * The regular file `name` in the scope's directory, links not followed,
   * with the read that looks for a NUL in that very file; null when no
   * regular file is there.
   */
  regularFile(scope: TreeScope, name: string): Promise<{ holdsNul(search: IPatternSearch): Promise<boolean> } | null>;
}

/** {@link GrepLook} at a checkout. */
function diskLook(fs: LocalFilesystem): GrepLook {
  return {
    scope: (root) => treeScope(fs, root),
    regularFile: async (scope, name) => {
      const absolute = join(scope.cwd, scope.root, name);
      const judged = await nodeFs.lstat(absolute).catch(() => null);
      if (judged === null || !judged.isFile()) return null;
      return { holdsNul: (search) => holdsNul(absolute, judged, search) };
    },
  };
}

/**
 * {@link GrepLook} at a draft with no checkout: a scope is a folder under the
 * draft's workspace folder by path (the search maps it onto the folders that
 * are on disk, `DraftSearch`), held inside the workspace with the links
 * the repository holds followed, as the disk's are for a checkout.
 */
function draftLook(fs: LocalFilesystem, place: DraftSearchPlace): GrepLook {
  return {
    scope: async (root) => {
      const absolute = fs.resolveAbsolutePath(root);
      const landed = absolute === undefined ? undefined : ((await place.read.realPath(absolute)) ?? absolute);
      const rel = landed === undefined ? '..' : relative(place.workspaceDir, landed);
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new ToolError(`"${displayPath(root)}" is outside the workspace.`, 403);
      }
      return { cwd: place.workspaceDir, root: rel === '' ? '.' : rel.split(sep).join('/') };
    },
    regularFile: async (scope, name) => {
      const absolute = join(scope.cwd, scope.root, name);
      const judged = await place.read.lstatOrNull(absolute);
      if (judged === null || !judged.isFile()) return null;
      return { holdsNul: (search) => search.charged(async () => (await place.read.readBytes(absolute)).includes(0)) };
    },
  };
}

/** Append the lines `hits` names (0-based indices into `text`'s lines) to `out`, as matches in `path`. */
function pushMatches(out: GrepMatch[], path: string, text: string, hits: readonly number[]): void {
  if (hits.length === 0) return;
  const lines = text.split('\n');
  for (const i of hits) out.push({ path, line: i + 1, text: lines[i]!.slice(0, GREP_LINE_CHARS) });
}

/**
 * What a grep's `path` actually names. The walk starts with `readdir`, which
 * fails on a file and on a path with nothing at it alike — both would end as a
 * silent empty result — so the search root is resolved FIRST and each case
 * gets its own honest answer.
 *
 * This helper never raises an error of its own. Only a DIRECTORY answer earns
 * the walk; everything else takes the single-file route, where the read gate
 * speaks first and the answer is then produced by the very `fs.readFile` that
 * `read_file` calls. That is what makes grep tell read_file's story for an odd
 * path by CONSTRUCTION rather than by coincidence.
 */
async function searchRootKind(
  fs: LocalFilesystem,
  path: string,
): Promise<'directory' | 'file' | 'missing'> {
  try {
    return (await fs.stat(path)).type === 'directory' ? 'directory' : 'file';
  } catch (err) {
    // "Nothing there" is the disk's own definition of absence: plain ENOENT,
    // and ENOTDIR for a path whose parent is an existing FILE
    // (`notes.md/deeper`) — nothing can live there either, so it earns the
    // same honest 404 rather than a raw failure. (Mastra's
    // FileNotFoundError carries these codes, as do raw Node errors.)
    if (isAbsence(err)) return 'missing';
    // Any OTHER stat failure — permissions, I/O, a symlink loop — is not
    // absence and is not this helper's to report. Calling it a file sends the
    // path down the ordinary single-file route: the gate answers 403 if the
    // caller may not read it, and otherwise the read itself fails exactly as
    // `read_file`'s does. Nothing is invented, and nothing extra is disclosed.
    return 'file';
  }
}

/**
 * Where ripgrep searches the directory `root`: from the workspace's canonical
 * directory, with the root's canonical path relative to it. The stat that
 * called `root` a directory already refused one outside the workspace; this
 * refuses it again where the search is started, so ripgrep, which follows the
 * root it is given, is never started on anything outside.
 */
async function treeScope(fs: LocalFilesystem, root: string): Promise<TreeScope> {
  const cwd = await nodeFs.realpath(fs.basePath);
  const absolute = fs.resolveAbsolutePath(root);
  const rel = absolute === undefined ? '..' : relative(cwd, await nodeFs.realpath(absolute));
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ToolError(`"${displayPath(root)}" is outside the workspace.`, 403);
  }
  return { cwd, root: rel === '' ? '.' : rel.split(sep).join('/') };
}

/**
 * grep over the directory `root`: the tree is listed, then searched in two
 * passes, and no file is opened before it is admitted.
 *
 * The listing opens no file. Admission is the ONE step a file passes before
 * either pass opens it: it is judged readable by the gate, and then — being a
 * file the search will read, as `read_file` reads one — it is told to the
 * read hook, which may refuse it, and with it the search. A file the caller
 * may not read is never opened and never told of (there is no read to tell):
 * what it holds can change neither the answer nor how long the search takes,
 * and so not whether it ends within its budget. Judging and telling are both
 * spent from that budget. A file that was not in the listing (it appeared
 * since) is never admitted, so never searched.
 *
 * The text pass is ripgrep's own: every file whose reader greps its bytes as
 * text (a TextReader) is searched by it, in path order, and read nowhere else.
 * It admits a batch at a time, before ripgrep opens any of it, so the hook
 * hears of each file of a batch whether or not a line of it is answered —
 * and, past the line that fills the cap, of the rest of that batch, which the
 * pass then never opens. Each file is answered as ripgrep finishes it, and
 * the pass stops at the `max`-th line.
 *
 * The document pass reads the files every other reader owns through that
 * reader, as `read_file` does — extractions under the per-call budget — and
 * has their text matched by the same engine. A document that sorts after the
 * text pass's last line cannot be among the first `max`, so it is not read.
 *
 * Answers what both found, unsorted: the caller merges, sorts and caps.
 */
async function grepTree(
  fs: LocalFilesystem,
  look: GrepLook,
  root: string,
  search: IPatternSearch,
  max: number,
  gate: ReadGate,
  notifyRead: (path: string) => Promise<void>,
  docs: DocGrepState,
): Promise<GrepMatch[]> {
  const scope = await look.scope(root);
  // A folder named with a trailing slash answers the paths it is spelled
  // with everywhere else (`a/b.md`, never `a//b.md`), so the guide's own
  // path and every verdict meet the one spelling.
  const base = root.replace(/\/+$/, '');
  const at = (p: string): string => (base === '' ? p : `${base}/${p}`);
  // ripgrep already stays out of `.git`; the folder's every other spelling,
  // and the folder placeholder, are left out as everywhere else.
  const shown = (p: string): boolean => !hasGitInternalsSegment(p) && !isFolderPlaceholder(p);
  // Which reader owns an extension is the registry's answer, asked of a name
  // carrying it; a TextReader greps the bytes themselves, which is ripgrep's
  // pass. Extensions any other reader owns are left out of it.
  const readerOf = (ext: string): FileReader => docs.readers.readerFor(`file${ext}`);
  const notRaw = docs.readers.ownedExtensions().filter((ext) => !(readerOf(ext) instanceof TextReader));
  const ownedBy = (p: string, exts: readonly string[]): boolean => {
    const lower = p.toLowerCase();
    return exts.some((ext) => lower.endsWith(ext));
  };
  const readerOwned = notRaw.filter((ext) => {
    const reader = readerOf(ext);
    return reader instanceof DocumentReader || reader.greppableText !== undefined;
  });
  const out: GrepMatch[] = [];
  // Admission (see above): the gate's verdict on `paths`, then the hook told
  // of each readable one in path order — a refusal ends the search here, as
  // it ends a `read_file`, before anything is opened. Spent from the budget.
  const admit = (paths: string[]): Promise<Set<string>> =>
    search.charged(async () => {
      const readable = await readableFiles(gate, paths);
      for (const p of paths) {
        if (readable.has(p)) await notifyRead(p);
      }
      return readable;
    });

  // Every file the walk covers, in path order. Only what is shown is ever
  // admitted, so what is admitted is what may be answered. A name holding a
  // control character is no file name to the platform — no tool reads or
  // writes one — so it is not searched either.
  const all = (await search.list(scope)).filter((p) => shown(at(p)) && !hasControlCharacter(p));
  const raw = all.filter((p) => !ownedBy(p, notRaw));
  // The text pass: a batch of files is admitted, then its admitted files, and
  // only they, are searched. A batch is admitted before ripgrep opens any of
  // it, and the pass stops at the `max`-th line, so the verdicts asked for are
  // those of the files the answer reached — few for a common word — and the
  // batches double so a rare one still walks the tree in a handful of runs.
  let size = GREP_FIRST_BATCH;
  for (let from = 0; from < raw.length && out.length < max; size = Math.min(size * 2, GREP_MAX_BATCH)) {
    const batch: string[] = [];
    for (let chars = 0; from < raw.length && batch.length < size && (batch.length === 0 || chars < GREP_BATCH_CHARS); from++) {
      batch.push(raw[from]!);
      chars += raw[from]!.length;
    }
    const readable = await admit(batch.map(at));
    const only = batch.filter((p) => readable.has(at(p)));
    for await (const file of search.files(scope, { only, maxLinesPerFile: max - out.length })) {
      const p = at(file.path);
      // Only what was admitted answers, whatever ripgrep printed.
      if (!readable.has(p)) continue;
      for (const l of file.lines.slice(0, max - out.length)) {
        out.push({ path: p, line: l.line, text: l.text.slice(0, GREP_LINE_CHARS) });
      }
      // Enough: leaving the loop kills ripgrep at the file that filled the cap.
      if (out.length >= max) break;
    }
  }

  const last = out.length >= max ? out[out.length - 1]!.path : undefined;
  const candidates = all
    .filter((p) => ownedBy(p, readerOwned))
    .map(at)
    .filter((p) => last === undefined || compareSearchPaths(p, last) <= 0);
  const readable = await admit(candidates);
  const texts: { path: string; text: string }[] = [];
  for (const p of candidates) {
    if (!readable.has(p)) continue;
    let found: SearchableText;
    try {
      found = await searchableText(fileBytes(fs), p, docs);
    } catch {
      // One document that cannot be read must not fail a search over the tree.
      continue;
    }
    if (found.kind === 'text') texts.push({ path: p, text: found.text });
  }
  const hits = await search.matchingLines(texts.map((t) => t.text));
  texts.forEach((t, i) => pushMatches(out, t.path, t.text, hits[i]!));
  return out;
}

/** One `allowed-tools` entry a saved SKILL.md names that no visible tool matches. */
export interface SkillSaveWarning {
  entry: string;
  message: string;
  suggestion?: string;
}

/** The save-time skill check the write tools consult — satisfied by the skills module's `AllowedToolsChecker`. */
export interface SkillSaveCheck {
  checkSave(userEmail: string, path: string, content: string): Promise<SkillSaveWarning[]>;
  /** The batch form: `result[i]` is for `files[i]`, and the catalog is read once. */
  checkSaves(userEmail: string, files: readonly { path: string; content: string }[]): Promise<SkillSaveWarning[][]>;
}

const SAVE_WARNINGS_OUTPUT: JsonSchema = {
  type: 'array',
  description:
    'Present only when the file is a SKILL.md whose `allowed-tools` names platform tools you cannot use: ' +
    'each `{ entry, message, suggestion? }`. The write still happened.',
  items: { type: 'object' },
};

/**
 * The batch form of {@link SAVE_WARNINGS_OUTPUT}. A batch may save several
 * skills at once, so each warning also carries the `path` it is about —
 * without it the caller cannot tell which SKILL.md a warning names.
 */
const BATCH_SAVE_WARNINGS_OUTPUT: JsonSchema = {
  type: 'array',
  description:
    'Present only when the batch wrote a SKILL.md whose `allowed-tools` names platform tools you cannot use: ' +
    'each `{ path, entry, message, suggestion? }`, where `path` is the written file the warning is about. ' +
    'The writes still happened.',
  items: { type: 'object' },
};

/**
 * The `sessionId` property inside a BUILT tool def's input schema, or
 * `undefined` for a tool that declares none. `toolDef` wraps the flat inputs
 * under `body` and copies the schema it is given, so a note registered after
 * the tools were built has to be written here rather than onto the shared
 * `SESSION_ID_INPUT` constant.
 */
export function sessionIdInputOf(def: { inputs?: unknown }): { description?: string } | undefined {
  const inputs = def.inputs as
    | { properties?: { body?: { properties?: Record<string, { description?: string }> } } }
    | undefined;
  return inputs?.properties?.body?.properties?.sessionId;
}

/**
 * A read of ONE workspace file, exactly as `read_file` performs it: the read
 * hook, the access gate, the not-found refusal and the per-extension reader,
 * in that order. Rejects with the same `ToolError`s `read_file` rejects with.
 *
 * `offset`/`limit` are deliberately NOT here: they are `read_file`'s own
 * arguments, not part of what reading a file means.
 *
 * `shownAs` is what the answer calls the file: the path the caller passed,
 * its space first. Left out, it is what the call's own space makes of `path`.
 */
export type ReadForTool = (
  branch: string,
  path: string,
  ctx: ToolContext,
  shownAs?: string,
) => Promise<ReadResult>;

/**
 * What the workspace tool registration hands back for another module to build
 * on, rather than re-deriving.
 *
 * One member today, and it is the only kind of thing that belongs here: a
 * behaviour the platform promises TWICE in the same words (`open_page`
 * answers "the way `read_file` does") and must therefore implement once.
 */
export interface WorkspaceToolsPorts {
  readForTool: ReadForTool;
}

/**
 * The paths among `paths` that `email` may NOT write on `branch`, judged
 * exactly as the lock gate judges them (`VersionControlService.acquireLock`):
 * on a protected branch only. Empty on a draft branch: changes there reach
 * a protected branch only through a change request.
 */
async function writeBlockedAtHead(
  accessControl: IAccessControl,
  kb: KbContext,
  branch: string,
  email: string,
  paths: string[],
): Promise<string[]> {
  if (!kb.isProtectedBranch(branch)) return [];
  const byRel = new Map<string, string>();
  for (const p of paths) {
    const rel = toKbRelative(p, kb.kbDirName);
    if (rel !== null) byRel.set(rel, p);
  }
  if (byRel.size === 0) return [];
  const verdicts = await accessControl.canWriteBatch(workspaceIdForBranch(branch), email, [...byRel.keys()]);
  return [...byRel].filter(([rel]) => verdicts.get(rel) !== true).map(([, p]) => p);
}

/**
 * The refusal the lock gate itself would raise for a path a preflight
 * already found unwritable: `unwritableRefusal`, the helper the lock calls,
 * asked about the branch's workspace and about the path relative to the
 * repository, as `writeBlockedAtHead` asked the write rule.
 *
 * Raised as that error rather than as a finished body on purpose: every
 * proposable tool's handler is wrapped in ONE mapping
 * (`rethrowAsWriteDenial`), which turns an access refusal into the
 * `write-denied` answer with whether and how to propose instead. Going
 * through it means a refusal the preflight found and a refusal the gate
 * found are the same answer in the same shape, and there is one place that
 * decides what that shape is.
 */
async function writeRefusalAtHead(
  accessControl: IAccessControl,
  kbDirName: string,
  branch: string,
  path: string,
  targetKind: 'file' | 'dir',
  /** The read-before-write gate, when the tools were given one, and the caller. */
  read: { changeGate?: IChangeReadGate; email: string },
): Promise<AccessDeniedError> {
  return unwritableRefusal(
    { accessControl, changeGate: read.changeGate },
    workspaceIdForBranch(branch),
    read.email,
    { wsPath: path, repoRelative: toKbRelative(path, kbDirName), kind: targetKind },
  );
}

/** Whether `err` is a refusal addressed to the caller (a 4xx), rather than something failing. */
const isCallerRefusal = (err: unknown): err is Error & { status: number } =>
  hasHttpStatus(err) && err.status >= 400 && err.status < 500;

/**
 * THE judge of an archive's entries (see `ArchiveEntryJudge`): the one the
 * agent `unzip` tool and the app's unzip route hand `unzipFile`, and the one
 * `apply_file_upload` asks about each path of an uploaded file. Of the archive
 * itself it answers whether the caller may read it, refused as `read_file`
 * refuses. Per entry it answers for:
 *
 *  - the path rules: inside the repository, never the git folder in any
 *    spelling, never the checkout's own name at the repository root;
 *  - the platform's rule files. A `.bevelignore`, at any depth, lands in the
 *    same commit as the files beside it, when the person may write it. When
 *    a rule file will not land, for any reason, nothing in the archive
 *    lands: files never arrive without the rules they came with. An
 *    `access.md` never lands, because the lock refuses it: it is skipped
 *    with that reason and the rest lands. A plugin's manifest (`plugin.json`)
 *    is content and lands like any file;
 *  - the write rule and read-before-write. A file's are the lock's own: the
 *    landing takes each file's lock, `acquireLock` asks them, and a refusal
 *    there comes back through `refusedAtLock`, so a gate the lock asks is
 *    never restated here. A directory entry takes no lock, so a folder's
 *    gates are asked before anything is written: the write rule at HEAD on a
 *    protected branch, then read-before-write for a folder.
 *
 * `also` is the caller's own checks of each entry (the agent's write hook and
 * its run's write policy), asked after the path rules;
 * what it throws is passed on as it is. A gate that fails rather than refuses
 * (anything but a 4xx), the archive's read, a folder's or a file's at its
 * lock, is logged, and the caller is told only that it could not be checked.
 */
export function archiveEntryJudge(
  gates: { accessControl: IAccessControl; kb: KbContext; changeGate?: IChangeReadGate },
  branch: string,
  email: string,
  also?: (wsPath: string) => void | Promise<void>,
): ArchiveEntryJudge {
  const { accessControl, kb, changeGate } = gates;
  /**
   * Whether an entry is a rule file (`.bevelignore`): when one
   * does not land, nothing lands. An entry whose name gives it no place is
   * judged by its last segment, which names a rule file at any depth.
   */
  const isRuleFile = (wsPath: string | null, entryName: string): boolean => isPlatformFile(wsPath ?? entryName, kb.layout);
  /** Asked when it fails rather than refuses: logged, and named to the caller as unchecked. */
  const unchecked = (what: string, wsPath: string, err: unknown): ToolError => {
    log.warn(`archive: checking ${printable(wsPath)} on ${printable(branch)} failed: ${printable(err instanceof Error ? err.message : String(err))}`);
    return new ToolError(what, 503);
  };
  return {
    archive: async (wsPath) => {
      try {
        await assertCanRead(
          { accessControl, kbDirName: kb.kbDirName, workspaceId: workspaceIdForBranch(branch), userEmail: email },
          wsPath,
        );
      } catch (err) {
        if (isCallerRefusal(err)) throw err;
        throw unchecked('Whether this archive may be read could not be checked, so nothing was extracted.', wsPath, err);
      }
    },
    destination: async (wsPath) => {
      // The folder the archive extracts into, as a folder: one inside a
      // folder the caller cannot read is refused whole.
      try {
        await changeGate?.assertMayChange(workspaceIdForBranch(branch), email, wsPath, 'dir');
      } catch (err) {
        if (isCallerRefusal(err)) throw err;
        throw unchecked('Whether this folder may be extracted into could not be checked, so nothing was extracted.', wsPath, err);
      }
    },
    entry: async (wsPath, kind) => {
      // An entry that would land beside the repository is skipped with the
      // corrected-path reason, like any other refused entry.
      assertInsideRepo(wsPath, kb.kbDirName);
      assertNoGitInternalsSegment(wsPath);
      assertRepoRootNameFree(wsPath, kb.kbDirName, kb.layout.pluginsDir);
      await also?.(wsPath);
      if (kind === 'file') return;
      try {
        if ((await writeBlockedAtHead(accessControl, kb, branch, email, [wsPath])).length > 0) {
          throw await writeRefusalAtHead(accessControl, kb.kbDirName, branch, wsPath, 'dir', { changeGate, email });
        }
        await changeGate?.assertMayChange(workspaceIdForBranch(branch), email, wsPath, 'dir');
      } catch (err) {
        if (isCallerRefusal(err)) throw err;
        throw unchecked('Whether this folder may be created could not be checked, so it was not extracted.', wsPath, err);
      }
    },
    refusedAtLock: (wsPath, err) => {
      // The gate's refusal of this path: its own, and the entry's reason.
      // The lock's refusal of an `access.md` is that entry's reason too.
      if (err instanceof AccessDeniedError || err instanceof AccessFileNotEditedError) return;
      // Any other refusal is the lock service's answer about the whole batch
      // (the branch is being deleted, a race to retry).
      if (isCallerRefusal(err)) throw err;
      throw unchecked('Whether these files may be written could not be checked, so nothing was landed.', wsPath, err);
    },
    skipped: (wsPath, entryName, why) => {
      if (!isRuleFile(wsPath, entryName)) return null;
      const at = wsPath ?? entryName;
      const reason = (why instanceof Error ? why.message : String(why)).replace(/\.\s*$/, '');
      return new ArchiveRefusedError(
        at,
        `"${displayPath(at)}" could not land: ${reason}. An archive's rule files land with its files or not at all, ` +
          'so nothing in it was landed.',
        isCallerRefusal(why) ? why.status : 422,
      );
    },
  };
}

/**
 * Workspace domain tools: the file primitives (replacing Mastra's auto-injected
 * Workspace tools) + unzip. Most just re-expose the SAME `LocalFilesystem`
 * methods Mastra's tools call (via `ctx.getFilesystem(a.branch as string)`), so behaviour is
 * identical and write-side ops still flow through the lock/commit pipeline.
 * `edit_file` and `grep` are tool-level (no filesystem method), so they're
 * implemented here. There is no shell tool: an agent never composes a command
 * line, and every git operation it needs is a platform tool with fixed
 * arguments.
 */
export function registerWorkspaceTools(
  registry: IToolRegistry,
  router: Router,
  toolAuth: RequestHandler,
  toolHandler: ToolHandlerFactory,
  docExtract: DocExtractService,
  accessControl: IAccessControl,
  kb: KbContext,
  agentAccessGate: AgentAccessGate,
  writePolicy: IRoutineWritePolicy,
  sessionSink: ISessionSink,
  /**
   * Save-time skill check (see `AllowedToolsChecker`): a write to a SKILL.md
   * returns `warnings` for `allowed-tools` entries naming no visible tool.
   * Advisory only — it never refuses the write.
   */
  skillSaveCheck?: SkillSaveCheck,
  /**
   * Read-before-write, for the `write-denied` answer's "may you propose this
   * instead?" — the same verdict the lock applies on the draft the proposal
   * would be made on. Optional so tool harnesses need not wire it; the read
   * verdict alone then decides, which differs only at a root.
   */
  changeGate?: IChangeReadGate,
  /**
   * The upload-token store behind `request_file_upload` / `apply_file_upload`
   * — the route an agent lands bytes by, without their content passing
   * through the model. Optional for the same reason the two above are: a tool
   * harness that is about the file primitives need not stand one up. Every
   * real composition wires it (`create-core-server.ts`), and without it the
   * two tools are not mounted at all rather than mounted and broken.
   */
  uploads?: AgentUploadStore,
  /**
   * The download-link store behind `request_file_download` — the way an agent
   * takes files OUT without their content passing through the model. Optional
   * for the harnesses about the file primitives; without it the tool is not
   * mounted.
   */
  downloads?: IAgentDownloadStore,
  /**
   * The starter pack the knowledge base was filled from, if any (see
   * `modules/onboarding`): its untouched pages do not end the `firstRun`
   * note, and the note names the pages it suggests. Optional; without it the
   * note reads the knowledge folder alone.
   */
  starterPacks?: FirstRunStarterSource,
  /**
   * The one tree walk (see `shared/fs.contract.ts`), for the `firstRun`
   * note's look at the knowledge folder. Optional for the harnesses about the
   * file primitives; without it `start_session` answers
   * `{ sessionId, defaultBranch, connectedAs }` and never `firstRun`.
   */
  disk?: ITreeWalker,
  /**
   * What runs a caller's `grep` pattern off the request thread, under a
   * budget (see `pattern-matcher.contract.ts`). Owned by the composition
   * root, which closes it with the graph. Optional for the harnesses about the
   * other file primitives; without it `grep` is not mounted.
   */
  patternMatcher?: IPatternMatcher,
  /**
   * The spaces of the deployment (see `modules/spaces`). A path names its
   * space first (`<kbDirName>/<Space>/…`), and a space may live in a
   * repository of its own: with this, every tool turns such a path into the
   * branch and path of that repository before its handler runs, and the paths
   * it answers back into space paths. Optional for the harnesses about the
   * file primitives; without it a path is a path of the first repository.
   */
  spaces?: Pick<ISpaceDirectory, 'resolve' | 'spacePathOf' | 'spaces'>,
  /**
   * The kinds of node that are in no space and are addressed
   * `<kbDirName>/Nodes/<Kind>/<id>` (a role, a group: see
   * `nodes/node-addresses.ts`). With this, the file tools read and write
   * such a node (`node-address-tools.ts`). Optional for the harnesses about
   * the file primitives; without it `Nodes` is a path like any other.
   */
  nodeKinds?: AddressableKinds,
  /**
   * What `get_access` and `set_access` run (`access/access.tools.ts`).
   * Optional for the harnesses about the file primitives; without it the two
   * tools are not mounted.
   */
  accessTools?: ReturnType<typeof createAccessTools>,
  /**
   * The files of the spaces kept in the database only: personal spaces
   * (`modules/space-files`). With this and `spaces`, the file tools read and
   * write such a space (`database-space-tools.ts`). Optional for the
   * harnesses about the file primitives.
   */
  spaceFiles?: SpaceFiles,
): WorkspaceToolsPorts {
  const { kbDirName } = kb;
  /**
   * The one extension→reader registry every read-shaped decision routes
   * through: read_file dispatches on it, grep asks it for searchable text,
   * and the write-refusal consults its `textEditable`. Built once per mount
   * around the shared extraction cache.
   */
  const readers = createFileReaderRegistry(docExtract);

  /** `{ warnings }` when a saved skill names tools nobody can resolve, else `{}` — spread into a write's result. */
  const saveWarnings = async (
    ctx: ToolContext,
    path: string,
    content: string,
  ): Promise<{ warnings?: SkillSaveWarning[] }> => {
    if (!skillSaveCheck) return {};
    const warnings = await skillSaveCheck.checkSave(ctx.user.email, path, content);
    return warnings.length > 0 ? { warnings } : {};
  };

  /** Build the per-call read gate from the tool's branch input + caller identity. */
  const readGateFor = (branch: string, ctx: ToolContext): ReadGate => ({
    accessControl,
    kbDirName,
    workspaceId: workspaceIdForBranch(branch),
    userEmail: ctx.user.email,
  });

  /**
   * A listing of the root: the spaces, as folders, and nothing else. Every
   * file is in a space, so what a repository holds beside its spaces'
   * folders is not listed. The spaces the caller may read, as any folder;
   * `Nodes/` is added by what follows this. On any branch: a space is listed
   * whichever branch the call names.
   */
  const spacesAtRoot = async <T,>(result: T, named: Record<string, unknown>, ctx: ToolContext): Promise<T> => {
    const listing = result as { entries?: Array<{ name: string }> } | null;
    if (!spaces || !listing || !Array.isArray(listing.entries) || named.path !== kbDirName) return result;
    const entries: Array<{ name: string; type: 'directory'; canWrite: boolean }> = [];
    for (const space of spaces.spaces()) {
      const branch = space.repositoryKey === null ? databaseSpaceRef(space.id) : kb.defaultBranchOfRepository(space.repositoryKey);
      if (!branch) continue;
      const workspaceId = workspaceIdForBranch(branch);
      // A space that cannot be judged (its repository is not on this disk yet) is left out, not guessed at.
      if (!(await accessControl.canRead(workspaceId, ctx.user.email, space.folder).catch(() => false))) continue;
      const inside = space.folder ? `${space.folder}/.gitkeep` : '.gitkeep';
      entries.push({
        name: space.name,
        type: 'directory',
        canWrite: await accessControl.canWrite(workspaceId, ctx.user.email, inside).catch(() => false),
      });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return { ...listing, entries } as T;
  };

  /** A repo-relative path in the workspace-relative form every tool speaks. */
  const toWs =(rel: string): string => (rel ? `${kbDirName}/${rel}` : kbDirName);

  /**
   * `canWrite` for workspace paths, as `list_files` and `read_file` report it:
   * whether the caller may commit a change there directly on the DEFAULT
   * branch, whichever branch the call read — one batch per call (see
   * `defaultBranchWriteVerdicts`). The repository folder itself is judged as
   * the repository root; a path outside the repository never lands on the
   * default branch, so it is `false`.
   */
  const canWriteAt = async (ctx: ToolContext, wsPaths: string[], branch: string): Promise<Map<string, boolean>> => {
    const relOf = (p: string): string | null => {
      const norm = p.replace(/^\/+/, '').replace(/\/+$/, '');
      return norm === kbDirName ? '' : toKbRelative(norm, kbDirName);
    };
    const rels = wsPaths.map(relOf);
    const verdicts = await defaultBranchWriteVerdicts(
      // The default branch of the repository the read branch is in: where its change would land.
      { accessControl, defaultWorkspaceId: () => workspaceIdForBranch(kb.defaultBranchOf(branch) || kb.landingBranch) },
      ctx,
      rels.filter((r): r is string => r !== null),
    );
    return new Map(wsPaths.map((p, i) => [p, rels[i] !== null && verdicts.get(rels[i]!) === true]));
  };
  const sourceToWs = (s: AccessDecisionSource | null) => (s ? { ...s, path: toWs(s.path) } : null);

  /**
   * What `file_stat` adds to its `access` verdicts when asked to explain them:
   * `why` each verdict holds, from the resolver the gates use, and — only for
   * someone who may change the path's access rules, the same gate the Manage
   * access dialog's grant route applies — the roster that dialog lists.
   */
  const explainAccessAt = async (branch: string, ctx: ToolContext, p: string, kind: AccessTargetKind) => {
    const norm = p.replace(/^\/+/, '').replace(/\/+$/, '');
    const rel = norm === kbDirName ? '' : toKbRelative(norm, kbDirName);
    if (rel === null) {
      return { why: null, roster: null, rosterReason: `"${p}" is outside the \`${kbDirName}/\` repository, so no access rules apply to it.` };
    }
    if (!accessControl.explainAccess) throw new ToolError('Access explanation is not available on this server.', 501);
    const workspaceId = workspaceIdForBranch(branch);
    const email = ctx.user.email;
    const explained = await accessControl.explainAccess(workspaceId, email, kind, rel);
    const why = Object.fromEntries(
      Object.entries(explained).map(([verb, { source, via, principal }]) => [verb, { source: sourceToWs(source), via, principal }]),
    );
    if (!(await accessControl.canWrite(workspaceId, email, rel)) && !(await accessControl.isAdmin(email))) {
      return {
        why,
        roster: null,
        rosterReason: `You cannot change who has access here (no write on ${toWs(rel)}), so only your own access is shown.`,
      };
    }
    const roster = accessRoster(await resolveAccessView(accessControl, workspaceId, rel, email, kind), kind, rel);
    const rosterWs = Object.fromEntries(
      Object.entries(roster).map(([verb, entries]) => [
        verb,
        entries.map((e) => ({ ...e, sources: e.sources.map((s) => ({ ...s, path: toWs(s.path) })) })),
      ]),
    );
    return { why, roster: rosterWs };
  };

  /**
   * Refuse a file tool call that names the repository's git folder, in any
   * input, before any gate, lock or read runs (see `shared/git-internals.ts`).
   * Every spelling first, then the resolved form against the branch's
   * workspace, so a link into the folder is refused the same way. The resolved
   * check only runs on a branch that is already cloned: bootstrapping a clone
   * here would happen before the handler's access and agent-access gates. A branch
   * not cloned yet (or that does not resolve) is left to the handler; the
   * filesystem refuses again underneath regardless.
   */
  const toolPathArgs = (args: Record<string, unknown>): string[] => {
    const paths: string[] = [];
    for (const key of ['path', 'src', 'dest', 'destination'] as const) {
      if (typeof args[key] === 'string') paths.push(args[key]);
    }
    if (Array.isArray(args.files)) {
      for (const f of args.files as unknown[]) {
        const fp = f && typeof f === 'object' ? (f as Record<string, unknown>).path : undefined;
        if (typeof fp === 'string') paths.push(fp);
      }
    }
    return paths;
  };

  /**
   * The branch's workspace root, to judge a spelling against what is on disk
   * — or null when there is nothing to judge it against yet. Only a branch
   * ALREADY cloned is used: bootstrapping one here would clone before the
   * handler's access and agent-access gates have had their say.
   */
  const gitCheckRootFor = async (args: Record<string, unknown>, ctx: ToolContext): Promise<string | null> => {
    if (typeof args.branch !== 'string' || args.branch === '') return null;
    try {
      if (!(await ctx.workspaceService.hasBootstrappedWorkspace(workspaceIdForBranch(args.branch)))) return null;
      const fs = await ctx.getFilesystem(args.branch);
      return fs instanceof GitGuardedFilesystem ? fs.basePath : null;
    } catch {
      return null;
    }
  };

  /**
   * The WHOLE rule — the spelling and where it lands, links resolved — over
   * the caller's own arguments, before any gate, lock or read.
   *
   * Run before `normalizePathArgs`, which refuses a `..` segment, a `.`
   * segment, a backslash and an absolute path as PATHS: a 400 that quotes the
   * spelling back and names a corrected one. That answer used to arrive first
   * for five families of spelling, so `knowledge-base/Notes/../.git/config`
   * was told which path it meant instead of being refused. Running only the
   * LEXICAL half here fixed those and left the same hole one step along: a
   * link into the folder (`Notes/../gitlink/config`) has no `.git` to read in
   * its spelling, so it took the path rule's answer too. Both halves therefore
   * read the caller's spelling before anything may rewrite or refuse it.
   *
   * Nothing under the folder was reachable through any of it — the filesystem
   * refuses again underneath — but which rule answers is not the caller's to
   * choose by how they spell the path.
   */
  const assertToolPathsNotGitInternals = async (args: Record<string, unknown>, ctx: ToolContext): Promise<void> => {
    const paths = toolPathArgs(args);
    for (const p of paths) assertNoGitInternalsSegment(p);
    // A tmp ref belongs to the folder beside the checkout: it is not judged
    // against the checkout's git folder.
    const onDisk = paths.filter((p) => !isTmpRef(p));
    if (onDisk.length === 0) return;
    const root = await gitCheckRootFor(args, ctx);
    if (root === null) return;
    for (const p of onDisk) await assertNotGitInternals(root, p);
  };

  // ── preflight for moves and deletes ─────────────────────────────────────
  // What an agent is told before (and instead of) a destructive operation:
  // whether the item is the platform's own, what the caller may do with it,
  // how much a folder takes with it, and — for a move — whether the caller's
  // access changes on the way. The same verdicts gate the execution, so a
  // dry run and the real call never disagree.

  /** The caller's verdicts on a KB path. A path outside the repository carries no rules. */
  const accessAt = async (branch: string, ctx: ToolContext, path: string): Promise<AccessVerbs> => {
    // The repository folder itself has rules when it is the top of a space: a whole repository, or a personal space.
    const topOfSpace = path === kbDirName && (ctx.spacePaths?.outward(path) ?? path) !== path;
    const rel = topOfSpace ? '' : toKbRelative(path, kbDirName);
    if (rel === null) return { read: true, write: true, download: true, owner: false };
    const wid = workspaceIdForBranch(branch);
    const email = ctx.user.email;
    const [read, write, download, owner] = await Promise.all([
      accessControl.canRead(wid, email, rel),
      accessControl.canWrite(wid, email, rel),
      accessControl.canDownload(wid, email, rel),
      accessControl.canOwner(wid, email, rel),
    ]);
    return { read, write, download, owner };
  };

  /** Whether any one of the caller's four verdicts differs between the two sides of a preview. */
  const verbsDiffer = (before: AccessVerbs, after: AccessVerbs): boolean =>
    (Object.keys(before) as (keyof AccessVerbs)[]).some((v) => before[v] !== after[v]);

  /**
   * Why `copy_file` will not take a folder. One sentence, said by the dry
   * run and by the call itself, so the preflight and the execution never
   * disagree — the rule this whole section is built on.
   */
  const folderCopyRefusal = (src: string): string =>
    `"${src}" is a folder; copy_file copies one file. Copy its files one by one, or move the folder with move_file.`;

  /**
   * The caller's verdicts at `dest` as they will be once `src` has been
   * moved (or, with `sourceRemains`, copied) there — the `after` half of a
   * move's or copy's preview.
   *
   * `accessAt(dest)` is the wrong answer to that question for a folder: the
   * destination has neither the folder nor the rules that go with it, so it
   * describes the destination's PARENT. A rename of a folder whose own rules
   * name the caller owner therefore warned about losing owner access the
   * move was about to hand straight back, and a warning that is wrong is a
   * warning people learn to click through.
   *
   * Preview only, like everything else in this section: it answers what the
   * caller WILL have, never whether they may do it. The write verdicts that
   * gate the move are `writeBlocked` and the lock gate, both of which read
   * the tree as it is.
   *
   * `sourceContent` is the text of a source that is no repository path (a
   * tmp ref): it carries rules in exactly as a repository file would, so it
   * is previewed through the same relocation reading, never as "nothing
   * travels".
   */
  const accessAfter = async (
    branch: string,
    ctx: ToolContext,
    src: string,
    dest: string,
    opts?: { sourceRemains?: boolean; sourceContent?: string },
  ): Promise<AccessVerbs> => {
    const from = opts?.sourceContent !== undefined ? src : toKbRelative(src, kbDirName);
    const to = toKbRelative(dest, kbDirName);
    // Outside the repository there are no rules to carry, and none to land
    // among — the same answer `accessAt` gives for such a path.
    if (from === null || to === null) return accessAt(branch, ctx, dest);
    return accessControl.previewAccessAfterRelocation(
      workspaceIdForBranch(branch),
      ctx.user.email,
      from,
      to,
      opts,
    );
  };

  /**
   * The text a tmp source carries into the repository, for the preview only:
   * read as a repository source is read there — a file that cannot be read
   * carries no rules — so the preview never answers before the write
   * verdict. Whether the file is there at all is `statTmpFile`'s to say.
   */
  const tmpSourceText = (ctx: ToolContext, ref: string): Promise<string> =>
    ctx.workspaceService
      .readTmpFile(ctx.user.id, ref)
      .then((bytes) => bytes.toString('utf-8'))
      .catch(() => '');

  /**
   * What `copy_file`'s dry run answers: the same impact shape `move_file`
   * previews, over a copy's own rules.
   *
   * A copy LEAVES the source where it is, so the rules it carries are
   * duplicated rather than relocated (`sourceRemains`) — otherwise the two
   * previews ask the same question. The order of the refusals is `copy_file`'s
   * own and is load-bearing: the write verdict on the destination outranks
   * "that name is taken", because a caller who may not write a folder must
   * not learn what is in it from a refusal.
   *
   * A folder source is reported as the refusal it is. `copy_file` copies one
   * file; the preview says so rather than promising a copy that would fail,
   * and still answers `access.after` for the folder it was asked about.
   *
   * NOTHING is probed on disk until the write verdict on the destination has
   * been taken — not the destination, and not the source either, which is the
   * order the call itself keeps at length: a caller who may not write there
   * gets the same refusal whether the source is a file, a folder, or missing
   * altogether. Probing the source first put a 404 in front of that 403 and
   * handed a denied caller the source's kind and its file count. So a refused
   * preview answers `allowed: false` with the sentence and no `kind` or
   * `descendants`: those are the half of the impact the caller has to have
   * earned. The two `access` sides are the caller's own four verbs and tell
   * them nothing they could not ask `file_stat` for. Past the write verdict, a
   * source the caller may not read is refused ({@link assertCopySourceReadable})
   * before its kind or its files are looked at.
   */
  const copyImpact = async (branch: string, ctx: ToolContext, src: string, dest: string) => {
    const fromTmp = isTmpRef(src);
    // The write verdict FIRST, and alone: a staged file's bytes are read only
    // for a caller who may write the destination. A denied preview carries
    // no rules from the source ('' — what an unreadable source carries), so
    // its `access.after` is the destination's own rules for the caller.
    const blocked = await writeBlocked(branch, ctx, [dest]);
    const sourceContent = fromTmp ? (blocked.length > 0 ? '' : await tmpSourceText(ctx, src)) : undefined;
    const [before, after] = await Promise.all([
      fromTmp ? TMP_ACCESS : accessAt(branch, ctx, src),
      accessAfter(branch, ctx, src, dest, { sourceRemains: true, sourceContent }),
    ]);
    const access = { before, after };
    const accessChanges = verbsDiffer(before, after);
    if (blocked.length > 0) {
      return {
        src,
        dest,
        access,
        accessChanges,
        allowed: false,
        reason: `You may not write "${dest}", so the copy cannot run.`,
        dryRun: true,
        copied: false,
      };
    }
    await assertCopySourceReadable(branch, ctx, src);
    const fs = await ctx.getFilesystem(branch);
    // A tmp ref names one file by rule: resolving it is the whole look, and
    // a folder or nothing there is refused by the resolver itself.
    const kind = fromTmp
      ? (await orNotFound(src, () => ctx.workspaceService.statTmpFile(ctx.user.id, src), 'Nothing to copy'), 'file' as const)
      : await kindOf(fs, src);
    if (kind === null) throw notFound(src, 'Nothing to copy');
    const srcFiles = kind === 'folder' ? (await filesUnder(fs, src)).files : [src];
    const occupiedBy = await existingAt(await workspaceRoot(branch, ctx), dest);
    const reason = occupiedBy !== null
      ? entryExistsMessage(occupiedBy, dest)
      : kind === 'folder'
        ? folderCopyRefusal(src)
        : undefined;
    return {
      src,
      dest,
      kind,
      // The placeholder travels with its folder, but it is never content —
      // counted as `move_file` counts it.
      descendants: srcFiles.filter((f) => !isFolderPlaceholder(f)).length,
      access,
      accessChanges,
      allowed: reason === undefined,
      ...(reason !== undefined ? { reason } : {}),
      dryRun: true,
      copied: false,
    };
  };

  /**
   * `copy_file`'s source must be readable to the caller, refused as
   * `read_file` refuses it and as `move_file` refuses its own source: a copy
   * carries the source's bytes to a place the caller may read. The read hook
   * is asked first, as `read_file` asks it. A staged file (`__tmp__/`) is the
   * caller's own, not a file of the knowledge base, and is not asked. Asked
   * once the write verdict on the destination has let the copy go on, in the
   * order `copy_file` keeps (see `copyImpact`).
   */
  const assertCopySourceReadable = async (branch: string, ctx: ToolContext, src: string): Promise<void> => {
    if (isTmpRef(src)) return;
    await notifyAgentRead(agentAccessGate, ctx, branch, src);
    await assertCanRead(readGateFor(branch, ctx), src);
  };

  /**
   * `copy_file` out of the workspace's tmp folder: the bytes the ref names
   * (through the one tmp resolver), landed at `dest` by the ordinary write —
   * the lock, the pre-disk validation, the creator's read grant for a new
   * folder and the commit every write to the repository takes — and
   * exclusively, so a name taken since the handler's look is refused with
   * the same sentence rather than replaced. From then on the copy is a
   * repository file like any other; the staged file is left where it was.
   *
   * A missing source is the ordinary 404 naming the ref, asked only after
   * the write verdict (as for any copy); an absence met while landing is the
   * destination's.
   */
  const copyFromTmp = async (fs: LocalFilesystem, branch: string, ctx: ToolContext, src: string, dest: string): Promise<void> => {
    const bytes = await orNotFound(
      src,
      () => ctx.workspaceService.readTmpFile(ctx.user.id, src),
      'Nothing to copy',
    );
    try {
      // Exclusive, under the destination's lock: a name taken since the look
      // is refused there as `DestinationTakenError` — releasing the lock
      // untouched, so the winner's queued file stays — and answered as a
      // repository copy's lost race is (`asEntryExists`).
      await asEntryExists(() => fs.writeFile(dest, bytes, { overwrite: false }));
    } catch (err) {
      if (err instanceof ToolError) throw err;
      const occupiedBy = await existingAt(await workspaceRoot(branch, ctx), dest);
      if (occupiedBy !== null) throw new ToolError(entryExistsMessage(occupiedBy, dest), 409);
      if (isAbsence(err)) throw notFound(dest, 'Nowhere to copy to');
      throw err;
    }
  };

  /** {@link writeBlockedAtHead} for the caller. */
  const writeBlocked = (branch: string, ctx: ToolContext, paths: string[]): Promise<string[]> =>
    writeBlockedAtHead(accessControl, kb, branch, ctx.user.email, paths);

  /** {@link writeRefusalAtHead} for the caller. */
  const writeRefusal = (
    branch: string,
    ctx: ToolContext,
    path: string,
    /** What `path` is — a folder the move or delete was judged on, or a file. See `AccessDeniedDetails.targetKind`. */
    targetKind: 'file' | 'dir' = 'file',
  ): Promise<AccessDeniedError> =>
    writeRefusalAtHead(accessControl, kbDirName, branch, path, targetKind, { changeGate, email: ctx.user.email });

  /**
   * The branch's filesystem as the batch it lands a set of files through:
   * `LockingFilesystem.writeFiles`, every path's lock and then one commit. A
   * write tool (`write: true`) is refused to a read-scoped caller before its
   * handler runs, so the filesystem a write tool's handler gets is always the
   * locking one; this is the one place that says so.
   */
  const batchLandingOf = async (ctx: ToolContext, branch: string): Promise<Pick<LockingFilesystem, 'writeFiles'>> =>
    (await ctx.getFilesystem(branch)) as unknown as LockingFilesystem;

  /**
   * {@link archiveEntryJudge} for an agent's call: each entry is also judged
   * as a write of its own by the run's write policy and the deployment's write
   * hook, so an archive is no way around either (a restricted run cannot
   * extract a `.md` into the graph).
   */
  const agentArchiveJudge = (ctx: ToolContext, branch: string): ArchiveEntryJudge =>
    archiveEntryJudge({ accessControl, kb, changeGate }, branch, ctx.user.email, async (wsPath) => {
      writePolicy.assertPathWritable(ctx.sessionId, wsPath);
      await assertAgentWriteAllowed(agentAccessGate, ctx, branch, wsPath);
    });

  /** Whether a workspace-relative path is, or lies inside, a repository's `.git` metadata. */
  const isGitMetadata = (path: string): boolean => path.split('/').includes('.git');

  /**
   * Why the item at `path` is the platform's own and may not be moved or
   * deleted — a platform file, the root or a reserved root folder, or git
   * metadata — or undefined when it is content. Judged on `path`'s on-disk
   * spelling (see `onDiskSpelling`), so an alternate casing on a
   * case-insensitive disk is judged as the item it opens.
   */
  const managedReason = (path: string, kind: 'file' | 'folder', branch: string): string | undefined => {
    const norm = path.replace(/^\.?\/+/, '').replace(/\/+$/, '');
    if (isGitMetadata(norm)) return `"${norm}" is git metadata and cannot be moved or deleted.`;
    if (kind === 'file') {
      if (isAccessFile(norm)) return ACCESS_FILE_REFUSAL;
      const rel = toKbRelative(norm, kbDirName);
      return rel !== null && isPlatformFile(rel, kb.layout) ? platformFileRefusal(rel) : undefined;
    }
    if (norm === '' || norm === kbDirName) return platformFolderRefusal('');
    const rel = toKbRelative(norm, kbDirName);
    return rel !== null && kb.isPlatformFolder(branch, rel) ? platformFolderRefusal(rel) : undefined;
  };

  /**
   * Why `delete_file` may not delete the FILE at `path` whoever asks, or
   * undefined when the caller's write access decides. Git metadata and an
   * `access.md` are refused as a move of them is. Any other platform file is
   * refused with a sentence about deleting. Judged on the on-disk spelling,
   * as `managedReason` is.
   */
  const fileDeleteRefusal = (path: string): string | undefined => {
    const norm = path.replace(/^\.?\/+/, '').replace(/\/+$/, '');
    if (isGitMetadata(norm) || isAccessFile(norm)) return managedReason(norm, 'file', '');
    const rel = toKbRelative(norm, kbDirName);
    if (rel === null || !isPlatformFile(rel, kb.layout)) return undefined;
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    return `${name} is a platform file and cannot be deleted through the agent tools.`;
  };

  /**
   * Where `branch`'s workspace is looked at by the moves and deletes: its
   * folder (`root`), and, for a draft with no checkout, its files (its commit
   * with its saves), read in place of the disk, with no checkout made. So is
   * a space kept in the database, whose files are its nodes. A branch with a
   * checkout is looked at on disk, the checkout made if it is missing, as
   * before.
   */
  const workspaceRoot = async (branch: string, ctx: ToolContext): Promise<ToolPlace> => {
    const workspaceId = workspaceIdForBranch(branch);
    const place = await ctx.workspaceService.readPlaceOf(workspaceId);
    const nodes = databaseSpaceIdOf(branch) === null ? null : ctx.workspaceService.defaultBranchFiles(workspaceId, place.repoDir);
    return { root: pathDirname(place.repoDir), files: place.store?.files ?? null, nodes };
  };

  /** What is at `rel` (workspace-relative) of `place`, links not followed; null when nothing is. */
  const lstatAt = async (place: ToolPlace, rel: string): Promise<EntryStat | null> => {
    const files = place.files ?? place.nodes;
    if (files) return files.lstatOrNull(join(place.root, rel));
    try {
      return await nodeFs.lstat(join(place.root, rel));
    } catch (err) {
      if (isAbsence(err)) return null;
      throw err;
    }
  };

  /**
   * The filesystem a tool that only reads `branch` reads it through: a branch
   * with no checkout from the repository, with none made (`getReadFilesystem`);
   * any other through its checkout, as the writers do.
   */
  const readFilesystem = (ctx: ToolContext, branch: string): Promise<LocalFilesystem> =>
    ctx.getReadFilesystem ? ctx.getReadFilesystem(branch) : ctx.getFilesystem(branch);

  /**
   * `path` spelled as it is on disk: each segment that is not there verbatim
   * but matches exactly one entry case-insensitively takes that entry's name.
   * On a case-sensitive disk an existing path comes back unchanged; on a
   * case-insensitive one `knowledge-base/skills` comes back as the
   * `knowledge-base/Skills` it opens, so the platform checks see the real item.
   */
  const onDiskSpelling = async ({ root, files }: ToolPlace, path: string): Promise<string> => {
    const segments = path.replace(/^\.?\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean);
    // A draft's files are named as git names them: one spelling, as given.
    if (files) return segments.join('/');
    const out: string[] = [];
    for (const segment of segments) {
      let names: string[];
      try {
        names = await nodeFs.readdir(join(root, ...out));
      } catch {
        return [...out, ...segments.slice(out.length)].join('/');
      }
      if (!names.includes(segment)) {
        const matches = names.filter((n) => n.toLowerCase() === segment.toLowerCase());
        out.push(matches.length === 1 ? matches[0] : segment);
      } else {
        out.push(segment);
      }
    }
    return out.join('/');
  };

  /**
   * Refuse a path with a `.` or `..` segment or a backslash. Moves and deletes
   * judge the path as written — its access rules, its platform status, its
   * links — so it must be the path of the item that is changed:
   * `knowledge-base/Public/../Locked/x.md` would be judged under `Public/`
   * while removing `Locked/x.md`, or leave the clone altogether.
   */
  const assertPlainPath = (path: string): void => {
    const segments = path.replace(/^\.?\/+/, '').replace(/\/+$/, '').split('/');
    if (path.includes('\\') || segments.some((seg) => seg === '.' || seg === '..')) {
      throw new ToolError(`"${path}" may not contain "." or ".." segments or backslashes; name the item by its own path.`, 400);
    }
  };

  /**
   * The first part of `path` inside the repository that is a symbolic link —
   * the last part too, unless `allowLast` — or undefined. Never follows one.
   * The workspace root and the clone folder itself are the operator's and are
   * not judged.
   */
  const symlinkOnPath = async (place: ToolPlace, path: string, allowLast = false): Promise<string | undefined> => {
    const segments = path.replace(/^\.?\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean);
    if (segments[0] !== kbDirName) return undefined;
    const last = allowLast ? segments.length - 1 : segments.length;
    for (let i = 2; i <= last; i++) {
      const prefix = segments.slice(0, i).join('/');
      const entry = await lstatAt(place, prefix);
      if (entry === null) return undefined;
      if (entry.isSymbolicLink()) return prefix;
    }
    return undefined;
  };

  /**
   * Refuse `path` when it is not plain (see `assertPlainPath`) or any part of
   * it inside the repository is a symbolic link — the last part too, unless
   * `allowLast` (a link removed on its own is just the link). A link on the way
   * would carry the write somewhere else — beside the clone, where git never
   * sees it, or into another folder whose rules were never consulted — so none
   * is followed.
   */
  const assertNoSymlinkOnPath = async (place: ToolPlace, path: string, allowLast = false): Promise<void> => {
    assertPlainPath(path);
    const link = await symlinkOnPath(place, path, allowLast);
    if (link !== undefined) {
      throw new ToolError(`"${path}" goes through the symbolic link "${link}"; moves and deletes never follow links.`, 400);
    }
  };

  /**
   * What is already at `dest` — `file` or `folder` — or null when the name is
   * free. The kind is what the refusal names, so the sentence says "A folder
   * named …" of a folder.
   *
   * With `src`, the one case that is not a clash is the destination BEING the
   * source — `deal.md` → `Deal.md` on a case-insensitive disk, where the two
   * spellings are one entry. `inspectDestination` decides that, by the same
   * reading the move itself uses, so the preflight and the move cannot answer
   * differently: one inode is not enough (two hard links are one inode under
   * two names a user sees separately), the parent has to list one entry for
   * the two spellings. Without `src` — a copy, which creates a second entry
   * rather than moving the first — anything at `dest` is a clash, the source's
   * own alternate spelling included.
   */
  const existingAt = async (
    place: ToolPlace,
    dest: string,
    src?: string,
  ): Promise<ExistingEntryKind | null> => {
    // A draft's files have one spelling each: a destination that is the source is no clash only when it IS the source.
    if (src !== undefined && place.files && dest === src) return null;
    if (src !== undefined && !place.files) {
      const verdict = await inspectDestination(join(place.root, src), join(place.root, dest));
      return verdict.state === 'taken' ? verdict.kind : null;
    }
    const destStat = await lstatAt(place, dest);
    if (destStat === null) return null;
    return destStat.isDirectory() ? 'folder' : 'file';
  };

  /**
   * Run a move or a copy and answer a lost race the way the look before it
   * would have: 409 with the one sentence. The filesystem refuses a taken
   * destination atomically (see `shared/rename-no-replace.ts`), which is what
   * makes the refusal true even when the name is claimed after the look; this
   * only carries that refusal out as a tool error rather than a 500.
   */
  const asEntryExists = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof DestinationTakenError) throw new ToolError(err.message, 409);
      throw err;
    }
  };

  const kindOf = async (fs: LocalFilesystem, path: string): Promise<'file' | 'folder' | null> => {
    try {
      return (await fs.stat(path)).type === 'directory' ? 'folder' : 'file';
    } catch (err) {
      if (isAbsence(err) || (err as { name?: string }).name === 'FileNotFoundError') return null;
      throw err;
    }
  };

  /**
   * Every file under `dir`, at any depth, as workspace-relative paths; counts to
   * `cap` (the walk itself goes on, for `links`). A symbolic link is listed as the entry it is, never followed, so the
   * walk cannot wander into a folder elsewhere, and is ALSO named in `links`:
   * the per-file delete cannot remove a link (it stats through it, so a dangling
   * link or a link to a folder fails), so a folder holding one is refused before
   * anything is deleted. The git folder is skipped, in any spelling of its name.
   */
  const filesUnder = async (
    fs: LocalFilesystem,
    dir: string,
    cap = Infinity,
  ): Promise<{ files: string[]; links: string[]; truncated: boolean }> => {
    const files: string[] = [];
    const links: string[] = [];
    let truncated = false;
    // The cap STOPS the walk, so a caller that passes one does bounded work on
    // a folder of any size. It is the deciding caller's job to make a
    // truncated answer a refusal rather than a guess: `file_stat`, the only
    // capped caller, answers `movable`/`deletable` false once `truncated` is
    // set, which covers the link it may not have reached. The tools that act —
    // `delete_folder`, `move_file` — pass no cap and see every file and every
    // link, because they must judge all of them.
    const walk = async (d: string): Promise<void> => {
      for (const e of (await fs.readdir(d)) as DirEntry[]) {
        if (truncated) return;
        const child = `${d.replace(/\/+$/, '')}/${e.name}`;
        if (hasGitInternalsSegment(e.name)) continue;
        if (e.type === 'directory' && !e.isSymlink) {
          await walk(child);
        } else {
          if (e.isSymlink) links.push(child);
          if (files.length < cap) files.push(child);
          else {
            truncated = true;
            return;
          }
        }
      }
    };
    await walk(dir);
    return { files, links, truncated };
  };

  /** Whether `path` itself is a symbolic link (never followed). */
  const isSymlinkAt = async (place: ToolPlace, path: string): Promise<boolean> =>
    (await lstatAt(place, path))?.isSymbolicLink() ?? false;

  /** The refusal for a folder that holds symbolic links: named, with the way out. */
  const linksRefusal = (path: string, links: string[]): string =>
    `"${path}" holds ${links.length === 1 ? 'the symbolic link' : `${links.length} symbolic links, e.g.`} "${links[0]}"; ` +
    'the agent tools never follow or remove links, so the folder cannot be deleted through them. Remove the link outside the agent tools first.';

  /** The refusal for a path that is itself a symbolic link. */
  const linkRefusal = (path: string): string =>
    `"${path}" is a symbolic link; the agent tools never follow or remove links.`;

  /** The file tools' answers for a node outside any space; null when no kind is registered. */
  const nodeAddresses = nodeKinds
    ? createNodeAddressTools({
        kinds: nodeKinds,
        kbDirName,
        beforeRead: (ctx, branch, path) => notifyAgentRead(agentAccessGate, ctx, branch, path),
        beforeWrite: async (ctx, branch, path) => {
          writePolicy.assertPathWritable(ctx.sessionId, path);
          await assertAgentWriteAllowed(agentAccessGate, ctx, branch, path);
        },
        modeOf,
        decideWrite,
      })
    : null;

  /** The file tools' answers for a space kept in the database only; null when there is none to reach. */
  const databaseSpaces =
    spaces && spaceFiles
      ? createDatabaseSpaceTools({
          spaces,
          files: spaceFiles,
          kbDirName,
          beforeRead: (ctx, branch, path) => notifyAgentRead(agentAccessGate, ctx, branch, path),
          beforeWrite: async (ctx, branch, path) => {
            writePolicy.assertPathWritable(ctx.sessionId, path);
            await assertAgentWriteAllowed(agentAccessGate, ctx, branch, path);
          },
          modeOf,
          decideWrite,
          isDefaultBranch: (branch) => kb.isDefaultBranch(branch),
          defaultBranchOf: (repositoryKey) => kb.defaultBranchOfRepository(repositoryKey),
          workspaceIdOf: workspaceIdForBranch,
          access: accessControl,
          assertTextWritable: (path) => assertNotDocumentEdit(readers, path),
          // A document's text is its extraction, made once and remembered by
          // content (`searchableText`): the same one a draft's search reads.
          isDocument: (path) => readers.readerFor(path) instanceof DocumentReader,
          fileBytes: async (ctx, branch, path) => (await (await ctx.getFilesystem(branch)).readFile(path)) as Buffer,
          documentText: async (ctx, branch, path, budget) => {
            const fs = await ctx.getFilesystem(branch);
            const docs: DocGrepState = { readers, origin: { workspaceId: workspaceIdForBranch(branch) }, uncachedBudget: budget.left, skippedUncached: 0 };
            // A document that cannot be read (gone since the listing, damaged) holds nothing to search.
            const found = await searchableText(async (p) => (await fs.readFile(p)) as Buffer, path, docs).catch(() => ({ kind: 'no-text' as const }));
            budget.left = docs.uncachedBudget;
            return found.kind === 'text' ? found.text : found.kind === 'budget-skipped' ? 'later' : null;
          },
        })
      : null;

  const mount = (spec: {
    name: string;
    /**
     * A FUNCTION for a description that names something the layout decides —
     * the guide's file name, the platform files it belongs to. Those are
     * applied at boot, but also by the save that completes first-run setup,
     * which happens AFTER these tools are mounted; a plain string would
     * snapshot whatever was in effect at mount time and go on telling agents
     * to read `AGENTS.md` on a deployment that just named its guide something
     * else. Rebuilt from the function whenever the layout is applied (below).
     */
    description: string | (() => string);
    inputs: JsonSchema;
    outputs?: JsonSchema;
    write: boolean;
    internalOnly?: boolean;
    /**
     * A permission refusal from this tool is answered as `write-denied`
     * (with whether and how to propose the change instead), and the
     * description says so.
     */
    proposable?: boolean;
    /** False for a tool that is not a file tool (the shell), which the content rule does not describe. */
    fileTool?: boolean;
    /**
     * This tool runs through the agent-access gate, so a call to it reaches
     * the deployment's read or write hook. Such a tool carries the note the
     * deployment registered ({@link ToolDescriptionNotes}) at the end of its
     * description — core registers none, so on a core-only deployment the
     * flag adds nothing to what the agent reads.
     */
    gated?: boolean;
    /**
     * Refuse a read-only credential, as a write tool is refused, WITHOUT being
     * a write: the read-only-deployment gate does not apply. For a read a
     * read-only key may still not make (`request_file_download`).
     */
    writeScope?: boolean;
    /** Arguments this tool refuses by name itself, with its own wording (see `ToolDefSpec.refusesItself`). */
    refusesItself?: string[];
    /**
     * The tool takes no branch: it runs on the default branch of the
     * repository its path is in, and it answers a `Nodes/<Kind>` path itself
     * (the access tools: access is the same on every branch).
     */
    everyBranch?: boolean;
    handler: ToolHandler;
  }): void => {
    const path = `/api/agent/tools/${spec.name}`;
    // Every description ends with ONE sentence pointing at the rules these
    // tools share — the content rule, the agent guide, the write modes, the
    // dry-run protocol, the proposal route. They used to be appended here in
    // FULL, which made a description several thousand characters of text the
    // agent had already read on the tool above, and clients cut a long
    // description from the END, where what is specific to the tool sits. The
    // rules themselves are in the handshake instructions and in the managed
    // guide (see `shared-file-rules.ts`), stated once and from one text.
    const describe = (): string =>
      (typeof spec.description === 'function' ? spec.description() : spec.description) +
      (spec.gated ? agentAccessGate.notes.gatedToolNote() : '');
    const def = toolDef({
      name: spec.name,
      description: describe(),
      path,
      inputs: spec.inputs,
      outputs: spec.outputs,
      refusesItself: spec.refusesItself,
      tags: spec.write ? ['workspace', 'write'] : ['workspace'],
    });
    // Every tool here declares `branch` required in its inputs, which is how
    // `toolDef` records it: the tool handler refuses a branch-less call before
    // the path work below and before any handler. Most of these tools would
    // meet the same refusal one layer down at `getFilesystem`, but not all —
    // `unzip` hands `branch` straight to the workspace service by id.
    registry.registerInternalTool(def);
    if (!spec.internalOnly) registry.registerExternalTool(def);
    /**
     * What the agent reads about this tool, rebuilt from the notes the
     * deployment registered. Rewritten in place: the registry holds this
     * object, both surfaces hold the same one, and re-registering would be a
     * duplicate name. The `sessionId` input is rewritten on the DEF rather
     * than on `SESSION_ID_INPUT`, because `toolDef` copies the schema it is
     * given.
     */
    const redescribe = (): void => {
      def.description = describe();
      const sessionId = sessionIdInputOf(def);
      if (sessionId) sessionId.description = agentAccessGate.notes.sessionIdDescription();
    };
    // Once for a note registered BEFORE the tools were mounted (the `sessionId`
    // input is copied by `toolDef`, so it carries the bare default until this
    // runs), and then on every later change: a note may be registered AFTER
    // the mount, from the tool-surface hook an overlay registers on.
    redescribe();
    agentAccessGate.notes.onChange(redescribe);
    // Internal-only tools keep their route mounted — our agent calls them over
    // the same loopback — but gate them to internal-source callers so an
    // external connection key can't invoke one by name.
    router.post(
      path.slice('/api'.length),
      toolAuth,
      ...(spec.internalOnly ? [requireInternalSource] : []),
      // EVERY path input becomes a repository path here, once, before any
      // handler runs: the root-anchored `/<kbDirName>/…` form Copy path gives
      // names the same workspace path, and a path with no prefix at all is
      // placed under `<kbDirName>/` instead of being refused.
      //
      // The one exception is a tmp ref (`__tmp__/…`), left as written in
      // exactly the inputs `TMP_REF_INPUTS` names and refused in every other
      // one first, so no tool sees one it does not resolve itself.
      toolHandler(
        async function run(args, ctx): Promise<unknown> {
          // BEFORE the normaliser: see `assertToolPathsNotGitInternals`.
          if (spec.fileTool !== false) await assertToolPathsNotGitInternals(args, ctx);
          // The normaliser admits a tmp ref in exactly the inputs
          // `TMP_REF_INPUTS` names and refuses it in every other one first.
          const named = normalizePathArgs(spec.everyBranch ? { ...args, branch: kb.defaultBranchName } : args, kbDirName, {
            tool: spec.name,
            tmpRefInputs: TMP_REF_INPUTS[spec.name],
          });
          const isNodeAddress = (value: string): boolean => {
            const rel = toKbRelative(value, kbDirName);
            return rel !== null && parseNodeAddress(rel) !== null;
          };
          // A node outside any space (`<kbDirName>/Nodes/<Kind>/<id>`) is no
          // file of a branch: a call that names one is answered from the
          // database, here, and no handler runs.
          const ofNode = spec.everyBranch ? undefined : nodeAddresses?.answer(spec.name, named, ctx);
          if (ofNode !== undefined) return ofNode;
          // A space kept in the database only (a personal space) has no
          // branch either: a call into one is answered from its nodes.
          // A search of the root on a draft looks at the draft: each space of
          // the draft's repository is searched by this same tool, called
          // with that space as its path.
          const searchOnDraft: SearchOnDraft | undefined =
            spec.name === 'grep'
              ? async (spacePath, max) => {
                  try {
                    const found = (await run({ ...args, path: spacePath, max_results: max }, ctx)) as {
                      matches?: { path: string; line: number; text: string }[];
                      truncated?: boolean;
                    };
                    return { matches: found.matches ?? [], truncated: found.truncated === true };
                  } catch (err) {
                    const status = (err as { status?: unknown }).status;
                    // No such draft in that space's repository: it is searched as its default branch holds it.
                    if (err instanceof BranchNotFoundError || (err as { payload?: { kind?: unknown } }).payload?.kind === 'branch-not-found') return null;
                    // A space the caller may not read at its top is not there for them.
                    if (status === 403) return { matches: [], truncated: false };
                    throw err;
                  }
                }
              : undefined;
          const ofDatabaseSpace = spec.everyBranch ? undefined : databaseSpaces?.answer(spec.name, named, ctx, searchOnDraft);
          if (ofDatabaseSpace !== undefined) {
            const fromNodes = await ofDatabaseSpace;
            // What a node does not keep is read by the handler below, from git.
            if (fromNodes !== IN_GIT) return fromNodes;
          }
          // A path names its space first. For a space in a repository of
          // its own, the call runs on that repository's branch, at the path
          // from its root; a space of the first repository is its folder
          // there, and nothing changes.
          const skip = spec.everyBranch ? (value: string) => isTmpRef(value) || isNodeAddress(value) : isTmpRef;
          // The access rules name a path without the repository folder in front, in a refusal and in its reason.
          const placed = spaces ? toWorkspaceArgs(spaces, kbDirName, named, { skip, bareNames: true }) : null;
          const normalized = placed?.args ?? named;
          // What a handler answers names paths of the repository it ran in:
          // turned back into the paths the caller would pass.
          const answered = <T,>(result: T): T =>
            placed && !placed.same
              ? withOutwardPaths(withOutwardPaths(result, ANSWERED_PATH_KEYS, placed.outward), SENTENCE_KEYS, placed.said)
              : result;
          // The checkout's own name is reserved at the repository root on this
          // surface too. The routes meet that rule inside `WorkspaceService`;
          // these tools write through the locking filesystem, which never
          // enters it, so the rule is applied here — on the inputs a tool
          // CREATES at, never on a source, so an existing reserved folder can
          // still be moved out of or deleted.
          const creates = RESERVED_ROOT_NAME_TARGETS[spec.name];
          if (creates) assertRepoRootNameFreeArgs(normalized, kbDirName, creates, kb.layout.pluginsDir);
          // The git folder is refused before the handler — and so before the
          // write-denial wrapper below, which would otherwise offer to propose
          // a change to it.
          if (spec.fileTool !== false) await assertToolPathsNotGitInternals(normalized, ctx);
          // With both ways between a space path and the handler's: for the links in a page, and for the name of a space's top.
          const inSpace = placed ? { ...ctx, spacePaths: { inward: placed.inward, outward: placed.outward } } : ctx;
          if (!spec.proposable) {
            // The root is no place of any repository, and its listing is the
            // spaces. On a deployment with no repository from before spaces
            // there is no branch to run the handler on: the answer starts empty.
            const rootWithNoRepository = spec.name === 'list_files' && named.path === kbDirName;
            const result = rootWithNoRepository
              ? { path: kbDirName, entries: [] }
              : await Promise.resolve(spec.handler(normalized, inSpace)).catch((err: unknown) => {
                  throw placed ? placed.refusal(err) : err;
                });
            if (spec.name === 'list_files') {
              const listed = await spacesAtRoot(result, named, ctx);
              return answered(nodeAddresses ? await nodeAddresses.withNodesRoot(listed, named, ctx) : listed);
            }
            return answered(result);
          }
          try {
            // Awaited here so a refusal is caught; proposable tools never stream.
            return answered(await spec.handler(normalized, inSpace));
          } catch (err) {
            // The write denial is made from the handler's refusal, its path
            // among its fields: what it throws is turned, once.
            return await rethrowAsWriteDenial(
              err,
              { tool: spec.name, branch: normalized.branch, userEmail: ctx.user.email, userId: ctx.user.id },
              accessControl,
              kb,
              changeGate,
            ).catch((refused: unknown) => {
              throw placed ? placed.refusal(refused) : refused;
            });
          }
        },
        { write: spec.write, writeScope: spec.writeScope },
      ),
    );
  };

  // ── session bootstrap (external agents) ─────────────────────────────────
  // Every read/write tool below takes a `sessionId`: the conversation the
  // call belongs to, which is what a deployment's hooks scope their rule to.
  // The in-process agent carries its thread id, but an external agent has no
  // ambient run id, so this mints one up front (called ONCE); the MCP proxy
  // then threads it onto every later call via its sessionId-output continuity
  // convention. EXTERNAL-ONLY (not registered internal): the in-process agent
  // already supplies its session id and ignores any body value.
  //
  // WHAT the minted id is backed by is the `ISessionSink` port's business
  // (session-sink.ts). In the enterprise app it is a REAL chat-thread id, so
  // the SAME id works end to end: the file tools take it AND `ask` accepts it
  // (its sessionId IS a chat thread, resolved via getThread), so a run's reads
  // and its questions are one conversation rather than two. In a core-only
  // deployment (no chat/ask) the default sink mints a bare id.
  //
  // The description tells the caller that retrying is safe, and that is a
  // property of the sink rather than a promise this route makes on its own:
  // minting leaves nothing half-made. A call that failed created no session
  // (the core sink is a random id and does no I/O at all; a chat thread the
  // enterprise sink failed to create does not exist), and two calls that both
  // succeed leave two unrelated ids, neither of which invalidates the other.
  // Saying so matters because the alternative is a caller that reads a
  // transport hiccup on its first call as an unrecoverable start.
  const startSessionDef = toolDef({
    name: 'start_session',
    description:
      'Mint this conversation\'s id: the `sessionId` KnowledgeBase tools take. Call this ONCE, at the start of your work: a new id mid-run starts a second conversation. Pass the returned id as `sessionId` to every tool whose arguments list it, inside `call_tool_chain` too; the others refuse it. Where there is an `ask` tool, hand it the SAME id: reads and questions are then one conversation. RETRYING IS SAFE: a call that fails created nothing, so retry it. If a retry lands after a success you hold two ids, which is harmless: keep the one you already used. Returns `{ sessionId, defaultBranch, connectedAs }`: `connectedAs` is the bot this connection acts as (`{ path, name }`), null for Myself. Plus `firstRun` while the knowledge base is empty: a note to act on.',
    path: '/api/agent/tools/start_session',
    inputs: { type: 'object', properties: {}, additionalProperties: false },
    outputs: {
      type: 'object',
      properties: {
        sessionId: str('The minted session id — pass it as `sessionId` to the tools that take one, and to `ask` where there is one.'),
        defaultBranch: str(
          "The deployment's default branch: the branch people read, and the one to pass as `branch` unless you are working on a draft.",
        ),
        connectedAs: {
          type: ['object', 'null'],
          description:
            'The bot this connection was made as, `{ path, name }`. Null when it was made as Myself.',
          properties: {
            path: str(
              "The bot's address (`<id>@agent.hexis`). For a bot that cannot be used, the id or legacy path it was made with.",
            ),
            name: str("The bot's name; `unknown` when no bot answers to the connection any more."),
          },
          required: ['path', 'name'],
        },
        firstRun: str(
          `Present only while the knowledge base holds nothing but its starter guide (and a starter pack's untouched pages): what to offer the person (the guide's \`${FIRST_RUN_SECTION_ID}\` section says how).`,
        ),
      },
      required: ['sessionId', 'defaultBranch', 'connectedAs'],
    },
    tags: ['workspace'],
  });
  registry.registerExternalTool(startSessionDef);
  // Mint the session id via the sink and return it (see comment above: one id
  // spans start_session -> reads -> ask).
  router.post(
    '/agent/tools/start_session',
    toolAuth,
    // External-only: an internal token already carries its run's sessionId, so
    // minting a new thread mid-run would split one run in two. Note
    // "external" includes the MCP proxy's `externalProxy` loopback tokens
    // (OAuth/JWT MCP sessions) — the verifier resolves those to
    // `source: 'external'`, and one such session may legitimately mint several
    // per-chat sessionIds over its lifetime.
    requireExternalSource,
    toolHandler(async (_args, ctx) => {
      const { sessionId } = await sessionSink.createSession(ctx.user.id, new Date());
      // Read here, not at registration: the setup save applies a branch model
      // to the running graph, and the name in effect is the one to give.
      // With no repository from before spaces, the name alone: it means the default branch of whichever space a path is in.
      const defaultBranch = kb.defaultBranchName;
      // What the connection was made as, read off the scope the tool handler
      // already resolved from the token: no lookup, no clone.
      const agent = ctx.connectionScope?.toWire()?.agent;
      const connectedAs = agent ? { path: agent.path, name: agent.name } : null;
      const firstRun = await firstRunFor(ctx);
      return firstRun ? { sessionId, defaultBranch, connectedAs, firstRun } : { sessionId, defaultBranch, connectedAs };
    }),
  );

  /**
   * The `firstRun` note (see `first-run.ts`) while a starter pack's
   * Knowledge space holds nothing but the pages the pack wrote, else null.
   * Asked of a clone that is ALREADY there, never one this call would have
   * to make, so the first call of a conversation does no clone. Never
   * allowed to fail the call: minting the id is what `start_session` is
   * for, and the note is a courtesy on top of it.
   */
  const firstRunFor = async (ctx: ToolContext): Promise<string | null> => {
    try {
      if (!disk) return null;
      // A starter pack's pages are in the Knowledge space the pack made
      // (D126). Still as the pack wrote them, they are tasks to fill in
      // rather than pages anyone wrote, and the note names the space and
      // what the pack suggests drafting first. GATED LIKE A READ: a pack
      // page the caller may not read keeps the note away altogether, since
      // it names the pack and what it suggests drafting, which is about
      // pages this caller is not to know of.
      const starter = (await starterPacks?.firstRunStarter()) ?? null;
      if (!starter) return null;
      const starterWs = workspaceIdForBranch(starter.branch);
      if (!(await ctx.workspaceService.hasBootstrappedWorkspace(starterWs))) return null;
      const pages = await readableStarterPages(ctx, starterWs, starter.pages);
      if (pages.size < starter.pages.size) return null;
      const starterRoot = await ctx.workspaceService.getWorkspacePath(starterWs);
      const mayReadStarter = (rels: string[]) => accessControl.canReadBatch(starterWs, ctx.user.email, rels);
      const starterDir = join(starterRoot, kbDirName);
      if (!(await knowledgeFolderIsNew(ctx.workspaceService.defaultBranchFiles(starterWs, starterDir) ?? disk, starterDir, '', pages, mayReadStarter))) return null;
      return firstRunNote(starter);
    } catch (err) {
      log.debug('start_session: could not tell whether the knowledge base is new', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  /** The starter pages (paths in the pack's space → text) the caller may read, and no other. */
  const readableStarterPages = async (
    ctx: ToolContext,
    workspaceId: string,
    pages: ReadonlyMap<string, string>,
  ): Promise<ReadonlyMap<string, string>> => {
    const rels = [...pages.keys()];
    const verdicts = await accessControl.canReadBatch(workspaceId, ctx.user.email, rels);
    return new Map(rels.filter((rel) => verdicts.get(rel)).map((rel) => [rel, pages.get(rel)!]));
  };

  // ── reads ──────────────────────────────────────────────────────────────

  /**
   * What reading a workspace file ANSWERS, gate and all — `read_file`'s whole
   * behaviour minus the `offset`/`limit` slice, which are that tool's own
   * arguments.
   *
   * Factored out because a second tool has to answer the same way: `open_page`
   * (see `modules/embed`) promises the file's text "the way `read_file` does",
   * and the refusals `read_file` gives for a path the caller may not read or
   * one that does not exist. Any of that re-derived there would be a second
   * answer to a question with one correct answer — the access gate, the read
   * hook, the extraction and the not-found message all have to match, and a
   * copy drifts on the first change to any of them.
   */
  const readForTool: ReadForTool = async (branch, p, ctx, shownAs = ctx.spacePaths?.outward(p) ?? p) => {
    await notifyAgentRead(agentAccessGate, ctx, branch, p);
    await assertCanRead(readGateFor(branch, ctx), p);
    const fs = await readFilesystem(ctx, branch);
    // Reading (extraction, image and binary handling included) happens AFTER
    // the access gate and the read hook above — a document read is still a
    // KB read. ONE registry dispatch picks the reader by extension.
    const bytes = await orNotFound(p, async () => asBytes(await fs.readFile(p)));
    // What a reader says about a file (a picture's note, a document's header)
    // names it by the path the caller passed, not by the one in its repository.
    return readers.readerFor(p).read(bytes, shownAs, { workspaceId: workspaceIdForBranch(branch), path: p });
  };

  /**
   * What a tmp ref (see `workspace-tmp.ts`) reads as: the bytes of the one
   * file it names in the CALLER's own folder of the branch workspace's `tmp/`
   * — through `readTmpFile`, the resolver a distribution's tool reads it with
   * — put through the SAME reader a repository file of that name gets. No
   * access gate and no read hook: the folder is outside the repository, so
   * no rule governs it and no knowledge-base path is read; what keeps one
   * person's staged file from another is that the ref resolves inside the
   * caller's folder alone. A missing file — somebody else's included — is the
   * ordinary 404, naming the ref.
   */
  const readTmp = async (branch: string, ref: string, ctx: ToolContext): Promise<ReadResult> => {
    const workspaceId = workspaceIdForBranch(branch);
    const bytes = await orNotFound(ref, () => ctx.workspaceService.readTmpFile(ctx.user.id, ref));
    return readers.readerFor(ref).read(bytes, ref, { workspaceId });
  };

  /**
   * `file_stat` on a tmp ref: the shape a repository file's stat has, its
   * content fields decided by the same reader as {@link readTmp} reads with —
   * and nothing to DO with it but read and copy out. Not written, moved,
   * deleted or downloaded through these tools (`managed` is false: the
   * platform's own files are a repository notion), and so not text-editable
   * either, whatever its content.
   */
  const statTmp = async (ref: string, ctx: ToolContext): Promise<Record<string, unknown>> => {
    const stat = await orNotFound(ref, () => ctx.workspaceService.statTmpFile(ctx.user.id, ref));
    const reader = readers.readerFor(ref);
    // One read of the file at most: the type decision and the remembered
    // extraction below both want the bytes, and a staged document can be large.
    let bytes: Buffer | undefined;
    const bytesOf = async () =>
      (bytes ??= await orNotFound(ref, () => ctx.workspaceService.readTmpFile(ctx.user.id, ref)));
    const type = fileTypeOf(reader, ref, needsContent(reader) ? await bytesOf() : undefined);
    const out = {
      ...stat,
      path: ref,
      type: 'file',
      managed: false,
      movable: false,
      deletable: false,
      access: TMP_ACCESS,
      canWrite: false,
      ...type,
      textEditable: false,
    };
    // A document whose extraction failed answers that failure's notice, as a
    // repository document does: from what the cache remembers, never by
    // extracting.
    if (reader instanceof DocumentReader) {
      const remembered = await reader.cachedRead(await bytesOf(), ref);
      if (remembered?.kind === 'refusal') return { ...out, unreadable: remembered.message };
    }
    return out;
  };

  mount({
    name: 'read_file',
    gated: true,
    description:
      'Read a workspace file as text. Returns `{ path, content, canWrite }`. Per the shared content rule: text as ' +
      'text, documents and email as extracted text, an image as the picture, anything else as a one-line ' +
      'description. Also reads a `__tmp__/…` ref: a file you staged, or a tool result that was too large to ' +
      'answer and was saved for you (any existing `branch` reads that one). `offset`/`limit` slice the ' +
      'content (characters; ignored for an image): page through large files and ' +
      'saved results, never read multi-MB whole. `canWrite`: may you change this file directly on the default branch. ' +
      CAN_WRITE_CLAUSE,
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: str(`Path to read, under \`${kbDirName}/\` (e.g. \`${kbDirName}/KnowledgeBase/Foo.md\`), with or without a leading slash — a path without that prefix is placed under \`${kbDirName}/\` — or a \`__tmp__/…\` ref to a file in your own tmp folder of the branch's workspace or, when it is not there, the default branch's: one you staged, or a saved tool result (those land on the default branch).`),
        offset: int('Start character index (default 0).'),
        limit: int('Max characters to return from `offset`.'),
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'path'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        path: str('The path that was read (echoes the input).'),
        content: str('File content, sliced if offset/limit were given.'),
        canWrite: {
          type: 'boolean',
          description:
            'Whether you may commit a change to this file directly on the default branch, under that branch\'s access ' +
            'rules — the same answer whichever branch you read.',
        },
      },
      required: ['path', 'content'],
    },
    write: false,
    handler: async (a, ctx: ToolContext) => {
      const p = a.path as string;
      const offset = typeof a.offset === 'number' ? a.offset : undefined;
      const limit = typeof a.limit === 'number' ? a.limit : undefined;
      const slice = (content: string): string => sliceContent(content, offset, limit);
      const branch = a.branch as string;
      // A tmp ref is no repository path, so the `canWrite` below is false for
      // it by the same rule as for any path outside the repository.
      const result = isTmpRef(p) ? await readTmp(branch, p, ctx) : await readForTool(branch, p, ctx);
      // Judged after the read, so a path the caller may not read is refused
      // before anything is said about writing it.
      const canWrite = (await canWriteAt(ctx, [p], branch)).get(p) === true;
      // Images return the picture itself as an MCP image content block, so a
      // multimodal model SEES it. The handler returns the `McpImageResult`
      // sentinel; the MCP result shaping (`toCallToolResult` in
      // platform-mcp-core) turns it into `content: [image, text-note]`. The
      // declared `outputs` schema (`{ path, content }`) intentionally does NOT
      // cover this shape: `outputs` is advisory documentation — never enforced
      // at the route, and not advertised over MCP (`toListedTool` exposes
      // `inputSchema` only) — and the image result is replaced wholesale by
      // content blocks before any client could try to validate it, so the
      // schema keeps describing the text path it has always described.
      // `offset`/`limit` are meaningless on a picture and are ignored.
      // The picture's answer has no fields beside it, so its `canWrite` rides
      // in the text note that accompanies it.
      if (result.kind === 'image') {
        const verdict = `canWrite: ${canWrite}`;
        return mcpImageResult(result.data, result.mimeType, result.note ? `${result.note} (${verdict})` : verdict);
      }
      // Text and refusals alike land in `content` — a refusal (corrupt
      // document, unreadable binary, oversized image) IS the file's honest
      // textual answer, sliced like any other content.
      const content = result.kind === 'text' ? result.text : result.message;
      return { path: p, content: slice(content), canWrite };
    },
  });

  mount({
    name: 'list_files',
    gated: true,
    description:
      `List a directory. Returns \`{ path, entries: [{ name, type, size?, canWrite }] }\`. Omit \`path\` for the workspace root, which holds the repository as the \`${kbDirName}/\` folder: every content path is under it (e.g. \`${kbDirName}/KnowledgeBase\`), and a path given without that prefix is placed under it. ` +
      `\`canWrite\`: may you change that file, or add a file directly inside that folder, directly on the default branch. ${CAN_WRITE_CLAUSE}`,
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: str(`Directory to list, under \`${kbDirName}/\`, with or without a leading slash — a path without that prefix is placed under \`${kbDirName}/\` (default: the workspace root, where the repository is the \`${kbDirName}/\` folder).`),
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        path: str('The directory listed (empty string for the root).'),
        entries: {
          type: 'array',
          description: 'Directory entries.',
          items: {
            type: 'object',
            properties: {
              name: str('Entry name.'),
              type: str('`file` or `directory`.'),
              size: int('Size in bytes (files only).'),
              canWrite: {
                type: 'boolean',
                description:
                  'Whether you may commit directly on the default branch, under that branch\'s access rules: for a ' +
                  'file, a change to it; for a folder, a new file directly inside it, by that folder\'s own rules. ' +
                  'The same answer whichever branch you listed.',
              },
            },
            required: ['name', 'type', 'canWrite'],
          },
        },
      },
      required: ['path', 'entries'],
    },
    write: false,
    handler: async (a, ctx: ToolContext) => {
      const dir = (a.path as string) || '';
      await notifyAgentRead(agentAccessGate, ctx, a.branch as string, dir);
      const gate = readGateFor(a.branch as string, ctx);
      // `read_file`'s own gate, on the requested path, BEFORE the filesystem
      // is touched: under a folder the caller may not read, a folder, a
      // subfolder, a file and nothing at all answer the same 403, so the
      // listing discloses neither names nor existence (see not-found.ts).
      await assertCanRead(gate, dir);
      const fs = await readFilesystem(ctx, a.branch as string);
      // A missing folder (ENOENT) and a file named as one (ENOTDIR) are both
      // the caller's path to correct: the one not_found answer, not a 500.
      // The read gate above has already admitted the path, so the 404 tells
      // nothing a listing of the readable folder above it does not.
      const entries = withoutPlaceholder(
        (await orNotFound(dir, () => fs.readdir(dir || '.'), 'Nothing to list')) as DirEntry[],
      );
      const filtered = await filterReadableEntries(gate, dir, entries);
      // `<root>/personal/` holds one folder per person, each named by their
      // email part and id. The caller may read the parent, so without this it
      // would name every person's folder: who has one, and every id. It shows
      // only the way to what they may read below it, as the explorer tree does.
      const rel = toKbRelative(dir, kbDirName);
      const { knowledgeBaseDir, pluginsDir } = kb.layout;
      let listed = filtered;
      if (rel === `${knowledgeBaseDir}/${PERSONAL_DIR}` || rel === `${pluginsDir}/${PERSONAL_DIR}`) {
        const tree = await ctx.workspaceService.listFilesUnder(gate.workspaceId, dir, {
          readFilter: async (paths) => {
            const ok = await readableFiles(gate, paths);
            return new Map(paths.map((p) => [p, ok.has(p)]));
          },
        });
        const through = new Set((tree?.children ?? []).map((c) => c.name));
        listed = filtered.filter((e) => through.has(e.name));
      }
      // One batch for the listing. A folder is judged at its own path, whose
      // rules (its own and those above it) are what a file added
      // directly inside it would get.
      const wsPathOf = (e: DirEntry): string => (dir ? `${dir}/${e.name}` : e.name);
      const verdicts = await canWriteAt(ctx, listed.map(wsPathOf), a.branch as string);
      return { path: a.path ?? '', entries: listed.map((e) => ({ ...e, canWrite: verdicts.get(wsPathOf(e)) === true })) };
    },
  });

  if (accessTools) {
    const accessPath = str(
      `A file or folder under \`${kbDirName}/<Space>/\`, or \`${kbDirName}/Nodes/<Kind>\` (such as \`${kbDirName}/Nodes/role\`) for every node of a kind. ` +
        'A kind whose nodes have access of their own takes `Nodes/<Kind>/<id>` too; a role and a group have not. Access is the same on every branch, so no branch is named. A path only a draft has has no access of its own yet: publish it first.',
    );
    const holders = { type: 'array', items: { type: 'object' } } as JsonSchema;
    const accessOutputs: JsonSchema = {
      type: 'object',
      properties: {
        path: str('The path asked about.'),
        target: str('`folder`, `file`, `kind` or `node`.'),
        read: holders,
        write: holders,
        download: holders,
        owner: holders,
        denied: { type: 'array', items: { type: 'string' }, description: 'Principals a rule on this item denies, spelled `deny <principal>`.' },
        mayChange: { type: 'boolean', description: 'Whether you may change this access with `set_access`.' },
      },
      required: ['path', 'target', 'read', 'write', 'download', 'owner', 'denied', 'mayChange'],
    };

    mount({
      name: 'get_access',
      everyBranch: true,
      description:
        'Who may read, write, download and own a file, a folder, every node of a kind (`Nodes/<Kind>`), or one node of a kind that allows it. ' +
        'Each holder is `{ principal, from, path? }`: `from` is `this item`, `folder above` (with its `path`), `followed item` (what a node follows) or `implied`. ' +
        '`mayChange` says whether you may change it with `set_access`.',
      inputs: {
        type: 'object',
        properties: { path: accessPath, sessionId: SESSION_ID_INPUT },
        required: ['path'],
        additionalProperties: false,
      },
      outputs: accessOutputs,
      write: false,
      handler: (a, ctx: ToolContext) => accessTools.getAccess({ path: a.path as string, branch: a.branch as string }, ctx.user),
    });

    mount({
      name: 'set_access',
      everyBranch: true,
      write: true,
      description:
        'Grant, revoke or deny one verb for one principal, on anything `get_access` reads. ' +
        'Applies at once on every branch, outside any draft; recorded. ' +
        'You may change it when you may write the item, or are an Admin who may read it. ' +
        'Giving up your own right to change it needs `confirm: true`: ask the person first. ' +
        'Answers as `get_access` does, with `changed`.',
      inputs: {
        type: 'object',
        properties: {
          path: accessPath,
          action: {
            type: 'string',
            enum: ['grant', 'revoke', 'deny'],
            description:
              '`grant` adds the verb (on a folder, for everything in it) and lifts its denial here; `revoke` takes a rule here away (one from a folder above is refused); `deny` refuses the verb here whatever a folder above grants.',
          },
          verb: {
            type: 'string',
            enum: ['read', 'write', 'download', 'owner'],
            description: '`owner` includes write and download; write and download each include read. `everyone` can be granted read only.',
          },
          principal: str(
            'Who, as `role/<Name>`, `group/<Name>`, `Name <email>`, `plugin/<id>/<read|write|owner>`, `everyone` or `Agents`. ' +
              'A bare name is the role. A person may be named before they have signed in.',
          ),
          confirm: { type: 'boolean', description: 'Give up your own right too.' },
          sessionId: SESSION_ID_INPUT,
        },
        required: ['path', 'action', 'verb', 'principal'],
        additionalProperties: false,
      },
      outputs: accessOutputs,
      handler: (a, ctx: ToolContext) =>
        accessTools.setAccess(
          { path: a.path as string, branch: a.branch as string, action: a.action as AccessAction, verb: a.verb as 'read' | 'write' | 'download' | 'owner', principal: a.principal as string, confirm: a.confirm === true },
          ctx.user,
        ),
    });
  }

  mount({
    name: 'file_stat',
    gated: true,
    description:
      'Get a file/directory\'s metadata (name, type, size, …) without returning content, and what you may DO with it. ' +
      'A file also reports `contentMode`, `kind`, `mime`, `mimeSource` and `textEditable` — decided by the same readers ' +
      'read_file, grep and the write tools use, so an extensionless text file is `text/plain`. ' +
      '`access: { read, write, download, owner }` is your own verdict under the access rules; pass `explainAccess: true` to ' +
      'learn why, and who else holds each verb. ' +
      'Call this before a move or delete: `managed`, `movable` and `deletable` answer the shared rules on what these tools ' +
      'never move or delete, judged like the dry runs (on a draft branch writes are not gated); `movable` judges the SOURCE ' +
      'side only, so the destination still wants a `move_file` dry run. ' +
      'For a folder, `descendants` counts the files under it at any depth; counting stops at 10000 and ' +
      '`descendantsTruncated` says so, past which `movable` and `deletable` are false (not judged in full): run the ' +
      '`move_file` or `delete_folder` dry run for the real verdict.',
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: orTmpRef(wsPath(kbDirName, 'Path')),
        explainAccess: {
          type: 'boolean',
          description:
            'Also explain `access` (default false): `access.why` says what decided each of your verdicts — the rules of a folder or of the file itself, and whether that is inherited; `access.roster` lists who holds each verb and where each grant is written, given only when you can manage this path\'s access (otherwise null, with `access.rosterReason`).',
        },
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'path'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      description: "The filesystem entry's metadata.",
      properties: {
        name: str('Entry name.'),
        type: str('`file` or `directory`.'),
        size: int('Size in bytes.'),
        managed: { type: 'boolean', description: 'True for a platform file or platform folder.' },
        movable: { type: 'boolean', description: 'Whether `move_file` would be allowed for you.' },
        deletable: { type: 'boolean', description: 'Whether `delete_file` (a file) or `delete_folder` (a folder) would be allowed for you.' },
        access: {
          type: 'object',
          description: 'Your verdict per access verb on this path.',
          properties: {
            read: { type: 'boolean', description: 'You may read it.' },
            write: { type: 'boolean', description: 'You may write it.' },
            download: { type: 'boolean', description: 'You may download it.' },
            owner: { type: 'boolean', description: 'You own it.' },
            why: {
              type: ['object', 'null'],
              description:
                'Only with `explainAccess: true`. `why.<verb>` is `{ source, via, principal }`: `source` is `{ kind: folder | file, path, inherited }` (null when no rule decided it: default-deny, or Admin\'s write at the top of a space); `via` is `person`, `group`, `role`, `plugin`, `everyone`, `admin-floor` (Admin always keeps write at the top of a space) or `default-deny`. Null for a path outside the repository.',
            },
            roster: {
              type: ['object', 'null'],
              description:
                'Only with `explainAccess: true`. `roster.<verb>` lists `{ kind: group | role | plugin | person, name, email?, sources }` as the Manage access dialog does; null with `rosterReason` when you cannot manage this path\'s access. Paths start with the repository folder.',
            },
            rosterReason: str('Present when `roster` is null: why only your own access is shown.'),
          },
          required: ['read', 'write', 'download', 'owner'],
        },
        descendants: int('Folders only: files under it at any depth.'),
        descendantsTruncated: { type: 'boolean', description: 'Folders only: true when counting stopped at the cap.' },
        contentMode: {
          type: 'string',
          enum: ['text', 'document', 'binary'],
          description: 'Files only: what the file tools can do with the content — `text` (read/write/edit as text), `document` (read extracts; replace by upload), `binary` (bytes: copy/move/delete; replace by upload).',
        },
        kind: {
          type: 'string',
          enum: ['text', 'document', 'image', 'binary'],
          description: 'Files only: what the file is, as read_file treats it (archives are `binary`; `mime` names them).',
        },
        mime: str('Files only: the MIME type — named by the extension, `text/plain` for text content, else `application/octet-stream`.'),
        mimeSource: {
          type: 'string',
          enum: ['extension', 'sniff', 'fallback'],
          description: 'Files only: where `mime` came from. `fallback` means no type was detected.',
        },
        textEditable: { type: 'boolean', description: 'Files only: whether write_file/write_files/edit_file accept this file as it is now.' },
        unreadable: str('Documents only, and only when its text could not be extracted: the one-line notice read_file answers for it.'),
        mimeNote: str('Present when `mimeSource` is `fallback`: says the MIME type is a fallback, not a detected type.'),
      },
      required: ['managed', 'movable', 'deletable', 'access'],
      additionalProperties: true,
    },
    write: false,
    handler: async (a, ctx: ToolContext) => {
      const p = a.path as string;
      const branch = a.branch as string;
      if (isTmpRef(p)) return statTmp(p, ctx);
      await notifyAgentRead(agentAccessGate, ctx, branch, p);
      await assertCanRead(readGateFor(branch, ctx), p);
      // Nothing there is a 404, and the placeholder — never content — gets
      // exactly that answer: the one every file tool gives (see not-found.ts).
      if (isFolderPlaceholder(p)) throw notFound(p);
      const fs = await readFilesystem(ctx, branch);
      // The checkout's folder, or for a branch read from the repository its files, read in place of the disk.
      const root = await workspaceRoot(branch, ctx);
      // Judged before `stat`, which follows links: a link anywhere on the path
      // (or a path move_file and delete_file would refuse as not plain) is
      // never movable or deletable, and a dangling one is named, not a 404.
      const segments = p.replace(/^\.?\/+/, '').replace(/\/+$/, '').split('/');
      const plain = !p.includes('\\') && !segments.some((seg) => seg === '.' || seg === '..');
      const viaLink = plain ? await symlinkOnPath(root, p) : undefined;
      let stat: Awaited<ReturnType<LocalFilesystem['stat']>>;
      try {
        stat = await fs.stat(p);
      } catch (err) {
        if (viaLink !== undefined) {
          throw new ToolError(`"${p}" goes through the symbolic link "${viaLink}", which leads nowhere; the agent tools never follow links.`, 400);
        }
        if (isAbsence(err)) throw notFound(p);
        throw err;
      }
      // The filesystem's own `mimeType` comes from a second extension table
      // (octet-stream for an extensionless text file) and would contradict
      // `mime` below, so it is never passed through.
      delete stat.mimeType;
      const kind = stat.type === 'directory' ? 'folder' : 'file';
      const onDisk = await onDiskSpelling(root, p);
      const managed = managedReason(onDisk, kind, branch) !== undefined;
      // A file's delete has its own sentence for a platform file.
      const undeletable = kind === 'file' ? fileDeleteRefusal(onDisk) !== undefined : managed;
      const verdicts = await accessAt(branch, ctx, p);
      const access =
        a.explainAccess === true ? { ...verdicts, ...(await explainAccessAt(branch, ctx, p, kind)) } : verdicts;
      const link = !plain || viaLink !== undefined;
      // Judged on the same paths move_file and delete_folder judge: a folder
      // move or delete touches every file under it, so a file its own rules
      // deny you makes the folder neither movable nor deletable, however
      // writable the folder is.
      //
      // Two bounds, because this is a READ tool the description tells agents
      // to call before every move and delete, and the folder it is asked about
      // may be the repository root:
      //   - a platform item or a path through a link is already not movable
      //     and not deletable, so no access verdict is asked for any file
      //     under it (the count below is a plain directory walk);
      //   - the walk stops at the cap, and a truncated walk answers
      //     `movable`/`deletable` false rather than judging part of a folder
      //     and calling it the whole (`delete_folder`'s dry run, which walks
      //     uncapped, remains the authority for a folder that large).
      const decided = (managed && undeletable) || link;
      const { files, links, truncated } =
        kind === 'folder'
          ? await filesUnder(fs, p, DESCENDANTS_CAP)
          : { files: [p], links: [] as string[], truncated: false };
      const judged = kind === 'folder' ? [p, ...files] : [p];
      const writable = decided ? false : (await writeBlocked(branch, ctx, judged)).length === 0;
      // A restricted run (see IRoutineWritePolicy) is refused per file by both tools.
      const policyAllows =
        !decided &&
        files.every((file) => {
          try {
            writePolicy.assertPathWritable(ctx.sessionId, file);
            return true;
          } catch {
            return false;
          }
        });
      const open = !decided && !truncated && writable && policyAllows;
      const out: Record<string, unknown> = {
        ...stat,
        // The top of a space is named as the space, not as the folder its repository keeps it in.
        name: posix.basename(ctx.spacePaths?.outward(p.replace(/\/+$/, '')) ?? p),
        managed,
        movable: open && !managed,
        // delete_folder also refuses a folder holding a link.
        deletable: open && !undeletable && links.length === 0,
        access,
      };
      if (kind === 'folder') {
        // The placeholder is never content: a folder holding only it has none.
        out.descendants = files.filter((f) => !isFolderPlaceholder(f)).length;
        if (truncated) out.descendantsTruncated = true;
        return out;
      }
      // A FILE also reports what the file tools can do with its content. The
      // mode is decided by the same registry the write gates consult, so what
      // stat reports is what write_file will do. Only a reader whose answer
      // depends on the bytes (the text fallback) costs a read — one full read,
      // the same one write_file/edit_file already pay on the same file. A
      // head-only sniff would be cheaper but wrong: invalid UTF-8 or a NUL
      // anywhere makes the write gate refuse, so stat must judge the same
      // bytes or it would report `text` for a file the write then refuses.
      // `kind` and `mime` come from that same reader too, so stat never calls
      // a file binary that read_file returns as text.
      const reader = readers.readerFor(p);
      const bytes = needsContent(reader)
        ? await orNotFound(p, async () => asBytes(await fs.readFile(p)))
        : undefined;
      // A document whose extraction failed answers that failure's notice here
      // too, from what the cache remembers — never by extracting, so stat
      // stays as cheap as it was. The notice quotes the parser, so only a
      // caller who may read the file hears it.
      const type = fileTypeOf(reader, p, bytes);
      if (reader instanceof DocumentReader && verdicts.read) {
        const remembered = await reader.cachedRead(await orNotFound(p, async () => asBytes(await fs.readFile(p))), p);
        if (remembered?.kind === 'refusal') return { ...out, ...type, unreadable: remembered.message };
      }
      return { ...out, ...type };
    },
  });

  // Mounted only when the composition supplied a matcher — see the
  // `patternMatcher` parameter. Core always does.
  if (patternMatcher) {
    const patterns = patternMatcher;
    mount({
      name: 'grep',
      gated: true,
      description:
        `Regex search across the workspace. ${PATTERN_DIALECT} Covers hidden and git-ignored files. ` +
        'Returns `{ matches: [{ path, line, text }] }`, capped, in path then line order. `path` may name a DIRECTORY (its subtree) or a single FILE; a path with nothing at it is an error. Searches INSIDE Office/OpenDocument, PDF and email files (.eml/.msg) via their extracted text — matches carry the extraction\'s line numbers, and the `[slide N]`/`[sheet: Name]`/`[page N]`/`[from]`/`[subject]` marker lines locate them; a bounded number of not-yet-extracted documents is extracted per call; the result notes the rest (re-run to cover them).',
      inputs: {
        type: 'object',
        properties: {
          branch: BRANCH_INPUT,
          pattern: str('Regular expression, RE2-style (ripgrep): no look-around, no backreferences.'),
          path: str(`Subtree to search, or a single file to search on its own, with or without a leading slash — a path without the \`${kbDirName}/\` prefix is placed under \`${kbDirName}/\` (default: every space, as its default branch holds it) — or a \`__tmp__/…\` ref to one staged file.`),
          ignore_case: { type: 'boolean', description: 'Case-insensitive match.' },
          max_results: { type: 'integer', minimum: 1, maximum: 1000, description: 'Cap on matches (default 200).' },
          sessionId: SESSION_ID_INPUT,
        },
        required: ['branch', 'pattern'],
        additionalProperties: false,
      },
      outputs: {
        type: 'object',
        properties: {
          matches: {
            type: 'array',
            description: 'Matching lines (capped by `max_results`).',
            items: {
              type: 'object',
              properties: { path: str('Workspace-relative file path.'), line: int('1-based line number.'), text: str('The matching line (truncated to 300 chars).') },
              required: ['path', 'line', 'text'],
            },
          },
          truncated: { type: 'boolean', description: 'True if the match cap was hit and results may be incomplete.' },
          note: str('Present when the empty/partial result needs explaining: a `path` naming a file with no searchable text (image, binary, corrupt document), or documents (office/PDF/email files) left unsearched because their text was not yet extracted and the per-call extraction budget ran out — re-run grep to cover those.'),
        },
        required: ['matches', 'truncated'],
      },
      write: false,
      handler: async (a, ctx: ToolContext) => {
        // The caller's pattern runs in ripgrep, never on the request thread
        // (see IPatternMatcher); one the engine refuses is answered here,
        // before anything is searched. A caller that goes away takes the
        // search's runs with it.
        const ripgrep = await patterns.search(a.pattern as string, {
          ignoreCase: Boolean(a.ignore_case),
          signal: ctx.abortSignal,
        });
        // No path means the whole REPOSITORY, not the workspace directory above
        // it. The workspace root also holds whatever an older build left beside
        // the checkout, and the read gate has no rules for a path outside the
        // repository — it answers "readable" — so a walk from there would hand
        // any caller the contents of every stray, including documents that were
        // uploaded to a restricted folder and landed beside it instead. The
        // boot note names those for an operator; no tool reads them.
        // An EMPTY string is the same absence: the normaliser leaves it alone
        // (an empty path is the handler's to explain), and here it would
        // otherwise name the workspace directory by another spelling.
        const searchRoot = typeof a.path === 'string' && a.path.length > 0 ? a.path : kbDirName;
        // A draft with no checkout that is read over the default branch is
        // searched with none made: ripgrep runs in the default branch's
        // folder for the files the draft reads as the default branch has
        // them, and over the draft's own files for the rest (`DraftSearch`),
        // so a search and a read of the draft say the same. Any other branch
        // is searched in its checkout, made if it is missing, as before.
        const draft = ctx.getReadFilesystem ? await ctx.workspaceService.searchPlaceOf(workspaceIdForBranch(a.branch as string)) : null;
        const read = draft ? await ctx.getReadFilesystem!(a.branch as string) : null;
        // A checkout made since (a write of this very call) is what is read, and so what is searched.
        const viaDraft = draft !== null && read instanceof StoreReadFilesystem;
        const fs = viaDraft ? read : await ctx.getFilesystem(a.branch as string);
        const search: IPatternSearch = viaDraft ? new DraftSearch(ripgrep, draft) : ripgrep;
        const look = viaDraft ? draftLook(fs, draft) : diskLook(fs);
        const gate = readGateFor(a.branch as string, ctx);
        const out: GrepMatch[] = [];
        const max = typeof a.max_results === 'number' ? Math.min(a.max_results, 1000) : 200;
        const docs: DocGrepState = {
          readers,
          origin: { workspaceId: workspaceIdForBranch(a.branch as string) },
          uncachedBudget: UNCACHED_DOCS_PER_GREP,
          skippedUncached: 0,
        };
        // The empty root is the workspace itself — always a directory, and never
        // worth a stat.
        // A placeholder named on its own is searched as what it is to every
        // other tool: nothing.
        // A tmp ref names one file by rule (see `workspace-tmp.ts`), so it is
        // searched as a single file — never walked, and outside the repository
        // there is no read gate or read hook for it, as for `read_file`.
        const tmp = isTmpRef(searchRoot);
        const kind = tmp
          ? 'file'
          : searchRoot === ''
            ? 'directory'
            : isFolderPlaceholder(searchRoot)
              ? 'missing'
              : await searchRootKind(fs, searchRoot);
        /** Why a single-file search found nothing, when "no matches" would be a lie. */
        let fileNote: string | undefined;
        // The search root goes to the read hook, once. Each file the search
        // opens goes to the hook per file below, before it is opened and
        // whether or not a line of it is answered (`grepTree`'s admission),
        // so a hook sees every file a grep reads rather than only its root,
        // and may refuse one as it refuses a read_file. A tmp ref is no
        // repository content, so there is nothing to tell.
        if (!tmp) await notifyAgentRead(agentAccessGate, ctx, a.branch as string, searchRoot);
        const notifyRead = (p: string): Promise<void> => notifyAgentRead(agentAccessGate, ctx, a.branch as string, p);
        if (kind === 'directory') {
          // One more than asked for: a match past the cap is what says the answer was cut.
          out.push(...(await grepTree(fs, look, searchRoot, search, max + 1, gate, notifyRead, docs)));
        } else {
          // Not a directory: the permission verdict comes BEFORE every other
          // one, and it is `read_file`'s own gate on the same path — so grep
          // answers a path the caller may not read exactly as read_file does,
          // and can never confirm the existence of one read_file would hide.
          // That ordering holds even when the stat itself failed: a denied path
          // gets the 403, never the filesystem's complaint about it.
          await assertCanRead(gate, searchRoot);
          if (kind === 'missing') throw notFound(searchRoot, 'Nothing to search');
          // A named text FILE is searched as a tree search searches it: by
          // ripgrep, from its folder, so it answers the same lines either way
          // (the valid UTF-8 lines of a file holding some that are not, and
          // nothing from one ripgrep finds binary). Any other file, and any
          // path that is not a regular file, is read through its reader,
          // exactly as read_file reads it, its text searched by the same
          // engine: a tree search would find nothing to walk and answer an
          // empty match list, which the caller cannot tell from "the pattern
          // is not in this file". A tmp ref is not in the checkout ripgrep
          // searches, so it is always read through its reader, its bytes from
          // the tmp resolver.
          const bytesOf = tmp
            ? (ref: string) => ctx.workspaceService.readTmpFile(ctx.user.id, ref)
            : fileBytes(fs);
          const found =
            (!tmp && readers.readerFor(searchRoot) instanceof TextReader
              ? await grepTextFile(look, searchRoot, search, max + 1, out)
              : null) ?? (await orNotFound(searchRoot, () => searchableText(bytesOf, searchRoot, docs), 'Nothing to search'));
          if (found.kind === 'text') {
            const [hits] = await search.matchingLines([found.text]);
            pushMatches(out, searchRoot, found.text, hits!);
          } else if (found.kind === 'no-text') {
            fileNote =
              `"${displayPath(searchRoot)}" has no searchable text — it is an image, binary content, or a document ` +
              'whose text could not be extracted. There were no matches because there was nothing to search, not ' +
              'because the pattern is absent.';
          }
        }
        const note =
          fileNote ??
          (docs.skippedUncached > 0
            ? `${docs.skippedUncached} document(s) (office/PDF/email files) were not searched: their text was not yet ` +
              `extracted and this call's extraction budget (${UNCACHED_DOCS_PER_GREP}) ran out. Re-run the ` +
              'same grep to extract and search the next batch.'
            : undefined);
        // One order whatever found the lines, then the cap: the first
        // `max_results` by path, then line.
        out.sort((x, y) => compareSearchPaths(x.path, y.path) || x.line - y.line);
        return {
          matches: out.slice(0, max),
          // Cut only when a match was left out, as a search of a default branch says it.
          truncated: out.length > max,
          ...(note !== undefined ? { note } : {}),
        };
      },
    });
  }

  // ── writes (through the lock/commit pipeline) ───────────────────────────
  mount({
    name: 'write_file',
    // A mode that is not one of the three answers `bad_mode`, which lists them.
    refusesItself: ['mode'],
    gated: true,
    description:
      'Write a workspace TEXT file. The change is committed + pushed as you. Returns `{ path, bytes, outcome }`, where `outcome` is ' +
      '`created`, `replaced` or `updated`.' +
      DEFAULT_BRANCH_IS_LIVE +
      UPLOAD_ROUTE_NOTE,
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: wsPath(kbDirName, 'Path'),
        content: str('Full file content.'),
        mode: WRITE_MODE_INPUT,
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'path', 'content'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        path: str('The path written (echoes the input).'),
        bytes: int('Number of bytes written.'),
        outcome: {
          type: 'string',
          enum: ['created', 'replaced', 'updated'],
          description: 'What the write did: `created` (nothing was there), `replaced` (`mode: overwrite` over an existing file), `updated` (`mode: update`).',
        },
        warnings: SAVE_WARNINGS_OUTPUT,
      },
      required: ['path', 'bytes', 'outcome'],
    },
    write: true,
    proposable: true,
    handler: async (a, ctx: ToolContext) => {
      assertNotDocumentEdit(readers, a.path as string);
      assertTextContent(a.path as string, a.content as string, 'content');
      // NB: this is a no-op for chat + `ontology_ingest` — it only bites when a
      // routine executor has explicitly restricted THIS session's `ctx.sessionId`
      // (today only `watchlist_check`, to `.html`). Unrestricted sessions pass straight
      // through (see `assertPathWritable`), so it does not limit other agents.
      writePolicy.assertPathWritable(ctx.sessionId, a.path as string);
      await assertAgentWriteAllowed(agentAccessGate, ctx, a.branch as string, a.path as string);
      const mode = modeOf(a);
      const fs = await ctx.getFilesystem(a.branch as string);
      await assertNotBinaryOverwrite(readers,a.path as string, fs);
      // The mode is judged AFTER the content gates, so a file the tools may
      // not write as text is still answered with the capability refusal that
      // names the tool to use instead — not with "it already exists".
      const decide = async (): Promise<WriteOutcome> =>
        decideWrite(mode, a.path as string, (await kindOf(fs, a.path as string)) !== null);
      // Judged twice, on purpose. This first verdict is the cheap one, taken
      // before any lock so an ordinary refusal never contends for one — but it
      // is a verdict about a path anyone may still change. The one the answer
      // carries is taken again inside `writeFile`, with the path's lock HELD
      // (`write: true` guarantees the locking filesystem; see
      // `batchLandingOf`): only there can `create` be sure it is not about to
      // replace a file a human editor saved a moment ago, and `update` sure it
      // is not recreating one somebody just deleted. A filesystem without the
      // hook runs no second verdict, so the preflight one stands.
      const preflight = await decide();
      let locked: WriteOutcome | null = null;
      const locking = fs as unknown as {
        writeFile(
          path: string,
          content: string,
          options: undefined,
          check: () => Promise<void>,
        ): Promise<void>;
      };
      await locking.writeFile(a.path as string, a.content as string, undefined, async () => {
        locked = await decide();
      });
      return {
        path: a.path,
        bytes: Buffer.byteLength(a.content as string, 'utf8'),
        outcome: (locked ?? preflight) as WriteOutcome,
        ...(await saveWarnings(ctx, a.path as string, a.content as string)),
      };
    },
  });

  mount({
    name: 'write_files',
    // A mode that is not one of the three answers `bad_mode`, which lists them.
    refusesItself: ['mode'],
    gated: true,
    description:
      'Batch-write many files in ONE commit — far faster than calling write_file once per file when ' +
      'creating many files at once (e.g. seeding a knowledge base). Each entry is `{ path, content }`, and the files it ' +
      'writes are committed + pushed together as you. Prefer this over many write_file ' +
      'calls. Text files only. ' +
      'Returns `{ count, files }`: one entry per REQUESTED path, in the order you gave them, each `{ path, outcome }` — ' +
      '`created` / `replaced` / `updated` for a path it wrote, or `refused` with `error` (the code) and `message` (why) for a ' +
      'path it could not. `count` is how many were written. A path it refuses — the mode said no, or the file is not text — ' +
      'does not stop the others; read `files` to see what landed.' +
      DEFAULT_BRANCH_IS_LIVE +
      UPLOAD_ROUTE_NOTE,
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        files: {
          type: 'array',
          description: 'Files to write; `mode` decides what each one may do at its path.',
          items: {
            type: 'object',
            properties: { path: wsPath(kbDirName, 'Path'), content: str('Full file content.') },
            required: ['path', 'content'],
            additionalProperties: false,
          },
        },
        mode: WRITE_MODE_INPUT,
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'files'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        count: int('Number of files written — the entries in `files` whose `outcome` is not `refused`.'),
        files: {
          type: 'array',
          description: 'One entry per REQUESTED path, in input order.',
          items: {
            type: 'object',
            properties: {
              path: str('The requested path (echoes the input).'),
              outcome: {
                type: 'string',
                enum: ['created', 'replaced', 'updated', 'refused'],
                description: 'What happened at this path. `refused` means nothing was written there and the file is untouched.',
              },
              error: str('Present when `outcome` is `refused`: the refusal code, such as `exists`, `missing`, `binary_not_writable` or a code of the deployment\'s own write check.'),
              message: str('Present when `outcome` is `refused`: the full refusal, the same one write_file would have given.'),
            },
            required: ['path', 'outcome'],
          },
        },
        warnings: BATCH_SAVE_WARNINGS_OUTPUT,
      },
      required: ['count', 'files'],
    },
    write: true,
    proposable: true,
    handler: async (a, ctx: ToolContext) => {
      const files = (a.files as Array<{ path: string; content: string }>) ?? [];
      // The mode is judged before anything else, so an empty batch with a mode
      // that is not one answers `bad_mode` like any other call would.
      const mode = modeOf(a);
      if (files.length === 0) return { count: 0, files: [] };
      // The POLICY gate still judges the whole batch: a restricted run is a
      // call that should not have been made at all, not a per-path outcome.
      // The write hook is asked PER PATH, below, so a path it refuses is that
      // path's outcome and the rest of the batch still lands. What a single
      // FILE is (not text) or what its path already holds (the mode) is
      // decided per path too.
      for (const f of files) writePolicy.assertPathWritable(ctx.sessionId, f.path);
      const fs = await ctx.getFilesystem(a.branch as string);
      // `writeFiles` lands the batch as one commit.
      const batching = await batchLandingOf(ctx, a.branch as string);
      const writes: { path: string; content: string }[] = [];
      const outcomes: Record<string, unknown>[] = [];
      /** The `files` entry for `writes[i]`, so the re-judgement can revise it. */
      const entryOf: Record<string, unknown>[] = [];
      /** Record on `entry` that this path was refused, as write_file would say it. */
      const refuse = (entry: Record<string, unknown>, err: unknown): void => {
        if (!(err instanceof ToolError)) throw err;
        const details = (err.details ?? {}) as { code?: string; kind?: string };
        entry.outcome = 'refused';
        entry.error = details.code ?? details.kind ?? 'refused';
        entry.message = err.message;
      };
      for (const f of files) {
        const entry: Record<string, unknown> = { path: f.path };
        outcomes.push(entry);
        try {
          await assertAgentWriteAllowed(agentAccessGate, ctx, a.branch as string, f.path);
        } catch (err) {
          // A DELIBERATE refusal by the deployment's write hook is this path's
          // outcome and no more: its message is what the caller is meant to
          // read, and one refused path must not take the others down. Anything
          // else the hook throws is not a verdict — it is the gate itself
          // failing — so `refuse` rethrows it and the whole batch fails loudly,
          // exactly as it does in `write_file`.
          refuse(entry, err);
          continue;
        }
        try {
          assertNotDocumentEdit(readers, f.path);
          assertTextContent(f.path, f.content, 'content');
          await assertNotBinaryOverwrite(readers, f.path, fs);
          // An earlier entry in this same batch counts as existing: two `create`
          // entries for one path are a mistake the commit would otherwise hide.
          const exists = writes.some((w) => w.path === f.path) || (await kindOf(fs, f.path)) !== null;
          entry.outcome = decideWrite(mode, f.path, exists);
          writes.push({ path: f.path, content: f.content });
          entryOf.push(entry);
        } catch (err) {
          refuse(entry, err);
        }
      }
      // The same mode gate again, run by `writeFiles` once EVERY path's lock is
      // held — the verdict the answer carries, for the reason write_file states
      // above. `pending` is this batch's writes in the order they were handed
      // over, so `pending[i]` is `writes[i]` and `entryOf[i]` is its `files`
      // entry. A path whose verdict changed under the lock is dropped from the
      // batch and reported refused, leaving the rest of the batch to land.
      const recheck = async (
        pending: readonly { path: string; content: string }[],
      ): Promise<{ path: string; content: string }[]> => {
        const kept: { path: string; content: string }[] = [];
        for (let i = 0; i < pending.length; i++) {
          const entry = entryOf[i];
          try {
            const exists =
              kept.some((k) => k.path === pending[i].path) || (await kindOf(fs, pending[i].path)) !== null;
            entry.outcome = decideWrite(mode, pending[i].path, exists);
            kept.push(pending[i]);
          } catch (err) {
            refuse(entry, err);
          }
        }
        return kept;
      };
      if (writes.length > 0) {
        await batching.writeFiles(writes, `Write ${writes.length} file(s)`, [], recheck);
      }
      // Only the content that actually landed is checked: a refused entry wrote
      // nothing, and a path the batch names twice (which `overwrite` allows) is
      // judged by its LAST landed entry — the earlier one is not in the branch,
      // so warning about it would describe text nobody can find. `outcomes[i]`
      // is the entry for `files[i]`. One catalog read for the whole batch.
      const landed: number[] = [];
      for (let i = 0; i < files.length; i++) {
        if (outcomes[i].outcome === 'refused') continue;
        if (files.some((f, j) => j > i && f.path === files[i].path && outcomes[j].outcome !== 'refused')) continue;
        landed.push(i);
      }
      const warnings: (SkillSaveWarning & { path: string })[] = [];
      if (skillSaveCheck && landed.length > 0) {
        const perFile = await skillSaveCheck.checkSaves(ctx.user.email, landed.map((i) => files[i]));
        landed.forEach((i, k) => {
          warnings.push(...(perFile[k] ?? []).map((w) => ({ path: files[i].path, ...w })));
        });
      }
      return {
        count: outcomes.filter((o) => o.outcome !== 'refused').length,
        files: outcomes,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  });

  mount({
    name: 'edit_file',
    gated: true,
    description:
      'Replace an exact string in a workspace TEXT file. `old_string` must appear exactly once unless `replace_all`. Committed + pushed as you.' +
      DEFAULT_BRANCH_IS_LIVE +
      UPLOAD_ROUTE_NOTE,
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: wsPath(kbDirName, 'Path'),
        old_string: str('Exact text to replace (include enough context to be unique).'),
        new_string: str('Replacement text.'),
        replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring a unique match.' },
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'path', 'old_string', 'new_string'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: { path: str('The path edited (echoes the input).'), replaced: int('Number of occurrences replaced.'), warnings: SAVE_WARNINGS_OUTPUT },
      required: ['path', 'replaced'],
    },
    write: true,
    proposable: true,
    handler: async (a, ctx: ToolContext) => {
      assertNotDocumentEdit(readers, a.path as string);
      assertTextContent(a.path as string, a.new_string as string, 'new_string');
      writePolicy.assertPathWritable(ctx.sessionId, a.path as string);
      await assertAgentWriteAllowed(agentAccessGate, ctx, a.branch as string, a.path as string);
      // Its answers ("not found", "appears N times") are read off the file's
      // bytes, so a caller who may not read the file is refused before the
      // first read, as `read_file` refuses it.
      await notifyAgentRead(agentAccessGate, ctx, a.branch as string, a.path as string);
      await assertCanRead(readGateFor(a.branch as string, ctx), a.path as string);
      const fs = await ctx.getFilesystem(a.branch as string);
      const path = a.path as string;
      const oldStr = a.old_string as string;
      const newStr = a.new_string as string;
      // Everything the tool decides about the file, asked of the one reading
      // taken under the lock (below): may these bytes be edited as text at
      // all, is `old_string` there, is it unique, and what the file becomes.
      // `split`/`join`, not `String.replace`, which reads `$&`, `$'`, `` $` ``
      // and `$$` in `new_string` as patterns and writes something the caller
      // never sent.
      const edit = (existing: Buffer): { updated: string; replaced: number } => {
        assertBytesTextEditable(readers, path, existing);
        const text = asText(existing);
        const pieces = oldStr ? text.split(oldStr) : [text];
        const count = pieces.length - 1;
        if (count === 0) throw new ToolError('old_string not found in the file.', 400);
        if (count > 1 && a.replace_all !== true) {
          throw new ToolError(`old_string appears ${count} times — add more context to make it unique, or set replace_all.`, 400);
        }
        return { updated: pieces.join(newStr), replaced: count };
      };
      // The verdict is taken ONLY with the path's lock HELD, over the bytes
      // read there (the locking filesystem: see `batchLandingOf`). Two
      // reasons, one per thing the lock does first:
      // - Acquiring it is the write gate. A caller it refuses gets that one
      //   refusal whatever `old_string` is, and a caller who finds the path
      //   locked is told so, not whether the text is there. (A caller who may
      //   not read the file was refused above, before any read.)
      // - Read, verdict and write are one step nobody can get between. Taken
      //   before the lock, two callers replacing the same text — two runners
      //   claiming a work item by filling its empty owner field — were BOTH
      //   told their edit landed, and the second overwrote the first.
      // No path reads without the lock: the method is called unconditionally,
      // as `write_file` and `write_files` call theirs, so a filesystem without
      // it fails before anything is read.
      const locking = fs as unknown as {
        rewriteFile(path: string, rewrite: (current: Buffer | null) => string): Promise<void>;
      };
      // Assigned inside the rewrite, which runs before it returns.
      let result!: { updated: string; replaced: number };
      await locking.rewriteFile(path, (current) => {
        if (current === null) throw notFound(path);
        result = edit(current);
        return result.updated;
      });
      return { path, replaced: result.replaced, ...(await saveWarnings(ctx, path, result.updated)) };
    },
  });

  mount({
    name: 'delete_file',
    gated: true,
    description:
      'Delete ONE workspace file. Committed + pushed as you. Its folder stays, even when this was its last file. Files only: a folder is refused with a pointer to `delete_folder`.' +
      DEFAULT_BRANCH_IS_LIVE,
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: wsPath(kbDirName, 'Path to the file'),
        permanently: {
          type: 'boolean',
          description: PERMANENTLY_INPUT,
        },
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'path'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        path: str('The path deleted (echoes the input).'),
        deleted: { type: 'boolean', description: 'Always true on success.' },
        permanently: { type: 'boolean', description: 'Present and true when the file was also removed from the object storage for good.' },
      },
      required: ['path', 'deleted'],
    },
    write: true,
    proposable: true,
    handler: async (a, ctx: ToolContext) => {
      // A delete carries no bytes from anywhere else — it removes a node — so
      // it goes to the READ hook, like a read, not the write hook. The
      // extension policy DOES apply though: a dashboard-only run must not
      // delete graph `.md` nodes.
      const path = a.path as string;
      const branch = a.branch as string;
      writePolicy.assertPathWritable(ctx.sessionId, path);
      await notifyAgentRead(agentAccessGate, ctx, branch, path);
      const fs = await ctx.getFilesystem(branch);
      assertPlainPath(path);
      const root = await workspaceRoot(branch, ctx);
      if (await isSymlinkAt(root, path)) throw new ToolError(linkRefusal(path), 400);
      if ((await kindOf(fs, path)) === 'folder') {
        throw new ToolError(`"${path}" is a folder, not a file — use delete_folder to delete it and the files under it.`, 400);
      }
      const onDisk = await onDiskSpelling(root, path);
      const refused = fileDeleteRefusal(onDisk);
      if (refused !== undefined) throw new ToolError(refused, 400);
      await assertNoSymlinkOnPath(root, path, true);
      if ((await writeBlocked(branch, ctx, [path])).length > 0) throw await writeRefusal(branch, ctx, path);
      // Asked for before the delete (afterwards nothing is at the path), run after it.
      const forGood = a.permanently === true ? await ctx.workspaceService.permanentRemovalOf(workspaceIdForBranch(branch), path) : null;
      if (a.permanently === true && forGood === null) throw new ToolError(notInObjectStorage(path), 400, { kind: 'not-in-object-storage', path });
      await orNotFound(path, () => fs.deleteFile(path), 'Nothing to delete');
      // At once: once the file is deleted nothing else finds what to remove from the storage.
      await forGood?.();
      // Deleting content is not deleting structure: an emptied folder stays.
      await keepFolderOf(fs, ctx, branch, path, kbDirName);
      return { path, deleted: true, ...(forGood ? { permanently: true } : {}) };
    },
  });

  mount({
    name: 'delete_folder',
    gated: true,
    description:
      'Delete a workspace FOLDER and every file under it, at any depth; the whole folder lands as ONE committed + pushed change as you — all of it or none of it — then the empty folder is removed. This is the one way a folder goes away: the folder that held it stays, even if this was all it had, and a folder holding nothing but its empty-folder placeholder counts as empty. ' +
      'The dry run answers `{ path, kind: "folder", descendants, files, filesTruncated, allowed, reason? }` — `descendants` is ' +
      'the file count, `files` names up to 100 of them — and a non-empty folder wants `confirm: true`. ' +
      'Beyond what the shared rules refuse, a folder HOLDING a symbolic link, or any file you may not write, is refused ' +
      '(the link itself is never removed), and a path that is a FILE ' +
      'is refused with a pointer to `delete_file`. You must be able to write the folder\'s own platform files too: they go ' +
      'with it in that same one change, so its files are never left ungoverned part-way.',
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: wsPath(kbDirName, 'Folder to delete'),
        dryRun: { type: 'boolean', description: 'Answer with the impact and change nothing.' },
        confirm: { type: 'boolean', description: 'Required to delete a non-empty folder. Set it only after a dry run.' },
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'path'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        path: str('The folder (echoes the input).'),
        kind: str('Always `folder`.'),
        descendants: int('Files under the folder at any depth.'),
        files: { type: 'array', items: { type: 'string' }, description: 'Up to 100 of those files.' },
        filesTruncated: { type: 'boolean', description: 'True when `files` does not name every file.' },
        allowed: { type: 'boolean', description: 'Whether the delete may run.' },
        reason: str('Why it may not, when `allowed` is false.'),
        dryRun: { type: 'boolean', description: 'True on a dry run.' },
        confirmationRequired: { type: 'boolean', description: 'True when the call stopped for want of `confirm: true`.' },
        message: str('One sentence on what happened (or did not).'),
        deleted: { type: 'boolean', description: 'True once the folder is gone.' },
      },
      required: ['path', 'kind', 'descendants', 'allowed'],
    },
    write: true,
    proposable: true,
    handler: async (a, ctx: ToolContext) => {
      const path = (a.path as string).replace(/\/+$/, '');
      const branch = a.branch as string;
      // The normaliser has already placed the path inside the repository; this
      // is the check that it really is in there before a folder is walked.
      assertInsideRepo(path, kbDirName);
      await notifyAgentRead(agentAccessGate, ctx, branch, path);
      const fs = await ctx.getFilesystem(branch);
      const kind = await kindOf(fs, path);
      if (kind === null) throw notFound(path, MISSING_LEAD.delete_folder);
      if (kind === 'file') {
        throw new ToolError(`"${path}" is a file, not a folder — use delete_file to delete it.`, 400);
      }
      const root = await workspaceRoot(branch, ctx);
      await assertNoSymlinkOnPath(root, path);
      /**
       * Everything the delete is judged on. `files` is every file that goes,
       * the empty-folder placeholders included; `content` leaves those out,
       * because a placeholder is never content — a folder holding nothing but
       * its placeholder is EMPTY, needs no confirmation, and reports no files.
       */
      const judge = async () => {
        const { files, links } = await filesUnder(fs, path);
        const content = files.filter((f) => !isFolderPlaceholder(f));
        // A restricted run is judged on what it would actually delete: the files.
        for (const f of files) writePolicy.assertPathWritable(ctx.sessionId, f);
        const managed = managedReason(await onDiskSpelling(root, path), 'folder', branch);
        const blocked = managed !== undefined ? [] : await writeBlocked(branch, ctx, [path, ...files]);
        const linked = managed === undefined && links.length > 0 ? linksRefusal(path, links) : undefined;
        const reason = managed ?? linked ?? (blocked.length > 0
          ? `You may not write ${blocked.length === 1 ? `"${blocked[0]}"` : `${blocked.length} of the paths, e.g. "${blocked[0]}"`}, so the folder cannot be deleted.`
          : undefined);
        const impact = {
          path,
          kind: 'folder' as const,
          descendants: content.length,
          files: content.slice(0, LISTED_FILES_CAP),
          filesTruncated: content.length > LISTED_FILES_CAP,
          allowed: reason === undefined,
          ...(reason !== undefined ? { reason } : {}),
        };
        return { files, content, managed, linked, blocked, impact };
      };
      if (a.dryRun === true) return { ...(await judge()).impact, dryRun: true };

      // The real delete runs in the folder's TURN, judged again inside it: an
      // emptied folder being kept (`keepFolderOf`, which takes the turn of
      // the folder it keeps) can never write its placeholder into this folder
      // after the files below were enumerated, and so bring it back.
      const outcome = await ctx.workspaceService.withFolderTurn(workspaceIdForBranch(branch), path, async () => {
        const { files, content, managed, linked, blocked, impact } = await judge();
        if (managed !== undefined) throw new ToolError(managed, 400);
        if (linked !== undefined) throw new ToolError(linked, 400);
        if (blocked.length > 0) throw await writeRefusal(branch, ctx, blocked[0], blocked[0] === path ? 'dir' : 'file');
        if (content.length > 0 && a.confirm !== true) {
          return {
            ...impact,
            confirmationRequired: true,
            deleted: false,
            message: `Nothing was deleted: "${path}" holds ${content.length} ${content.length === 1 ? 'file' : 'files'}, so deleting it requires confirm: true.`,
          };
        }
        // ONE commit for the whole folder, through the branch's batch
        // (`batchLandingOf`): `writeFiles` takes every path's lock BEFORE
        // touching disk, deletes inside those locks and commits the set as a
        // single change (fail-closed: a refusal commits nothing). A folder
        // therefore never half-disappears. Its `access.md` goes with it, which
        // the last argument says. The placeholders go too: this is the one
        // operation that removes a folder.
        if (files.length > 0) {
          const batch = await batchLandingOf(ctx, branch);
          await batch.writeFiles([], `Delete ${path} and its ${content.length} file(s)`, files, undefined, undefined, true);
        }
        // Git tracks no folders: once the files are gone, the shells left on
        // disk are swept so the folder stops appearing in listings. Only empty
        // folders go, so a file a concurrent writer just dropped in survives.
        // A draft with no checkout has no folders of its own to sweep: a folder goes with its last file.
        if (!root.files) await removeEmptyDirs(join(root.root, path));
        return {
          ...impact,
          deleted: true,
          message: `Deleted "${path}" and its ${content.length} ${content.length === 1 ? 'file' : 'files'}.`,
        };
      });
      // The folder that HELD this one is not being deleted: if this was all it
      // had, it stays, with its placeholder. Outside the turn above — the
      // parent's turn overlaps it, and a folder turn is never nested.
      if (outcome.deleted) await keepFolderOf(fs, ctx, branch, path, kbDirName);
      return outcome;
    },
  });

  mount({
    name: 'mkdir',
    gated: true,
    description: 'Create a directory (recursive). It lists as an empty folder and persists in git until it is deleted explicitly.',
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: wsPath(kbDirName, 'Directory to create'),
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'path'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: { path: str('The directory created (echoes the input).'), created: { type: 'boolean', description: 'Always true on success.' } },
      required: ['path', 'created'],
    },
    write: true,
    proposable: true,
    handler: async (a, ctx: ToolContext) => {
      writePolicy.assertPathWritable(ctx.sessionId, a.path as string);
      await assertAgentWriteAllowed(agentAccessGate, ctx, a.branch as string, a.path as string);
      await (await ctx.getFilesystem(a.branch as string)).mkdir(a.path as string, { recursive: true });
      return { path: a.path, created: true };
    },
  });

  mount({
    name: 'move_file',
    gated: true,
    // A plain string again: what refuses a move names the guide, and that is in
    // the shared rules now, which are rebuilt from the layout where they live.
    description:
      'Move or rename a workspace FILE or FOLDER; a folder moves recursively, with everything under it. `dest` is the full new path, not the folder to move into. Committed + pushed as you. ' +
      'The destination must not exist — a move never overwrites a file or merges into a folder. Access follows the ' +
      'DESTINATION folder, so a move can change who may open or edit the file. You must be able to read what moves and the folder it lands in, ' +
      'or it is refused as read_file refuses. The dry run answers ' +
      '`{ src, dest, kind, descendants, access: { before, after }, accessChanges, holderChanges?, allowed, reason? }`: your own ' +
      'access at both ends, and who else loses or gains it. A move that changes either wants `confirm: true`; tell the person ' +
      'who loses and who gains before you confirm. ' +
      'Links are rewritten by default, in one commit with the move: those in the moved files and those in other markdown files pointing at them (`links` reports them). `rewriteLinks: false` turns that off. Path mentions in plain prose or code are never changed.',
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        src: wsPath(kbDirName, 'Source path (file or folder)'),
        dest: wsPath(kbDirName, 'Destination path — the full new path; must not exist yet'),
        dryRun: { type: 'boolean', description: 'Answer with the impact and change nothing.' },
        confirm: { type: 'boolean', description: 'Required when the move changes your access or anyone else\'s. Set it only after a dry run.' },
        rewriteLinks: { type: 'boolean', description: 'Rewrite the links into, out of and between the moved files (default true). `false` moves without touching any link.' },
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'src', 'dest'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        src: str('Source path (echoes the input).'),
        dest: str('Destination path (echoes the input).'),
        kind: str('`file` or `folder`.'),
        descendants: int('Files that move: 1 for a file, the file count under a folder.'),
        access: { type: 'object', description: 'Your `{ read, write, download, owner }` at the source (`before`) and at the destination once the move has landed (`after`). The access rules of what moves go with it.' },
        accessChanges: { type: 'boolean', description: 'True when any of your verdicts differs between `before` and `after`.' },
        holderChanges: {
          type: 'object',
          description:
            'Who loses and who gains opening (`read`) or editing (`write`) it once the move has landed: `{ lose, gain }`, each ' +
            '`[{ kind, name, email?, verb }]` with `kind` `group`, `role`, `plugin` or `person`. Absent when nobody\'s access changes.',
        },
        allowed: { type: 'boolean', description: 'Whether the move may run.' },
        reason: str('Why it may not, when `allowed` is false.'),
        dryRun: { type: 'boolean', description: 'True on a dry run.' },
        confirmationRequired: { type: 'boolean', description: 'True when the call stopped for want of `confirm: true`.' },
        message: str('One sentence on what happened (or did not).'),
        moved: { type: 'boolean', description: 'True once the move landed.' },
        links: {
          type: 'object',
          description:
            'The link rewrite, the same on a dry run and on the move: `{ filesEdited, linksRewritten, edits: [{ path, from, to }] (the first 100), ' +
            'notRewritten: [{ path, reason, links }], unsearched? }`. Absent with `rewriteLinks: false`.',
        },
      },
      required: ['src', 'dest', 'moved'],
    },
    write: true,
    proposable: true,
    handler: async (a, ctx: ToolContext) => {
      // Without trailing slashes: every path under a folder is derived from
      // these by prefix, and `filesUnder` names children without the slash.
      const src = (a.src as string).replace(/\/+$/, '');
      const dest = (a.dest as string).replace(/\/+$/, '');
      const branch = a.branch as string;
      // A move CARRIES the source content into the destination, so BOTH ends
      // go to the write hook (unlike a plain delete, which moves no content).
      // Ask about both BEFORE touching disk, so a refused end can't leave the
      // source already deleted.
      await assertAgentWriteAllowed(agentAccessGate, ctx, branch, src);
      await assertAgentWriteAllowed(agentAccessGate, ctx, branch, dest);
      // What moves and the folder it lands in must both be readable to the
      // caller, refused as read_file refuses them, on every branch: a move
      // preview reads both ends (the caller's own verdicts there, who else is
      // affected), and the folder's rules are what the names are made of. The
      // verdict comes BEFORE every other look, so neither end's existence is
      // told to someone who may not know it. The deployment's read hook is
      // asked first, as read_file asks it, and its refusal is the answer: a
      // move the hook would not let read is not previewed at all, since even
      // "this move asks for confirm" would tell what the comparison found. A
      // folder the caller may read moves with everything in it, files they
      // may not read included: those travel, they are not read.
      const destFolder = dest.slice(0, dest.lastIndexOf('/'));
      await notifyAgentRead(agentAccessGate, ctx, branch, src);
      await notifyAgentRead(agentAccessGate, ctx, branch, destFolder);
      const gate = readGateFor(branch, ctx);
      await assertCanRead(gate, src);
      await assertCanRead(gate, destFolder);
      const fs = await ctx.getFilesystem(branch);
      const root = await workspaceRoot(branch, ctx);
      // Before the kind check, which stats THROUGH a link: a dangling link at
      // `src` would otherwise be answered "does not exist".
      await assertNoSymlinkOnPath(root, src);
      await assertNoSymlinkOnPath(root, dest);
      const kind = await kindOf(fs, src);
      if (kind === null) throw notFound(src, 'Nothing to move');
      const srcFiles = kind === 'folder' ? (await filesUnder(fs, src)).files : [src];
      // A restricted run is judged on what it would actually write: each file
      // at its old and its new path, not an extensionless folder path.
      for (const f of srcFiles) {
        writePolicy.assertPathWritable(ctx.sessionId, f);
        writePolicy.assertPathWritable(ctx.sessionId, dest + f.slice(src.length));
      }

      // `after` is the destination as it WILL be, with the rules of what
      // moves counted where it lands. See `accessAfter`.
      const [before, after] = await Promise.all([
        accessAt(branch, ctx, src),
        accessAfter(branch, ctx, src, dest),
      ]);
      const accessChanges = verbsDiffer(before, after);
      // Who ELSE gains or loses opening or editing it: the lists the app's move
      // confirmation shows people. The caller may read both ends (the hook and
      // the rules, gated above, as the app's route gates), so the names go to
      // them, and a change asks for `confirm`. Outside the repository no rules
      // travel.
      const fromRel = toKbRelative(src, kbDirName);
      const toRel = toKbRelative(dest, kbDirName);
      const changes = fromRel !== null && toRel !== null
        ? await accessControl.prospectiveHolderChanges(workspaceIdForBranch(branch), fromRel, toRel)
        : undefined;
      const othersChange = changes !== undefined && (changes.lose.length > 0 || changes.gain.length > 0);
      // The placeholder moves with its folder, but it is never content.
      const descendants = srcFiles.filter((f) => !isFolderPlaceholder(f)).length;
      // Neither end may be the platform's own: a move neither takes a platform
      // item away nor makes one. The source end is judged here; the destination
      // end waits for the write verdict below, because reading it at all is
      // what the caller has to have earned.
      // In a draft, what has access rules of its own stays where it is too.
      const srcManaged =
        managedReason(await onDiskSpelling(root, src), kind, branch) ??
        (fromRel !== null ? await ruledMoveInDraft(accessControl, kb, workspaceIdForBranch(branch), fromRel) : undefined);
      // A folder move deletes every file under `src` and creates it again under
      // `dest`, so every one of them is judged at both paths — a file its own
      // rules deny you is not carried off because its folder is writable. The
      // lock gate locks only the two folder paths, so this is the check.
      const destFiles = srcFiles.map((f) => dest + f.slice(src.length));
      // The write verdict comes FIRST, before anything that looks at the
      // destination. "A file named Notes.md already exists in Sales." is a
      // fact about a folder, and on a protected branch a caller who may not
      // write there must not learn it from a refusal — answering existence
      // first would make this tool an existence oracle for folders whose
      // contents the caller cannot otherwise see. A source the platform owns
      // is refused on the source alone and needs no destination at all.
      const blocked = srcManaged !== undefined
        ? []
        : await writeBlocked(branch, ctx, [src, dest, ...srcFiles, ...destFiles]);
      const mayReadDestination = blocked.length === 0;
      const destOnDisk = mayReadDestination ? await onDiskSpelling(root, dest) : dest;
      const destManaged = mayReadDestination ? managedReason(destOnDisk, kind, branch) : undefined;
      const occupiedBy = srcManaged === undefined && mayReadDestination
        ? await existingAt(root, dest, src)
        : null;
      const collision = occupiedBy !== null;
      // Checked after the collision: onto an existing platform file, "already
      // exists" is the plainer answer.
      const createsManaged = srcManaged !== undefined || collision || destManaged === undefined
        ? undefined
        : isGitMetadata(destOnDisk)
          ? destManaged
          : kind === 'file'
            ? isAccessFile(destOnDisk) ? ACCESS_FILE_REFUSAL : platformFileCreationRefusal(destOnDisk)
            : `"${destOnDisk}" is a platform folder; a move cannot create one.`;
      const managedWhy = srcManaged ?? createsManaged;
      const managed = managedWhy !== undefined;
      // Same order as the checks above: the write refusal outranks every
      // answer that had to look at the destination to be written.
      const reason = managed
        ? managedWhy
        : blocked.length > 0
          ? `You may not write ${blocked.length === 1 ? `"${blocked[0]}"` : `${blocked.length} of the paths, e.g. "${blocked[0]}"`}, so the move cannot run.`
          : occupiedBy !== null
            ? entryExistsMessage(occupiedBy, dest)
            : undefined;
      // The links are planned only for a move that may run: a refused one
      // reads no page. The plan is the same on a dry run and on the move.
      const rewriteLinks = a.rewriteLinks !== false;
      const linkPlan = rewriteLinks && reason === undefined
        ? await planMoveLinks({
          src,
          dest,
          branch,
          kbDirName,
          // A root link names a file by its space (D31); this handler's paths are the repository's.
          rooted: ctx.spacePaths ? { read: ctx.spacePaths.inward, write: ctx.spacePaths.outward } : undefined,
          allFiles: await (async () => {
            const { files, links } = await filesUnder(fs, kbDirName);
            const symlinks = new Set(links);
            return files.filter((f) => !symlinks.has(f));
          })(),
          canRead: (paths) => resolveReadableMap(
            (wid, email, rels) => accessControl.canReadBatch(wid, email, rels),
            workspaceIdForBranch(branch),
            ctx.user.email,
            kbDirName,
            paths,
          ),
          writeBlocked: (paths) => writeBlocked(branch, ctx, paths),
          // Through the guarded filesystem the tools read with, never the raw
          // disk: a page replaced by a link since the listing is refused there
          // instead of read through to wherever the link points.
          readText: async (p) => String(await fs.readFile(p, { encoding: 'utf8' })),
          // The read hook, for every page the answer would NAME — an edited
          // one, one left with its links listed — and for no page merely
          // searched: naming is the disclosure, and the hook's refusal makes
          // the page one the caller cannot read, covered by the one sentence.
          readRefused: async (path) => {
            try {
              await notifyAgentRead(agentAccessGate, ctx, branch, path);
              return false;
            } catch {
              return true;
            }
          },
          // The write hook, for a page the move would edit, at its post-move path.
          writeRefusal: async (_lockAt, path) => {
            try {
              await assertAgentWriteAllowed(agentAccessGate, ctx, branch, path);
              return null;
            } catch (err) {
              return `refused: ${err instanceof Error ? err.message : String(err)}`;
            }
          },
        })
        : undefined;
      const moveReason = reason ?? linkPlan?.overCap;
      const impact = {
        src,
        dest,
        kind,
        descendants,
        access: { before, after },
        accessChanges,
        ...(othersChange ? { holderChanges: changes } : {}),
        allowed: moveReason === undefined,
        ...(moveReason !== undefined ? { reason: moveReason } : {}),
        ...(linkPlan ? { links: linkPlan.report } : {}),
      };
      if (a.dryRun === true) return { ...impact, dryRun: true, moved: false };
      if (managed) throw new ToolError(reason!, 400);
      // A folder move is judged on its two folder paths and every file under
      // them: a refusal on one of the folder paths says so, because a folder
      // directly under a root is proposable where a file there is not.
      if (blocked.length > 0) {
        const folderPath = kind === 'folder' && (blocked[0] === src || blocked[0] === dest);
        throw await writeRefusal(branch, ctx, blocked[0], folderPath ? 'dir' : 'file');
      }
      if (collision) throw new ToolError(reason!, 409);
      if (linkPlan?.overCap !== undefined) throw new ToolError(linkPlan.overCap, 400);
      if ((accessChanges || othersChange) && a.confirm !== true) {
        const why = [
          ...(accessChanges ? [`your access at "${dest}" differs from "${src}"`] : []),
          ...(othersChange ? ['it changes who else may open or edit it (`holderChanges`)'] : []),
        ];
        return {
          ...impact,
          confirmationRequired: true,
          moved: false,
          message: `Nothing was moved: ${why.join(', and ')}, so this move requires confirm: true.`,
        };
      }
      // The look above is what produces the sentence; the filesystem's own
      // no-replace move is what guarantees it. A destination created between
      // the two — by another agent, or by the sidebar, which moves without
      // taking this lock — comes back here as a refusal, not an overwrite.
      if (linkPlan === undefined) {
        await asEntryExists(() => fs.moveFile(src, dest));
      } else {
        // The move and every link edit, one commit. Under the locks, each page
        // is checked to still hold the bytes its edit was computed from.
        const edits = linkPlan.edits.map((e) => ({ path: e.path, lockAt: e.lockAt, content: e.content }));
        const check = async () => {
          for (const e of linkPlan.edits) {
            const now = await fs.readFile(e.lockAt, { encoding: 'utf8' }).then(String, () => null);
            if (now !== e.original) {
              throw new ToolError(`"${e.lockAt}" changed while the move was being planned, so nothing was moved. Run the move again.`, 409);
            }
          }
        };
        const summary = `Move ${src} to ${dest}`.slice(0, 200);
        const locking = fs as LocalFilesystem & { moveWithEdits?: LockingFilesystem['moveWithEdits'] };
        try {
          if (typeof locking.moveWithEdits === 'function') {
            await asEntryExists(() => locking.moveWithEdits!(src, dest, edits, summary, check));
          } else {
            // A filesystem without the one-commit move (none the agent is
            // handed for writing): the move, then each edit.
            await check();
            await asEntryExists(() => fs.moveFile(src, dest));
            for (const e of edits) await fs.writeFile(e.path, e.content);
          }
        } catch (err) {
          if (err instanceof MoveLockedError || err instanceof MoveRacedError) throw new ToolError(err.message, 409);
          throw err;
        }
      }
      // Moving the last file — or a whole folder — out leaves the folder it
      // came from in place, like a delete.
      await keepFolderOf(fs, ctx, branch, src, kbDirName);
      return { ...impact, moved: true };
    },
  });

  mount({
    name: 'copy_file',
    gated: true,
    description:
      'Copy a workspace FILE to a new path. The destination must not exist — like a move, a copy never overwrites a file or a folder; to change what is in a file that already exists, write it. Committed + pushed as you. `src` may be a `__tmp__/<path>` ref to a file you staged in the workspace\'s tmp folder: the copy is how such a file is kept, as a normal repository file. ' +
      'Preflight first: `dryRun: true` changes nothing and answers `{ src, dest, kind, descendants, access: { before, after }, accessChanges, allowed, reason? }` — `access` is your own `{ read, write, download, owner }` at the source and at the destination AS IT WILL BE once the copy has landed, with the copy\'s own rules counted at its new place. ' +
      'Two exceptions to that shape: a destination you may not write gets the refusal (`allowed: false` with `reason`, and the access figures) with no `kind` and no `descendants`, because nothing about the source is read before that verdict; a source you may not read is refused as `read_file` refuses it.',
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        src: orTmpRef(wsPath(kbDirName, 'Source path')),
        dest: wsPath(kbDirName, 'Destination path — must not exist yet'),
        dryRun: { type: 'boolean', description: 'Answer with the impact and change nothing.' },
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'src', 'dest'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        src: str('Source path (echoes the input).'),
        dest: str('Destination path (echoes the input).'),
        kind: str('`file` or `folder` (dry run only; absent when `allowed` is false because you may not write the destination).'),
        descendants: int('Files the copy would carry: 1 for a file, the file count under a folder (dry run only; absent when `allowed` is false because you may not write the destination).'),
        access: { type: 'object', description: 'Your `{ read, write, download, owner }` at the source (`before`) and at the destination once the copy has landed (`after`) — dry run only.' },
        accessChanges: { type: 'boolean', description: 'True when any of your verdicts differs between `before` and `after` (dry run only).' },
        allowed: { type: 'boolean', description: 'Whether the copy may run (dry run only).' },
        reason: str('Why it may not, when `allowed` is false.'),
        dryRun: { type: 'boolean', description: 'True on a dry run.' },
        copied: { type: 'boolean', description: 'True once the copy landed; false on a dry run.' },
      },
      required: ['src', 'dest', 'copied'],
    },
    write: true,
    proposable: true,
    handler: async (a, ctx: ToolContext) => {
      // A copy CARRIES the source content into the destination, so BOTH ends
      // go to the write hook. Ask about both before touching disk. A tmp ref
      // is not a knowledge-base path, so only the destination is one to ask
      // about when the copy is out of the workspace's tmp folder.
      const fromTmp = isTmpRef(a.src);
      if (!fromTmp) writePolicy.assertPathWritable(ctx.sessionId, a.src as string);
      writePolicy.assertPathWritable(ctx.sessionId, a.dest as string);
      const branch = a.branch as string;
      if (!fromTmp) await assertAgentWriteAllowed(agentAccessGate, ctx, branch, a.src as string);
      await assertAgentWriteAllowed(agentAccessGate, ctx, branch, a.dest as string);
      const src = a.src as string;
      const dest = a.dest as string;
      // A copy lands bytes at a name of its own, so it is refused by the same
      // rule a move is: nothing already at `dest` is replaced. To put new
      // content into a file that exists, write it.
      //
      // The same plain-path rule a move applies to both its ends, applied
      // here because the look at the destination comes before the filesystem's
      // own containment check: a path with a `..` segment must not reach
      // `lstat` outside the workspace, even to be told a name is taken.
      assertPlainPath(dest);
      if (a.dryRun === true) return copyImpact(branch, ctx, src, dest);
      // The write verdict comes FIRST, for the reason `move_file` gives at
      // length: "already exists" is a fact about the destination folder, and a
      // caller who may not write there must not be told it. The lock gate
      // refuses this copy anyway — but only after the copy had already
      // answered, which is exactly the oracle.
      const blockedDest = await writeBlocked(branch, ctx, [dest]);
      if (blockedDest.length > 0) throw await writeRefusal(branch, ctx, blockedDest[0]);
      await assertCopySourceReadable(branch, ctx, src);
      const occupiedBy = await existingAt(await workspaceRoot(branch, ctx), dest);
      if (occupiedBy !== null) throw new ToolError(entryExistsMessage(occupiedBy, dest), 409);
      // The copy itself lands exclusively (`COPYFILE_EXCL`, under the
      // destination's lock), so a name taken between the look and the landing
      // is refused with the same sentence rather than overwritten.
      //
      // Absence is only asked about once the copy has FAILED, and after the
      // write verdict above: a caller who may not write here gets the same
      // `write-denied` whether the source is there or not, exactly as from
      // write_file, edit_file, move_file and delete_file. Probing the source up
      // front would put a 404 in front of that 403 and make the refusal report
      // whether a path the caller could not copy from exists.
      //
      // WHICH end the absence belongs to is then decided by probing the
      // SOURCE, as move_file probes its own. A copy has exactly two ends, and
      // the filesystem blames the source for both: `LocalFilesystem.copyFile`
      // re-throws every ENOENT as `FileNotFoundError(src)`, and a destination
      // segment that is a file escapes raw as ENOTDIR from the parent mkdir
      // (`existingAt` above reads that as "nothing there" and lets the copy
      // go on to say so). So a source that is really gone gets the 404 naming
      // the source; a source sitting right there means the absence was the
      // DESTINATION's, and it gets the same 404 naming the destination.
      // Neither may escape as a 500 — that is the answer whose message carries
      // the server's own absolute path. Anything that is not absence travels
      // on as it always did.
      const fs = await ctx.getFilesystem(branch);
      if (fromTmp) {
        await copyFromTmp(fs, branch, ctx, src, dest);
        return { src, dest, copied: true };
      }
      try {
        await asEntryExists(() => fs.copyFile(src, dest));
      } catch (err) {
        // The filesystem's own "that is a directory" becomes the sentence the
        // dry run predicts, instead of escaping as a 500 carrying the
        // server's absolute path.
        if ((err as { name?: string } | null)?.name === 'IsDirectoryError') {
          throw new ToolError(folderCopyRefusal(src), 400);
        }
        const missing = isAbsence(err) || (err as { name?: string }).name === 'FileNotFoundError';
        if (missing) {
          throw (await kindOf(fs, src)) === null
            ? notFound(src, 'Nothing to copy')
            : notFound(dest, 'Nowhere to copy to');
        }
        throw err;
      }
      return { src, dest, copied: true };
    },
  });

  mount({
    name: 'unzip',
    gated: true,
    description:
      'Extract a .zip already in the workspace (defaults to the zip\'s parent). Returns extracted files + skipped entries. Existing files are overwritten. ' +
      'The extracted files are committed and shared as one change, like any write; if someone is editing any of them, nothing is extracted. ' +
      'A `.bevelignore` in it lands with its files or nothing lands. An `access.md` in it is skipped and listed in `skipped`: access is changed in the Share dialog.',
    inputs: {
      type: 'object',
      properties: {
        branch: BRANCH_INPUT,
        path: wsPath(kbDirName, 'Path to the .zip archive'),
        destination: wsPath(kbDirName, "Directory to extract into (default: the zip's parent)"),
        sessionId: SESSION_ID_INPUT,
      },
      required: ['branch', 'path'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        destination: str('Directory the archive was extracted into.'),
        extracted: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative paths of the files written.' },
        skipped: {
          type: 'array',
          description: 'Entries that were not extracted, with the reason.',
          items: {
            type: 'object',
            properties: { path: str('Entry path inside the archive.'), reason: str('Why it was skipped (e.g. unsafe path, size cap).') },
            required: ['path', 'reason'],
          },
        },
      },
      required: ['destination', 'extracted', 'skipped'],
    },
    write: true,
    handler: async (a, ctx: ToolContext) => {
      const zipPath = a.path as string;
      // Opening the archive is a read of the archive, so the read hook hears
      // about it before a single entry is extracted out of it. Whether the
      // caller may read it is the judge's `archive`, which the extraction
      // asks before it reads a byte.
      await notifyAgentRead(agentAccessGate, ctx, a.branch as string, zipPath);
      const branch = a.branch as string;
      // The landing is the filesystem's batch: every entry's lock, then one
      // commit of them all as the person, so a `.bevelignore` that came in
      // the archive and the files beside it enter one commit together.
      // An `access.md` in the archive is skipped, with the lock's sentence.
      const landing = await batchLandingOf(ctx, branch);
      // A .zip that is not there is a missing PATH, not an unreadable archive:
      // the service now says so (PathNotFoundError) and the helper turns it
      // into the same 404 every other file tool answers. Only that declared
      // answer maps — a failure part-way through an extraction is not the
      // archive going missing.
      return orDeclaredNotFound(
        () =>
          ctx.workspaceService.unzipFile(
            workspaceIdForBranch(branch),
            zipPath,
            typeof a.destination === 'string' ? a.destination : undefined,
            agentArchiveJudge(ctx, branch),
            landing,
          ),
        'Nothing to extract',
      );
    },
  });

  // ── uploads (bytes that never pass through the model) ───────────────────
  //
  // The pair exists because MCP tool arguments are JSON. Every byte an agent
  // sends through `write_file` is first typed out by the model, which
  // truncates long files, mangles backslash and `\u` escapes, and cannot carry
  // a PNG at all. `request_file_upload` answers an address; the agent POSTs
  // the file (or one zip holding many) there with any HTTP client;
  // `apply_file_upload` lands it on a branch in one commit. The bytes go from
  // the agent's disk to the server's and never enter a prompt.
  //
  /**
   * `apply_file_upload`'s handler: resolve the stored bytes into one path per
   * file, judge each path, and land the survivors as ONE commit.
   *
   * Each path is put to the archive judge `unzip` uses too (`archiveEntryJudge`:
   * the path rules, the platform's rule files, the run's write policy and the
   * deployment's write hook, and — through each path's lock — the write rule
   * and read-before-write). The link rule and the `mode` are asked only under
   * the lock, after the lock's gates (unlike `write_files`, which also asks
   * the mode before), so a path those gates refuse is never answered
   * `symlink`, `exists` or `missing`. A path that fails one
   * is that path's outcome and no more, with one exception the judge decides:
   * when a `.bevelignore` of the upload will not land, nothing lands. An
   * `access.md` never lands: it is that path's own refusal. What is judged ONCE for the whole call is the destination —
   * a caller who may not write the folder at all gets one refusal naming the
   * change-request route, rather than the same refusal repeated per entry.
   */
  const applyFileUpload = async (
    a: Record<string, unknown>,
    ctx: ToolContext,
    uploads: AgentUploadStore,
  ): Promise<unknown> => {
    const branch = a.branch as string;
    const token = a.token;
    if (typeof token !== 'string' || token === '') {
      throw new ToolError(
        'Name the `token` `request_file_upload` answered with, after POSTing the file to its `uploadUrl`.',
        400,
        { code: 'token-required' },
      );
    }
    const mode = modeOf(a);
    const destination = (a.destination as string).replace(/\/+$/, '');
    assertInsideRepo(destination, kbDirName);
    // CLAIMED, not consumed: an apply refused whole (a protected destination,
    // an archive that will not open) leaves the token alive so the caller can
    // retry somewhere else rather than send the bytes again. The claim is what
    // keeps it single-use meanwhile — a second apply finds the token in use.
    const upload = await uploads.claim(token, ctx.user.id);
    let spent = false;
    try {
      const fs = await ctx.getFilesystem(branch);
      const root = await workspaceRoot(branch, ctx);
      // The destination, once, for the whole call. On a protected branch a
      // caller who may not write the folder gets the lock gate's own refusal —
      // which `rethrowAsWriteDenial` turns into `write-denied` with the
      // change-request steps — and nothing lands.
      const blockedDest = await writeBlocked(branch, ctx, [destination]);
      if (blockedDest.length > 0) throw await writeRefusal(branch, ctx, blockedDest[0], 'dir');
      if ((await kindOf(fs, destination)) === 'file') {
        throw new ToolError(
          `"${displayPath(destination)}" is a file, not a folder — \`destination\` names the folder the upload lands in.`,
          409,
          { code: 'not_a_folder' },
        );
      }

      // A single file larger than is held in memory is not read here: where
      // its path's files are kept in the file storage, the storage is sent it
      // from where it arrived, a part at a time, and the batch below lands
      // its address. Anywhere else such a file is held whole, as before, up
      // to what is ever read into memory.
      const largePath = `${destination}/${upload.filename}`;
      const incoming =
        upload.kind !== 'zip' && upload.bytes > MAX_UPLOAD_BYTES
          ? await ctx.workspaceService.incomingFileAt(workspaceIdForBranch(branch), largePath, upload.bytes, ctx.user)
          : null;
      if (!incoming && upload.kind !== 'zip' && upload.bytes > STORED_FILE_READ_MAX_BYTES) {
        throw new ToolError(
          `"${displayPath(largePath)}" cannot take a file larger than ${STORED_FILE_READ_MAX_BYTES / (1024 * 1024)} MB: ` +
            "only a file kept in the object storage may be larger, and this path's files are not kept there.",
          413,
          { code: 'too_large_for_path' },
        );
      }
      let kept: KeptIncomingFile | null = null;
      const planned = await planUpload(upload, destination, incoming !== null);
      const judge = agentArchiveJudge(ctx, branch);

      const writes: { path: string; content: Buffer }[] = [];
      const outcomes: Record<string, unknown>[] = [];
      /** The `files` entry of each write handed to the batch, so a verdict under the lock can revise it. */
      const entryOf = new Map<{ path: string; content: Buffer }, Record<string, unknown>>();
      /**
       * Record on `entry` that its path will not land, as `refuseEntry` says it
       * — an error that is no verdict about the path goes on, failing the whole
       * apply — and then let the judge say whether that refuses the upload.
       */
      const refuse = (entry: Record<string, unknown>, wsPath: string | null, err: unknown): void => {
        refuseEntry(entry, err);
        const whole = judge.skipped(wsPath, entry.path as string, err);
        if (whole) throw whole;
      };
      for (const item of planned) {
        const entry: Record<string, unknown> = { path: item.path };
        outcomes.push(entry);
        if (item.content === undefined) {
          const whole = judge.skipped(item.at ?? null, item.path, item.message);
          if (whole) throw whole;
          entry.outcome = 'refused';
          entry.error = item.error;
          entry.message = item.message;
          continue;
        }
        const wsPathOf = item.path;
        try {
          // The path rules (the git folder in any spelling, which a SINGLE
          // uploaded file's name has not met yet — `.git` is a name the upload
          // route's `validateFilename` accepts), the platform's rule files,
          // the write policy and the write hook.
          await judge.entry(wsPathOf, 'file');
          const write = { path: wsPathOf, content: item.content };
          writes.push(write);
          entryOf.set(write, entry);
        } catch (err) {
          if (err instanceof ArchiveRefusedError) throw err;
          refuse(entry, wsPathOf, err);
        }
      }

      // The link rule and the mode gate, asked only here: with every path's
      // lock held (for the mode, the reason `write_file` states at length),
      // and after the lock's own gates. A path the lock's gates refuse (the
      // write rule, read-before-write) is refused there (`refusedAtLock`) and
      // never reaches this, so a `symlink` or an `exists` answers only for a
      // path those gates let the caller change.
      // A path either refuses is dropped from the
      // batch and reported refused, leaving the rest to land — unless the
      // judge says it refuses the upload, which then refuses the batch
      // untouched.
      const recheck = async (
        pending: readonly { path: string; content: Buffer }[],
      ): Promise<{ path: string; content: Buffer }[]> => {
        const kept: { path: string; content: Buffer }[] = [];
        for (const write of pending) {
          const entry = entryOf.get(write) as Record<string, unknown>;
          try {
            // What is on disk at and above the target: a link already there
            // must not redirect these bytes, and the git folder is no target.
            // The one landing check `unzip` asks of each file under its lock.
            const obstacle = await landingObstacle(root.root, kbDirName, write.path, root.files ?? undefined);
            if (obstacle?.kind === 'link') {
              throw new ToolError(
                `"${write.path}" goes through the symbolic link "${obstacle.link}"; an upload never follows links.`,
                400,
                { code: 'symlink' },
              );
            }
            if (obstacle?.kind === 'git-internals') throw new GitInternalsError();
            // An earlier entry of this same upload counts as existing, as it
            // does in `write_files`: two `create` entries for one path are a
            // mistake the commit would otherwise hide.
            const exists =
              kept.some((k) => k.path === write.path) || (await kindOf(fs, write.path)) !== null;
            entry.outcome = decideWrite(mode, write.path, exists);
            kept.push(write);
          } catch (err) {
            refuse(entry, write.path, err);
          }
        }
        return kept;
      };
      // A path whose lock the lock's own gates refuse (the write rule, or
      // read-before-write) is that path's outcome, or the upload's when the
      // judge says so.
      const refusedAtLock = (wsPath: string, err: unknown): void => {
        judge.refusedAtLock(wsPath, err);
        for (const [write, entry] of entryOf) if (write.path === wsPath) refuse(entry, wsPath, err);
      };
      if (incoming && writes.length > 0) {
        const write = writes[0]!;
        const entry = entryOf.get(write) as Record<string, unknown>;
        try {
          // The mode, asked once ahead of the lock too: a file refused as `exists` or `missing` is not sent to the storage first.
          decideWrite(mode, write.path, (await kindOf(fs, write.path)) !== null);
          // BEFORE the path's lock is taken: a file of this size takes longer to send on than a lock is held for.
          kept = await incoming.keep({
            size: upload.bytes,
            bytes: async function* () {
              for await (const chunk of createReadStream(upload.absolutePath)) {
                // The claim on the token is not left to look abandoned while its bytes are still being read.
                await uploads.stillApplying(token);
                yield chunk as Buffer;
              }
            },
          });
          write.content = kept.line;
        } catch (err) {
          writes.length = 0;
          refuse(entry, write.path, err);
        }
      }
      /** Take the kept file out of the storage again, when nothing came to name it. */
      const discardKept = async (): Promise<void> => {
        await kept?.discard().catch((err: unknown) => log.warn(`could not discard the file kept for "${largePath}":`, { err }));
      };
      if (writes.length > 0) {
        // `writeFiles` lands the whole set as ONE commit and takes a Buffer as
        // content, so bytes reach disk exactly as they were sent — no text
        // decode anywhere on the way, which is what makes a PNG and a
        // backslash-heavy page land with the checksum they were uploaded with.
        const batching = await batchLandingOf(ctx, branch);
        // In the DESTINATION folder's TURN, which `delete_folder` takes over the
        // same subtree (and `keepFolderOf` with it). `writeFiles` creates the
        // destination, and any folder above a zip entry on the way to it, as
        // part of landing the batch — and a folder delete running between that
        // creation and the commit enumerates the folder's files BEFORE these
        // exist and then removes the folder they are landing in, which is an
        // answer saying `created` for bytes that are already gone. The turn is
        // taken OUTSIDE `writeFiles`, so it is held across the under-lock
        // recheck and the commit both, and in the same order the delete takes
        // its own (the folder's turn first, then each path's lock), which is
        // what keeps two callers from waiting on each other's half.
        try {
          const land = (): Promise<void> =>
            ctx.workspaceService.withFolderTurn(workspaceIdForBranch(branch), destination, async () => {
              await batching.writeFiles(writes, `Apply upload of ${writes.length} file(s)`, [], recheck, refusedAtLock);
            });
          // Only inside `naming` is the address taken as the file kept above, and not refused as one a caller wrote.
          await (kept ? kept.naming(land) : land());
          // Dropped under the lock (the mode, a link, the lock's own gates): nothing names what was kept.
          if (outcomes[0]?.outcome === 'refused') await discardKept();
        } catch (err) {
          if (!(err instanceof PushNeedsAgentResolutionError)) await discardKept();
          // The commit landed and only its push needs resolution, as
          // `unzipFile` treats it: the upload is landed, so its token is spent
          // as a landed apply's is, and the caller is told why sharing waits.
          if (err instanceof PushNeedsAgentResolutionError) {
            spent = true;
            await uploads.consume(token);
          }
          throw err;
        }
      }
      // The token is spent once an ANSWER exists, even an answer in which
      // every path was refused: the apply ran and said what happened at each
      // path, and re-running it would say the same. Only a refusal that landed
      // nothing AND answered nothing (thrown above) gives the token back; a
      // commit that landed with its push pending spends it (above).
      spent = true;
      await uploads.consume(token);
      const listed = a.all === true ? outcomes : outcomes.slice(0, APPLY_ANSWER_CAP);
      return {
        destination,
        count: outcomes.filter((o) => o.outcome !== 'refused').length,
        total: outcomes.length,
        files: listed,
        ...(listed.length < outcomes.length ? { truncated: true } : {}),
      };
    } finally {
      // A release that cannot be stored must not replace the apply's own
      // answer or refusal. The token then stays claimed: another apply of it
      // is refused until the token itself expires (up to fifteen minutes),
      // and the caller asks for a new one. Said in the log, so a token stuck
      // that way can be traced to this.
      if (!spent) {
        await uploads.release(token).catch((err: unknown) => {
          log.warn('could not release an upload after an apply that did not use it; it stays claimed until it expires:', { err });
        });
      }
    }
  };

  // Mounted only when the composition supplied a store — see the `uploads`
  // parameter. Core always does.
  if (uploads) {
    mount({
      name: 'request_file_upload',
      fileTool: false,
      description:
        // Within the description cap (`tool-registry/description-length.ts`):
        // why a file goes this way is one of the shared rules, and the header
        // spelling of the token is on the `uploadUrl` output, where the
        // address it changes is.
        'Ask for a one-time address to send FILE BYTES to, so their content never passes through this conversation. ' +
        'Use it for anything `write_file` cannot carry faithfully: a large file, a file full of backslashes or `\\u` ' +
        'escapes, a binary file (a PNG, a PDF, a zip), or many files at once (zip them). ' +
        'Returns `{ uploadUrl, token, expiresAt, expiresInSeconds, maxBytes }`. THEN: ' +
        '(1) POST the file as the raw request body to `uploadUrl` with `?filename=<name>` — ' +
        '`curl -X POST --data-binary @skill.zip "<uploadUrl>?filename=skill.zip"` — which answers what it received; ' +
        '(2) call `apply_file_upload` with the same `token`, a `branch` and a destination folder. ' +
        'One token carries one file or one zip, is bound to you and expires at `expiresAt`: an upload nobody applies ' +
        'by then is deleted, and one over `maxBytes` is refused when you send it, naming the limit.',
      inputs: { type: 'object', properties: {}, additionalProperties: false },
      outputs: {
        type: 'object',
        properties: {
          uploadUrl: str(
            'The absolute URL to POST the bytes to. Carries the token; add `?filename=<name>`. To keep the token out ' +
              'of a URL — when the command line you send from is logged or shared — POST to this address without its ' +
              'last (token) segment and send the token in an `x-upload-token` header instead.',
          ),
          token: str(
            'The token itself — what `apply_file_upload` takes, and what an `x-upload-token` header carries when you ' +
              'would rather it not sit in a URL. Treat it as a credential.',
          ),
          expiresAt: str(
            'ISO-8601 instant after which the token, and any bytes sent with it, are gone. A file still arriving then ' +
              'is kept, and can be applied for five minutes after it arrived.',
          ),
          expiresInSeconds: int('Seconds from now until `expiresAt`.'),
          maxBytes: int('The largest upload this deployment accepts, in bytes.'),
        },
        required: ['uploadUrl', 'token', 'expiresAt', 'expiresInSeconds', 'maxBytes'],
      },
      // A read-scoped caller has nothing to do with an upload token: the only
      // thing it unlocks is a write. Refused at the handler factory, by scope,
      // before the token is minted.
      write: true,
      handler: async (_a, ctx: ToolContext) => uploads.issue(ctx.user),
    });

    mount({
      name: 'apply_file_upload',
      // A mode that is not one of the three answers `bad_mode`, which lists them.
      refusesItself: ['mode'],
      gated: true,
      description:
        'Land a file you have already uploaded (see `request_file_upload`) in a folder on a branch, in ONE commit, as you. ' +
        'A single file lands under the name it was sent with; a zip lands as its entries, keeping their folder structure. ' +
        'Returns `{ destination, count, total, files }`: one entry per path, each `{ path, outcome }` — `created` / ' +
        '`replaced` / `updated`, or `refused` with `error` (the code) and `message` (why). `count` is how many of the ' +
        '`total` paths landed; `files` is cut to the first 25 unless you pass `all: true`. ' +
        'A refused path does not stop the others, except: a `.bevelignore` lands with its files or nothing lands, an `access.md` is never landed and is listed as skipped; ' +
        'and if someone is editing any of the paths, nothing lands. ' +
        'The token is single-use, spent by an apply that answers `files` (even with every path refused) or lands a commit, ' +
        'and refused if used twice, expired, or issued to somebody else. `mode` means what it means on `write_file`.',
      inputs: {
        type: 'object',
        properties: {
          branch: BRANCH_INPUT,
          token: str('The `token` from `request_file_upload`, after you have POSTed the file to its `uploadUrl`.'),
          destination: wsPath(kbDirName, 'Folder the upload lands in (created if it is not there yet)'),
          mode: WRITE_MODE_INPUT,
          all: {
            type: 'boolean',
            description:
              'List EVERY path in `files` instead of the first 25. `total` always says how many there were, so ask for ' +
              'all only when you need to read each outcome.',
          },
          sessionId: SESSION_ID_INPUT,
        },
        required: ['branch', 'token', 'destination'],
        additionalProperties: false,
      },
      outputs: {
        type: 'object',
        properties: {
          destination: str('The folder the upload was applied to (echoes the input).'),
          count: int('How many paths landed — the entries in `files` whose `outcome` is not `refused`.'),
          total: int('How many paths the upload held, whether or not `files` lists them all.'),
          files: {
            type: 'array',
            description: 'One entry per path, in the order the upload held them. Cut to 25 unless `all` was true.',
            items: {
              type: 'object',
              properties: {
                path: str('The workspace path this entry was judged at.'),
                outcome: {
                  type: 'string',
                  enum: ['created', 'replaced', 'updated', 'refused'],
                  description: 'What happened at this path. `refused` means nothing was written there.',
                },
                error: str('Present when `outcome` is `refused`: the refusal code — e.g. `exists`, `missing`, `invalid_entry`, `write-denied`.'),
                message: str('Present when `outcome` is `refused`: the full refusal, the same one `write_file` would have given.'),
              },
              required: ['path', 'outcome'],
            },
          },
          truncated: { type: 'boolean', description: 'True when `files` was cut: `total` is larger than what it lists. Pass `all: true` for the rest.' },
        },
        required: ['destination', 'count', 'total', 'files'],
      },
      write: true,
      // So a protected-branch refusal arrives as `write-denied`, with the
      // change-request steps, exactly as it does from write_file.
      proposable: true,
      handler: async (a, ctx: ToolContext) => applyFileUpload(a, ctx, uploads),
    });
  }

  // ── downloads (bytes that never pass through the model, the other way) ──
  // The twin of the upload pair: `read_file` answers content INTO the
  // conversation, so an agent that needs exact bytes on its own disk had no
  // way to get them. `request_file_download` judges every file on its own,
  // captures the ones that pass, and answers a one-time link per file (and a
  // zip per requested folder) that any HTTP client can fetch.

  /** The type a file's link answers with: the reader's, as `file_stat` reports it — but never active content. */
  const downloadContentType = (p: string, bytes: Buffer): string => {
    const reader = readers.readerFor(p);
    const mime = fileTypeOf(reader, p, needsContent(reader) ? bytes : undefined).mime;
    // SVG and HTML run scripts wherever they are opened — saved to disk and
    // re-opened under `file://`, too — so they go out as bytes, as the app's
    // own Download button sends them.
    return ACTIVE_CONTENT_TYPES.has(mime) ? 'application/octet-stream' : mime;
  };

  if (downloads) {
    mount({
      name: 'request_file_download',
      gated: true,
      description:
        'Copy knowledge-base files onto your own disk without their content passing through the conversation — the ' +
        'way out, as `request_file_upload` is the way in. Give `branch` and `paths` (files or folders). Every file, ' +
        'inside a folder too, is included only if you may read AND download it. Returns ' +
        '`{ expiresAt, expiresInSeconds, files: [{ path, bytes, sha256, downloadUrl }], folders: [{ path, bytes, ' +
        'downloadUrl, files }], refused: [{ path, reason }] }`: a link per file and per ' +
        `folder a zip at full repository paths (\`apply_file_upload\` it at \`${kbDirName}/\` to put them back). ` +
        'Fetch with `curl -o <name> "<downloadUrl>"` (or the address without its last segment and an ' +
        '`x-download-token` header). Each link lasts 15 minutes, serves the file as it is now and works ONCE; a ' +
        'file kept in the object storage gets the storage\'s own link, not one-time. ' +
        'Refused: `not found` (missing or unreadable; folders omit unreadable files), ' +
        '`download permission required`; no link when nothing is included. At most 500 MB per request.',
      inputs: {
        type: 'object',
        properties: {
          branch: BRANCH_INPUT,
          paths: {
            type: 'array',
            minItems: 1,
            items: { type: 'string' },
            description: `Files and folders to download, under \`${kbDirName}/\` (e.g. \`${kbDirName}/KnowledgeBase/Foo.md\`), with or without a leading slash — a path without that prefix is placed under \`${kbDirName}/\`.`,
          },
          sessionId: SESSION_ID_INPUT,
        },
        required: ['branch', 'paths'],
        additionalProperties: false,
      },
      outputs: {
        type: 'object',
        properties: {
          expiresAt: {
            type: ['string', 'null'],
            description: 'ISO-8601 instant after which every link of this answer is gone; null when no link was issued.',
          },
          expiresInSeconds: int('Seconds until `expiresAt`; 0 when no link was issued.'),
          files: {
            type: 'array',
            description: 'One entry per included file, each named once however many times it was asked for.',
            items: {
              type: 'object',
              properties: {
                path: str('The workspace path.'),
                bytes: int('Size in bytes.'),
                sha256: str('SHA-256 of the bytes the link serves, hex.'),
                downloadUrl: str('Link to the file itself.'),
              },
              required: ['path', 'bytes', 'sha256', 'downloadUrl'],
            },
          },
          folders: {
            type: 'array',
            description: 'One entry per requested folder that kept at least one file.',
            items: {
              type: 'object',
              properties: {
                path: str('The folder, as requested.'),
                bytes: int('Uncompressed total of the files in its zip.'),
                downloadUrl: str('One-time link to the zip.'),
                files: { type: 'array', items: { type: 'string' }, description: 'The workspace paths the zip holds.' },
              },
              required: ['path', 'bytes', 'downloadUrl', 'files'],
            },
          },
          refused: {
            type: 'array',
            description: 'Every path left out, with why.',
            items: {
              type: 'object',
              properties: { path: str('The path left out.'), reason: str('Why, in words.') },
              required: ['path', 'reason'],
            },
          },
        },
        required: ['expiresAt', 'expiresInSeconds', 'files', 'folders', 'refused'],
      },
      // A download is a READ: a read-only deployment still serves it. A
      // read-only CREDENTIAL may not take bytes out, though.
      write: false,
      writeScope: true,
      handler: async (a, ctx: ToolContext) => requestFileDownload(a, ctx, downloads),
    });
  }

  /** `request_file_download`'s handler: judge, capture, and issue the links. */
  async function requestFileDownload(
    a: Record<string, unknown>,
    ctx: ToolContext,
    store: IAgentDownloadStore,
  ): Promise<unknown> {
    const branch = a.branch as string;
    const raw = a.paths;
    if (!Array.isArray(raw) || raw.length === 0 || raw.some((p) => typeof p !== 'string' || p.trim() === '')) {
      throw new ToolError('Name at least one path to download in `paths`: an array of file and folder paths.', 400);
    }
    // At the cap, say so before a branch is resolved; the slot below counts again.
    await store.assertCanIssue(ctx.user);
    const refusedSpelling: { path: string; reason: string }[] = [];
    /**
     * The requested paths, by the branch they are read on. A path names its
     * space first, and each space is in a repository of its own or shares
     * one: a path is read on `branch` as its space's repository has it.
     * `outward` turns a path of that repository back into the one a caller
     * passes.
     */
    const groups = new Map<string, { branch: string; requested: string[]; outward: (p: string) => string }>();
    for (const p of raw as string[]) {
      try {
        // As written: a name may begin or end with a space, and trimming it
        // would ask for another file. A trailing slash is the one spelling
        // folded, so `Shared/` and `Shared` are one request, not two zips.
        const asked = normalizeWorkspacePath(p, kbDirName).replace(/\/+$/, '');
        if (!spaces) {
          const group = groups.get(branch) ?? { branch, requested: [], outward: (q: string) => q };
          group.requested.push(asked);
          groups.set(branch, group);
          continue;
        }
        const address = spaces.resolve(branch, toKbRelative(asked, kbDirName) ?? '');
        if (address.space === null) {
          refusedSpelling.push({ path: p, reason: 'name a file or a folder of a space' });
          continue;
        }
        const key = homeKeyOf(address.space);
        const group = groups.get(address.branch) ?? {
          branch: address.branch,
          requested: [],
          outward: (q: string) => {
            const inSpace = spaces.spacePathOf(key, toKbRelative(q, kbDirName) ?? '');
            return inSpace === null ? q : `${kbDirName}/${inSpace}`;
          },
        };
        group.requested.push(address.path === '' ? kbDirName : `${kbDirName}/${address.path}`);
        groups.set(address.branch, group);
      } catch (err) {
        if (!hasHttpStatus(err)) throw err;
        refusedSpelling.push({ path: p, reason: err.message });
      }
    }
    // Resolves (clones, if need be) each branch's workspace, as a read does —
    // so an unknown branch is the call's refusal, not every path's.
    if (groups.size === 0) await readFilesystem(ctx, branch);
    for (const group of groups.values()) await readFilesystem(ctx, group.branch);
    // A slot is taken before anything is built (a caller at the cap is told
    // so at once) and given back when nothing is issued.
    return store.withRequestSlot(ctx.user, async (issue) => {
      const refused = [...refusedSpelling];
      // The object storage's own links are signed for as long as the others last, from here on.
      const linkedUntil = Date.now() + DOWNLOAD_TOKEN_TTL_MS;
      const files: { path: string; bytes: number; sha256: string; downloadUrl?: string }[] = [];
      const folders: { path: string; bytes: number; files: string[] }[] = [];
      const fileArtifacts: Awaited<ReturnType<typeof buildDownload>>['artifacts'] = [];
      const folderArtifacts: typeof fileArtifacts = [];
      for (const group of groups.values()) {
        const workspaceId = workspaceIdForBranch(group.branch);
        const built = await buildDownload(group.requested, {
          kbDirName,
          maxBytes: ZIP_DOWNLOAD_MAX_BYTES,
          maxFiles: DOWNLOAD_MAX_FILES,
          candidatesAt: (p) => ctx.workspaceService.downloadCandidatesAt(workspaceId, p),
          canReadBatch: (paths) => accessControl.canReadBatch(workspaceId, ctx.user.email, paths),
          canDownloadBatch: (paths) => accessControl.canDownloadBatch(workspaceId, ctx.user.email, paths),
          // The folder-level gate the app's zip route applies, before the files.
          canDownloadFolder: (p) => accessControl.canDownload(workspaceId, ctx.user.email, toKbRelative(p, kbDirName) ?? p),
          notifyRead: (p) => notifyAgentRead(agentAccessGate, ctx, group.branch, p),
          readFile: (p) => ctx.workspaceService.readFileBinary(workspaceId, p),
          contentTypeOf: downloadContentType,
          linkOf: (p) =>
            ctx.workspaceService.storedFileLinkAt(
              workspaceId,
              p,
              (head) => ({ contentType: downloadContentType(p, head), disposition: attachmentDisposition(p.split('/').pop() || 'file') }),
              DOWNLOAD_TOKEN_TTL_MS / 1000,
            ),
          // A zip's entries start at the space, as the answered paths do:
          // put back at the root, each file lands where it came from.
          entryNameOf: (rel) => {
            const passed = group.outward(`${kbDirName}/${rel}`);
            return toKbRelative(passed, kbDirName) ?? rel;
          },
        });
        // Each answer names paths as the caller would pass them.
        refused.push(...built.refused.map((r) => ({ ...r, path: group.outward(r.path) })));
        files.push(...built.files.map((f) => ({ ...f, path: group.outward(f.path) })));
        folders.push(...built.folders.map((f) => ({ path: group.outward(f.path), bytes: f.bytes, files: f.files.map(group.outward) })));
        const ofFiles = built.artifacts.length - built.folders.length;
        fileArtifacts.push(...built.artifacts.slice(0, ofFiles));
        folderArtifacts.push(...built.artifacts.slice(ofFiles));
      }
      // One artifact per file the object storage does not answer itself, then one per folder: the order the links come back in.
      const artifacts = [...fileArtifacts, ...folderArtifacts];
      const linked = files.some((f) => f.downloadUrl !== undefined);
      if (artifacts.length === 0 && !linked) {
        return { expiresAt: null, expiresInSeconds: 0, files: [], folders: [], refused };
      }
      const issued = artifacts.length > 0 ? await issue(artifacts) : null;
      const urls = issued?.downloadUrls ?? [];
      let next = 0;
      return {
        // The earlier of the two: every link of the answer still works until then.
        expiresAt: linked || !issued ? new Date(linkedUntil).toISOString() : issued.expiresAt,
        expiresInSeconds:
          linked || !issued ? Math.max(0, Math.floor((linkedUntil - Date.now()) / 1000)) : issued.expiresInSeconds,
        files: files.map((f) => ({ ...f, downloadUrl: f.downloadUrl ?? urls[next++]! })),
        folders: folders.map((f) => ({ ...f, downloadUrl: urls[next++]! })),
        refused,
      };
    });
  }

  // The one read `open_page` borrows — see `readForTool` above.
  return { readForTool };
}
