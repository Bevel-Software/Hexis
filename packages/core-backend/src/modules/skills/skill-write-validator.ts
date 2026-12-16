import fs from 'node:fs/promises';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { KbLayout, SkillValidationDiagnostic } from '@bevel-software/platform-shared';
import { decodeSkillText, validateSkillMarkdown } from '@bevel-software/platform-shared';
import type { WriteValidator } from '../kb-fs/index.js';
import type { FileContent } from '@mastra/core/workspace';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { toKbRelative } from '../access-model/index.js';

/**
 * THE skill write gate. A refused write leaves the skill exactly as it was:
 * every check runs on candidate bytes before any file lands, any lock is
 * taken, or any access grant is planned.
 *
 * One rule, judged on the RESULTING skill: a skill is its SKILL.md bytes plus
 * the folder name that file sits in. A write under the skills root is judged
 * by the skill it leaves behind:
 *
 *  - a SKILL.md write is judged as its own candidate;
 *  - a resource write is judged by the ENCLOSING skill's resulting SKILL.md:
 *    the one the same operation writes, when it writes one, else the nearest
 *    folder above the write that holds a SKILL.md on disk;
 *  - in a batch, the WHOLE candidate tree is judged up front: every affected
 *    skill folder at its final state: the SKILL.md the batch writes there,
 *    the SKILL.md it deletes (the skill ends there and is not judged), or the
 *    file on disk it leaves alone. All independently checkable errors are
 *    collected and refused together, before any lock is acquired or any byte
 *    written.
 *
 * The batch's candidate state is bound to the ONE operation that declared it
 * (an execution-context run wrapped around the whole operation by
 * {@link writeValidator}'s `runBatch`), so concurrent saves, uploads and
 * extractions never see each other's candidates and none survive the
 * operation.
 *
 * Reads fail closed: a candidate that cannot be read is an operational
 * failure that refuses the write: never a silent "not a skill here". Only a
 * PROVEN absence (a missing file, or a path through something that is not a
 * folder) lets the enclosing walk continue.
 *
 * Deletes stay open: removing a skill, valid or not, is always allowed.
 * Folder moves change the folder name rather than bytes, so they are judged
 * separately (`skillMoveRefusal`).
 *
 * The thrown error is a 422 with `kind: "skill-validation"` and the
 * diagnostics under `skillValidation`; its message names the blocked
 * operation and states that nothing changed.
 */
export class SkillValidationError extends VersionControlDomainError {
  constructor(
    readonly diagnostics: readonly SkillValidationDiagnostic[],
    blockedOperation: string,
  ) {
    super(
      `${SkillValidationError.describe(diagnostics)} ${blockedOperation} was blocked; nothing changed.`,
      422,
      { kind: 'skill-validation', skillValidation: diagnostics },
    );
    this.name = 'SkillValidationError';
  }

  /** The first diagnostic's failed rule, so the headline is one sentence. */
  private static describe(diagnostics: readonly SkillValidationDiagnostic[]): string {
    const first = diagnostics[0];
    if (!first) return 'The skill does not pass Agent Skills validation.';
    const rest = diagnostics.length - 1;
    return `${first.message} (${first.code})${rest > 0 ? ` : and ${rest} more skill error${rest === 1 ? '' : 's'}.` : ''}`;
  }
}

/** Where the move gate reads a skill's current SKILL.md, by workspace-relative path. */
export type SkillTextSource = (wsRelativePath: string) => Promise<string | null>;

/**
 * The refusal when a write cannot be validated without reading a skill the
 * caller may not read, or the permission service itself failed: a GENERIC
 * 403. No path, no actual values, no diagnostics, no count: the body says
 * only that the write was blocked because the skill cannot be checked.
 */
export class SkillReadDeniedError extends VersionControlDomainError {
  constructor(resolverFailed: boolean, blockedOperation: string) {
    super(
      resolverFailed
        ? `The skill could not be checked because the permission service could not be reached. ${blockedOperation} was blocked; nothing changed.`
        : `The skill this write lands in cannot be read by you, so it cannot be checked. ${blockedOperation} was blocked; nothing changed.`,
      403,
      { kind: 'skill-read-denied' },
    );
    this.name = 'SkillReadDeniedError';
  }
}

