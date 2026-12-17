/**
 * What the workspace module offers the other modules: how a file's bytes are
 * read and told apart — the reader registry `read_file` dispatches on, and
 * the raw content type a file is served with — so a module that serves a
 * file answers exactly as a read of it would. The services are wired by the
 * composition root.
 */
export {
  FileReaderRegistry,
  type FileKind,
  type FileReader,
  type ReadResult,
} from './file-readers/file-reader.js';
export { OCTET_STREAM, rawExtensionOf, rawMimeFor } from './file-readers/raw-mime.js';
/**
 * The knowledge base's one repository, every branch workspace a worktree of
 * it. (Where a checkout's git directory is — its `.git` folder, or the
 * folder its `.git` FILE names — is `kb-fs/git-dir.ts`.)
 */
export {
  KbRepository,
  formerRepositoryDirFor,
  repositoryDirFor,
  workingCopyShape,
  type WorkingCopyShape,
} from './kb-repository.js';
export type { AddWorktreeOptions, FetchOptions, IKbRepository } from './kb-repository.contract.js';
// Every repository of the deployment, by the branch that is in it.
export { KbRepositories, onlyRepository, type IKbRepositories, type KbRepositoriesOptions } from './kb-repositories.js';
// What is built over one repository's folder, for every repository: asked with a branch reference.
export { perRepository, resolverOf, type PerBranch, type PerRepository } from './per-repository.js';
// The agent-access gate: what a module's agent tools take to tell the
// deployment's hooks of a read or a write, and the session input they declare.
export {
  assertAgentWriteAllowed,
  notifyAgentRead,
  SESSION_ID_DESCRIPTION,
  SESSION_ID_INPUT,
  ToolDescriptionNotes,
  type AgentAccessGate,
} from './agent-access.gate.js';
export { parkedResultsIn, type ParkedResults } from './parked-results.js';
/**
 * Document text extraction: the content-hash cache wrap, the extractor
 * contract it runs extractions through, and the one extractor — a pooled
 * worker under a budget per file. The composition root wires the product's
 * pair through this surface; a suite that registers the workspace tools
 * builds its own the same way.
 */
export { DocExtractService } from './file-readers/doc-extract.service.js';
export type { IDocumentExtractor } from './file-readers/document-extractor.contract.js';
export { WorkerDocumentExtractor } from './file-readers/extract-in-worker.js';
/**
 * What `grep` runs a caller's pattern with: the matcher contract, its one
 * implementation (ripgrep), and the boot check that ripgrep is there. The
 * composition root wires them through this surface, as a suite does.
 */
export {
  compareSearchPaths,
  PATTERN_DIALECT,
  PatternRefusedError,
  PatternTooExpensiveError,
  SearchAbandonedError,
  SearchBusyError,
  type FileMatches,
  type IPatternMatcher,
  type IPatternSearch,
  type TreeScope,
  type TreeSearchOptions,
} from './pattern-matcher.contract.js';
export { RipgrepPatternMatcher, type RipgrepPatternMatcherOptions } from './ripgrep-search.js';
export { assertRipgrep } from './ripgrep-version.js';
// Reached by other modules; exported here so they stop importing the files.
export { extensionForMime, isTextBytes } from './file-readers/text-reader.js';
export { fileExtension } from './file-readers/doc-extract.types.js';
export { dispositionFilename } from './content-disposition.js';
export { sliceContent } from './content-slice.js';
export { isUntouchedStarterPage, knowledgeFolderIsNew } from './first-run.js';
export type { FirstRunStarter, FirstRunStarterSource, MayRead } from './first-run.js';
export type { DraftSaveRows, DraftWriteDepsPerBranch, StoreReadFiles, WorkspaceReadPlace, WorkspaceService } from './workspace.service.js';
// The repository's objects a branch with no checkout is read through, built by the composition root (and suites standing in for it).
export { GitStoreObjects, type StoreObjects } from './startup/store-tree.js';
export { GitDraftStore, type DraftStore } from './draft-store.js';
export { StoreLockingFilesystem } from './store-locking-filesystem.js';
export { FloatingReads, type ReadCommit, type ChangedFile } from './floating-reads.js';
export { DraftSearch, DraftSearchFolders, type DraftSearchPlace } from './draft-search.js';
export { DraftWriter, type DraftSaveSink, type DraftSaveRecord, type DraftReadNow, type DraftWriteDeps, type DraftAuthor, type DraftReviewSink, type DraftWriterKind } from './draft-writer.js';
export { sessionIdInputOf } from './workspace.tools.js';
export type { ReadForTool } from './workspace.tools.js';