/**
 * The operation caller's read verdict on one KB-relative SKILL.md path: true
 * = may read, false = denied, throws = the permission service itself failed.
 * The gate consults it before judging any on-disk skill, so a caller who
 * cannot read a skill never receives its diagnostics: only a generic
 * refusal. Content the operation itself supplies (a batch's candidate
 * SKILL.md) is the caller's own bytes and needs no verdict.
 */
export type SkillReadScope = (kbRelativeSkillMdPath: string) => Promise<boolean>;

const asBytes = (content: string | Uint8Array): Uint8Array =>
  typeof content === 'string' ? new TextEncoder().encode(content) : content;

const isSkillMd = (rel: string): boolean => rel === 'SKILL.md' || rel.endsWith('/SKILL.md');

/** The folder a SKILL.md path sits in, and the name that folder must match. */
const folderOf = (rel: string): string => rel.slice(0, -'/SKILL.md'.length);

/**
 * Read a file as bytes, answering null ONLY for a proven absence: a missing
 * file, or a path through something that is not a folder. A permission or
 * input/output failure THROWS: an unreadable candidate must refuse the
 * operation, never pass for "no skill here".
 */
async function readBytesStrict(absolutePath: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(absolutePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * Read ONE on-disk skill for judgment: the raw bytes (null when PROVEN
 * absent: no skill folder there), then, only for an authorized caller,
 * the strict decode. An unauthorized caller's bytes are read by the gate to
 * establish existence and discarded: nothing from them reaches the refusal.
 */
async function judgeDiskSkill(
  workspaceDir: string,
  kbDirName: string,
  folder: string,
  operation: string,
  readScope: SkillReadScope | undefined,
): Promise<{ errors: SkillValidationDiagnostic[] } | null> {
  let bytes: Buffer | null;
  try {
    bytes = await readBytesStrict(path.join(workspaceDir, kbDirName, folder, 'SKILL.md'));
  } catch (err) {
    // The file cannot be read at all. A caller denied read may not even learn
    // that this SKILL.md exists: authorize FIRST: a denial, or a failing
    // permission service, refuses generically. An authorized caller keeps the
    // operational diagnostic (with the path) for repair.
    if (readScope) await authorizeRead(readScope, folder, operation);
    // An unreadable candidate is an operational failure that refuses the
    // write (fail closed): never a silent "not a skill here".
    return { errors: [unknownReadFailure(folder, err)] };
  }
  if (bytes === null) return null; // no skill folder here: nothing to authorize
  if (readScope) await authorizeRead(readScope, folder, operation);
  const decoded = decodeSkillText(new Uint8Array(bytes), `${folder}/SKILL.md`);
  if (!decoded.ok) return { errors: [decoded.error] };
  return { errors: [...diagnoseWithFolder(folder, decoded.text)] };
}

/** The shared validator's verdict for a skill whose folder names it. */
function diagnoseWithFolder(folder: string, text: string): readonly SkillValidationDiagnostic[] {
  return validateSkillMarkdown({
    text,
    expectedDirectoryName: folder.split('/').pop() ?? folder,
    path: `${folder}/SKILL.md`,
  }).errors;
}

/**
 * Authorize ONE on-disk skill before it is judged: a denied read, or a
 * failing permission service, refuses the write with a generic 403: never
 * with the hidden skill's diagnostics, never by silently skipping the check.
 */
async function authorizeRead(
  readScope: SkillReadScope,
  folder: string,
  operation: string,
): Promise<void> {
  let mayRead: boolean;
  try {
    mayRead = await readScope(`${folder}/SKILL.md`);
  } catch {
    throw new SkillReadDeniedError(true, operation);
  }
  if (!mayRead) throw new SkillReadDeniedError(false, operation);
}

/**
 * The candidate skill state of ONE batch, bound to the one operation that
 * declared it through {@link SkillWriteGate.batches}: an execution-context
 * store, so two concurrent batch operations never see each other's
 * candidates.
 */
interface BatchCandidates {
  /** Folder (KB-relative) → the SKILL.md text the batch writes there. */
  written: Map<string, string>;
  /** Folders whose SKILL.md the batch deletes: the skill ends there. */
  deletedFolders: Set<string>;
}

export class SkillWriteGate {
  /** The batch candidates of the operation now being judged, if it declared any. */
  private readonly batches = new AsyncLocalStorage<BatchCandidates | undefined>();

  constructor(
    private readonly kbDirName: string,
    layout: KbLayout | (() => KbLayout),
  ) {
    // The layout can change while the process runs (the setup save applies
    // one), so a holder of the ONE gate keeps judging the live names: a
    // plain layout is pinned, a provider is asked at every judgment.
    this.layoutOf = typeof layout === 'function' ? layout : () => layout;
  }

  private readonly layoutOf: () => KbLayout;

  private get layout(): KbLayout {
    return this.layoutOf();
  }

  /**
   * The skill context of a write under the skills root: the KB-relative path,
   * and, for a SKILL.md write, the folder whose name that file must match.
   * Null outside the skills root (the plugins root holds no skills; inline
   * skill writes are refused elsewhere).
   */
  private skillContextOf(wsPath: string): { rel: string; folder: string | null } | null {
    const rel = toKbRelative(wsPath, this.kbDirName);
    if (rel === null || rel.split('/')[0] !== this.layout.skillsDir) return null;
    return { rel, folder: isSkillMd(rel) ? folderOf(rel) : null };
  }

  /** Validate one decoded candidate; its blocking errors, empty when it passes. */
  private diagnose(folder: string, text: string): readonly SkillValidationDiagnostic[] {
    return diagnoseWithFolder(folder, text);
  }

  /**
   * Judge every skill the write at `fromRel` lands inside: each folder at or
   * above `fromRel`'s folder that holds a resulting SKILL.md. Throws a 422 on
   * the first failing skill; a batch-deleted skill is not judged (it ends),
   * and a batch-written candidate stands in for its disk file.
   */
  private async judgeEnclosing(
    fromRel: string,
    workspaceDir: string,
    operation: string,
    readScope?: SkillReadScope,
  ): Promise<void> {
    const batch = this.batches.getStore();
    const dir = fromRel.split('/').slice(0, -1);
    for (let end = dir.length; end >= 1; end--) {
      const folder = dir.slice(0, end).join('/');
      if (batch) {
        const written = batch.written.get(folder);
        if (written !== undefined) {
          const errors = this.diagnose(folder, written);
          if (errors.length > 0) throw new SkillValidationError(errors, operation);
          continue; // the candidate passed; outer levels are unaffected by it
        }
        if (batch.deletedFolders.has(folder)) continue; // the batch removes this skill as a whole
      }
      // Every enclosing skill is judged through `judgeDiskSkill`, which
      // establishes existence first and authorizes BEFORE decoding/judging:
      // a caller who may not read it gets a generic refusal, never its
      // diagnostics.
      const judged = await judgeDiskSkill(workspaceDir, this.kbDirName, folder, operation, readScope);
      if (judged !== null && judged.errors.length > 0) {
        throw new SkillValidationError(judged.errors, operation);
      }
    }
  }

  /**
   * Refuse `content` when the write at `wsPath` would leave an invalid skill.
   * `workspaceDir` is the workspace the candidate reads from (the folder
   * holding the KB checkout); `operation` names the blocked operation in the
   * refusal, e.g. "The save".
   */
  async assertWritable(
    wsPath: string,
    content: string | Uint8Array,
    workspaceDir: string,
    operation = 'The save',
    readScope?: SkillReadScope,
  ): Promise<void> {
    const ctx = this.skillContextOf(wsPath);
    if (ctx === null) return;
    if (ctx.folder !== null) {
      const decoded = decodeSkillText(asBytes(content), `${ctx.folder}/SKILL.md`);
      if (!decoded.ok) throw new SkillValidationError([decoded.error], operation);
      const errors = this.diagnose(ctx.folder, decoded.text);
      if (errors.length > 0) throw new SkillValidationError(errors, operation);
      return;
    }
    // A resource write: judged by the skill it lands inside.
    await this.judgeEnclosing(ctx.rel, workspaceDir, operation, readScope);
  }

  /**
   * The gate as a `WriteValidator`, for every write path that takes the
   * `validateWrite` slot (the agent file tools, uploads, batches, archive
   * extraction). `workspaceDir` is the workspace the candidates read from;
   * `operation` names the blocked operation in the refusal, e.g. "The save".
   * `readScope` is the operation caller's read verdict: every on-disk skill
   * judged for them is authorized first, so callers without read access get
   * only generic refusals.
   */
  writeValidator(workspaceDir: string, operation = 'The save', readScope?: SkillReadScope): WriteValidator {
    const judge = async (wsPath: string, content: string | Uint8Array): Promise<void> => {
      await this.assertWritable(wsPath, content, workspaceDir, operation, readScope);
    };
    const validator: WriteValidator = async (wsPath: string, content: FileContent) => {
      await judge(wsPath, typeof content === 'string' ? content : new Uint8Array(content));
    };
    validator.appliesTo = (wsPath: string) => this.skillContextOf(wsPath) !== null;
    validator.runBatch = async <T>(
      writes: readonly { path: string; content: FileContent }[],
      deletes: readonly string[],
      proceed: () => Promise<T>,
    ): Promise<T> => {
      // The whole candidate tree, judged BEFORE any lock or byte: one
      // refusal carries every independently checkable error.
      const batch = await this.buildBatch(writes, deletes, workspaceDir, operation, readScope);
      // Bound to THIS operation for its whole flow: an execution-context
      // run, so concurrent operations never see each other's candidates and
      // none survive the operation.
      return this.batches.run(batch, proceed);
    };
    // The batch hooks `writeFiles` calls around its validation loops: judge
    // the whole candidate tree first, then bind it to this operation's async
    // context (an execution context, so concurrent operations never share
    // candidates), and unbind it after the last validation loop.
    validator.beginBatch = async (
      writes: readonly { path: string; content: FileContent }[],
      deletes: readonly string[],
    ): Promise<void> => {
      this.batches.enterWith(await this.buildBatch(writes, deletes, workspaceDir, operation, readScope));
    };
    validator.endBatch = (): void => {
      this.batches.enterWith(undefined);
    };
    return validator;
  }

  /**
   * Judge the WHOLE candidate tree of one batch: every affected skill folder
   * at its final state, all errors collected into one refusal. Returns the
   * batch's final candidates (empty when the batch writes no SKILL.md).
   * Every on-disk skill is authorized against `readScope` first: a denied
   * read, or a failing permission service, refuses the batch generically
   * instead of naming the hidden skill's faults.
   */
  private async buildBatch(
    writes: readonly { path: string; content: FileContent }[],
    deletes: readonly string[],
    workspaceDir: string,
    operation: string,
    readScope?: SkillReadScope,
  ): Promise<BatchCandidates> {
    const written = new Map<string, string>();
    const deletedFolders = new Set<string>();
    const failures: SkillValidationDiagnostic[] = [];
    const collect = (diagnostics: readonly SkillValidationDiagnostic[]): void => {
      failures.push(...diagnostics);
    };

    for (const d of deletes) {
      const ctx = this.skillContextOf(d);
      if (ctx === null || !isSkillMd(ctx.rel)) continue;
      deletedFolders.add(folderOf(ctx.rel));
    }
    for (const w of writes) {
      const ctx = this.skillContextOf(w.path);
      if (ctx === null || ctx.folder === null) continue;
      const decoded = decodeSkillText(asBytes(typeof w.content === 'string' ? w.content : new Uint8Array(w.content)), `${ctx.folder}/SKILL.md`);
      if (!decoded.ok) {
        collect([decoded.error]);
        continue;
      }
      written.set(ctx.folder, decoded.text);
    }

    // Judge every affected skill folder exactly once, nearest-first per write:
    // the walk is the one `judgeEnclosing` uses, so the aggregate judges
    // exactly what the batch would leave behind.
    const judged = new Set<string>();
    const judgeTree = async (fromRel: string): Promise<void> => {
      const dir = fromRel.split('/').slice(0, -1);
      for (let end = dir.length; end >= 1; end--) {
        const folder = dir.slice(0, end).join('/');
        if (judged.has(folder)) return;
        judged.add(folder);
        if (written.has(folder)) continue; // diagnosed below, from the candidate
        if (deletedFolders.has(folder)) continue; // the batch ends this skill
        // On-disk skill: `judgeDiskSkill` establishes existence, then
        // authorizes, then judges. A denied read, or a failing permission
        // service, refuses the batch generically: a hidden skill's faults
        // are never joined to the others.
        const judgedSkill = await judgeDiskSkill(workspaceDir, this.kbDirName, folder, operation, readScope);
        if (judgedSkill !== null) collect(judgedSkill.errors);
      }
    };
    for (const w of writes) {
      const ctx = this.skillContextOf(w.path);
      if (ctx === null || ctx.folder !== null) continue;
      await judgeTree(ctx.rel);
    }
    for (const [folder, text] of written) collect(this.diagnose(folder, text));

    if (failures.length > 0) throw new SkillValidationError(failures, operation);
    return { written, deletedFolders };
  }

  /**
   * Refuse a directory move that would carry any SKILL.md under a folder name
   * that does not match its `name`. `srcWsPath`/`destWsPath` are
   * workspace-relative; `workspaceDir` is the workspace the paths live in.
   * Reads fail closed: an unreadable skill refuses the move; only a proven
   * absence is skipped.
   */
  async assertMoveAllowed(
    workspaceDir: string,
    srcWsPath: string,
    destWsPath: string,
    /** The mover's read verdict: carried skills are authorized separately before judgment. */
    readScope?: SkillReadScope,
  ): Promise<void> {
    const srcRel = toKbRelative(srcWsPath, this.kbDirName);
    const destRel = toKbRelative(destWsPath, this.kbDirName);
    if (srcRel === null || destRel === null) return;
    if (srcRel.split('/')[0] !== this.layout.skillsDir && destRel.split('/')[0] !== this.layout.skillsDir) return;
    const readText: SkillTextSource = async (wsRelativePath) => {
      let bytes: Buffer | null;
      try {
        bytes = await readBytesStrict(path.join(workspaceDir, wsRelativePath));
      } catch (err) {
        // A denied caller learns nothing, not even that the read failed: the
        // verdict is asked BEFORE the operational diagnostic (with the path)
        // may leave.
        if (readScope) await authorizeRead(readScope, moveSkillFolder(this.kbDirName, wsRelativePath), 'The move');
        throw new SkillValidationError([unknownReadFailure(moveSkillFolder(this.kbDirName, wsRelativePath), err)], 'The move');
      }
      if (bytes === null) return null;
      const decoded = decodeSkillText(new Uint8Array(bytes), wsRelativePath);
      if (!decoded.ok) throw new SkillValidationError([decoded.error], 'The move');
      return decoded.text;
    };
    // Every SKILL.md the move carries, KB-relative at its OLD path. A file
    // source that IS a SKILL.md carries itself; a folder is walked below.
    const moved: string[] = isSkillMd(srcRel) ? [srcRel] : [];
    const walk = async (absDir: string, rel: string): Promise<void> => {
      let entries: import('node:fs').Dirent[];
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true, encoding: 'utf-8' });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return;
        // The verdict is asked before the path-naming diagnostic may leave.
        if (readScope) await authorizeRead(readScope, `${rel}/SKILL.md`, 'The move');
        throw new SkillValidationError([unknownReadFailure(rel, err)], 'The move');
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const childRel = `${rel}/${e.name}`;
        if (e.isDirectory() && e.name !== 'SKILL.md') await walk(path.join(absDir, e.name), childRel);
        // Any entry named SKILL.md is a skill candidate: a directory (or a
        // broken link) named SKILL.md fails its read below and refuses the
        // move, instead of silently moving as "no skill".
        else if (e.name === 'SKILL.md') moved.push(childRel);
      }
    };
    try {
      const srcStat = await fs.stat(path.join(workspaceDir, this.kbDirName, srcRel));
      if (srcStat.isDirectory()) await walk(path.join(workspaceDir, this.kbDirName, srcRel), srcRel);
    } catch (err) {
      if (err instanceof SkillValidationError) throw err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        // The carried set cannot even be determined: refuse the move, with
        // the read verdict asked first so a denied caller stays generic.
        if (readScope) await authorizeRead(readScope, folderOf(srcRel), 'The move');
        throw new SkillValidationError([unknownReadFailure(srcRel, err)], 'The move');
      }
      // A missing source was refused elsewhere; a file move carries itself.
    }
    const refusal = await skillMoveRefusal(this.kbDirName, this.layout, readText, srcRel, destRel, moved, readScope);
    if (refusal !== null) throw refusal;
  }
}

/** The KB-relative skill folder of a workspace-relative SKILL.md read path. */
function moveSkillFolder(kbDirName: string, wsRelativePath: string): string {
  const rel = wsRelativePath.startsWith(`${kbDirName}/`)
    ? wsRelativePath.slice(kbDirName.length + 1)
    : wsRelativePath;
  return rel === 'SKILL.md' ? '' : rel.slice(0, -'/SKILL.md'.length);
}

/** The diagnostic for a candidate nobody could read: refuse, never skip. */
function unknownReadFailure(folder: string, err: unknown): SkillValidationDiagnostic {
  return {
    field: 'frontmatter',
    // `operational.read-failed`, not `input-safety`: input-safety means
    // invalid CONTENT (an unresolvable alias); this means the file could not
    // be read at all, so the two stay distinguishable for callers.
    code: 'operational.read-failed',
    path: `${folder}/SKILL.md`,
    message: `The skill's SKILL.md could not be read (${err instanceof Error ? err.message : String(err)}), so its validity could not be checked.`,
    correction: 'Fix the read failure and try again. Nothing was written.',
  };
}

/**
 * Folder-move enforcement: a directory move must validate every SKILL.md it
 * carries under its NEW parent names before anything moves. Returns the
 * refusal for `srcRel` → `destRel` (KB-relative), or null when the move may
 * run. Unaffected by files outside the skills root. `readText` answers null
 * ONLY for a proven absence: an unreadable skill must refuse the move, and a
 * throwing reader does exactly that.
 */
export async function skillMoveRefusal(
  kbDirName: string,
  layout: KbLayout,
  readText: SkillTextSource,
  srcRel: string,
  destRel: string,
  /** Every file the move carries, KB-relative at its OLD path; defaults to the SKILL.md directly at `srcRel`. */
  movedFiles?: readonly string[],
  /** The mover's read verdict: every carried skill is authorized before its bytes are read or judged. */
  readScope?: SkillReadScope,
): Promise<SkillValidationError | null> {
  if (srcRel.split('/')[0] !== layout.skillsDir && destRel.split('/')[0] !== layout.skillsDir) return null;
  const moved = movedFiles ?? (isSkillMd(srcRel) ? [srcRel] : []);
  for (const old of moved) {
    if (!isSkillMd(old)) continue;
    // Authorize BEFORE the read: a mover denied this skill gets the generic
    // refusal: never its content diagnostics, never its read-failure path.
    if (readScope) await authorizeRead(readScope, folderOf(old), 'The move');
    const text = await readText(`${kbDirName}/${old}`);
    if (text === null) continue;
    const next = `${destRel}${old.slice(srcRel.length)}`;
    const folder = folderOf(next);
    const result = validateSkillMarkdown({
      text,
      expectedDirectoryName: folder.split('/').pop() ?? folder,
      path: next,
    });
    if (!result.valid) return new SkillValidationError(result.errors, 'The move');
  }
  return null;
}
