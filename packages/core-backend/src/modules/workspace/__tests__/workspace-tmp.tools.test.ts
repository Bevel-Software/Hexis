import type { Server as HttpServer } from 'node:http';
import fsp, { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import AdmZip from 'adm-zip';
import express from 'express';
import * as XLSX from 'xlsx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalFilesystem } from '@mastra/core/workspace';
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { newWorkspaceService, oneDefaultBranch, testKbRepository, testStagedFilesRoot } from '../../../__tests__/workspace-service.js';
import { onlyRepository } from '../kb-repositories.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import { createToolHandlerFactory, VersionControlHooks } from '../../../__tests__/tool-wiring.js';
import type { ToolContext } from '../../tool-helpers/index.js';
import type { ToolAuth } from '../../tool-auth/index.js';
import type { IAccessControl } from '../../access/index.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { sharedFileRules, sharedFileRulesSection } from '../../agent-instructions/index.js';
import { agentGuideSections, WORKING_WITH_FILES_SECTION_ID } from '../../agent-guide/index.js';
import { PathNotFoundError } from '../../../shared/domain-errors.js';
import { registerWorkspaceTools } from '../workspace.tools.js';
import { RipgrepPatternMatcher } from '../ripgrep-search.js';
import { RoutineWritePolicyService } from '../routine-write-policy.js';
import { ToolDescriptionNotes } from '../agent-access.gate.js';
import { DocExtractService } from '../file-readers/doc-extract.service.js';
import { WorkerDocumentExtractor } from '../file-readers/extract-in-worker.js';
import { WorkspaceService } from '../workspace.service.js';
import { TMP_MAX_AGE_MS } from '../workspace-tmp.js';
import { parkedResultsIn } from '../parked-results.js';
import { JobRunner } from '../../../state-memory/index.js';
import { AlwaysHeldLease } from '../../../__tests__/always-held-lease.js';

/**
 * The reserved `__tmp__/` ref, end to end: the REAL tool routes, the REAL
 * readers and extraction worker, and the REAL `WorkspaceService` resolver on
 * a real workspaces root — a workspace directory holding its checkout and,
 * beside it, the `tmp/` folder the ref reaches. Nothing about the folder is
 * stubbed; only the git side of the service (cloning, locking, committing) is
 * left out, as the other tool suites leave it out.
 */

const KB_DIR = 'knowledge-base';
/** A draft: writes are not gated. */
const DRAFT = '~primary~main';
/** A protected branch of the test branch model: writes are judged. */
const PROTECTED = testKbContext().landingBranch;
/** The calling user, whose staged files the ref reaches. */
const ME = 'u';
/** Somebody else, whose staged files it does not. */
const OTHER = 'v';
/** A branch of a second repository (`~<key>~<branch>`, see `shared/workspace-id.ts`). */
const SECOND_REPO_BRANCH = '~second~main';

// ── fixtures: real bytes, built by the real libraries ────────────────────

function xlsxBytes(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

function docxBytes(...paragraphs: string[]): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'));
  zip.addFile(
    'word/document.xml',
    Buffer.from(
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('') +
        '</w:body></w:document>',
    ),
  );
  return zip.toBuffer();
}

function pptxBytes(slides: string[][]): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'));
  slides.forEach((paragraphs, i) => {
    zip.addFile(
      `ppt/slides/slide${i + 1}.xml`,
      Buffer.from(
        '<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:txBody>' +
          paragraphs.map((p) => `<a:p><a:r><a:t>${p}</a:t></a:r></a:p>`).join('') +
          '</p:txBody></p:sld>',
      ),
    );
  });
  return zip.toBuffer();
}

/** Minimal valid one-page PDF with `text` as its text layer. */
function pdfBytes(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const EML = Buffer.from(
  [
    'From: Ana <ana@example.com>',
    'To: Bo <bo@example.com>',
    'Subject: Quarterly plan',
    'Date: Mon, 26 Oct 2026 09:00:00 +0000',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'The plan is attached in the drive.',
    '',
  ].join('\r\n'),
);

/** REAL `.msg` bytes: a CFB container carrying a subject and a plain body, as Outlook writes them. */
function msgBytes(subject: string, body: string): Buffer {
  const cfb = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(cfb, '/__substg1.0_0037001F', Buffer.from(subject, 'utf16le'));
  XLSX.CFB.utils.cfb_add(cfb, '/__substg1.0_1000001F', Buffer.from(body, 'utf16le'));
  return XLSX.CFB.write(cfb, { type: 'buffer' }) as Buffer;
}

/** A real, complete 1×1 transparent PNG. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const SPREADSHEET = xlsxBytes({ Plan: [['Quarter', 'Revenue'], ['Q1', 100]], Notes: [['risk', 'supply chain']] });

// ── harness ───────────────────────────────────────────────────────────────

/** Allow-all access, except that writes under `Locked/` are refused on a protected branch. */
const access = {
  canRead: async () => true,
  canReadBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  canWrite: async (_w: string, _u: string, p: string) => !p.startsWith('Locked/'),
  canWriteBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, !p.startsWith('Locked/')])),
  canDownload: async () => true,
  canOwner: async () => true,
  eligibleWriters: async () => ({ roles: [], users: [] }),
  // Records what each preview was asked, so a dry run can be checked for the
  // staged text it hands over; the real reading is the access service's own
  // test (`access-control.preview-relocation.test.ts`).
  previewAccessAfterRelocation: async (...asked: unknown[]) => {
    previews.push(asked);
    return { read: true, write: true, download: true, owner: true };
  },
} as unknown as IAccessControl;
const previews: unknown[][] = [];

let httpServer: HttpServer | undefined;
let root = '';
let docCacheDir = '';
let matcher: RipgrepPatternMatcher | undefined;
let extractor: WorkerDocumentExtractor | undefined;
let service: WorkspaceService;

/** The directory of `branch`'s workspace: its checkout, and no staged file. */
const workspaceDir = (branch: string): string => join(root, encodeURIComponent(branch));
/** The folder the service keeps staged files in: the one this suite passes it (`testStagedFilesRoot`). */
const stagedRoot = (): string => testStagedFilesRoot(root);
/** `owner`'s folder of the staged files: where the platform stages what that person attaches. */
const ownerDir = (owner = ME): string => join(stagedRoot(), 'tmp', owner);
/** Stage `bytes` at `rel` in `owner`'s folder, straight on disk, as `stageTmpFile` lays it out. */
async function stage(rel: string, bytes: Buffer | string, owner = ME): Promise<string> {
  const abs = join(ownerDir(owner), rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, bytes);
  return abs;
}
/** Put `bytes` at a repository path of `branch`, straight on disk. */
async function commitFixture(rel: string, bytes: Buffer | string, branch = DRAFT): Promise<void> {
  const abs = join(workspaceDir(branch), KB_DIR, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, bytes);
}

async function start(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'ws-tmp-ref-'));
  docCacheDir = await mkdtemp(join(tmpdir(), 'ws-tmp-ref-cache-'));
  for (const branch of [DRAFT, PROTECTED, SECOND_REPO_BRANCH]) await mkdir(join(workspaceDir(branch), KB_DIR), { recursive: true });
  service = newWorkspaceService(root, 'https://example.invalid/kb.git', testKbContext(), realDisk());
  matcher = new RipgrepPatternMatcher();
  extractor = new WorkerDocumentExtractor();
  const filesystems = new Map<string, LocalFilesystem>();
  const resolve = async (auth: ToolAuth, signal: AbortSignal, sessionId?: string): Promise<ToolContext> => ({
    user: { id: ME, email: 'e@x', name: 'N' },
    scope: auth.scope,
    source: auth.source,
    sessionId,
    abortSignal: signal,
    // The tmp side is the real service's; the clone side is the workspace
    // directory as it already stands on disk.
    workspaceService: {
      readFileBinary: (id: string, p: string) => service.readFileBinary(id, p),
      readTmpFile: (owner: string, ref: string) => service.readTmpFile(owner, ref),
      statTmpFile: (owner: string, ref: string) => service.statTmpFile(owner, ref),
      getWorkspacePath: async (id: string) => join(root, id),
      readPlaceOf: async (id: string) => {
        const repoDir = join(root, id, 'knowledge-base');
        return { repoDir, gitDir: repoDir, store: null };
      },
      hasBootstrappedWorkspace: async () => false,
    } as never,
    versionControlService: {} as never,
    events: {} as never,
    getFilesystem: async (branch: string) => {
      let fs = filesystems.get(branch);
      if (!fs) {
        fs = new LocalFilesystem({ basePath: workspaceDir(branch), contained: true });
        filesystems.set(branch, fs);
      }
      return fs;
    },
  });
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.toolAuth = { source: 'external', userId: ME, scope: 'write' };
    next();
  };
  registerWorkspaceTools(
    new ToolRegistry(),
    router,
    auth,
    createToolHandlerFactory(resolve),
    new DocExtractService(docCacheDir, extractor),
    access,
    testKbContext({ kbDirName: KB_DIR }),
    { recoveryBotEmail: 'bot@x', hooks: new VersionControlHooks(), notes: new ToolDescriptionNotes() },
    new RoutineWritePolicyService(),
    {} as never,
    undefined,
    undefined,
    // The upload store: enough of it that the upload tools are mounted, so
    // their refusal of a ref is asserted rather than assumed.
    { maxBytes: 1, issue: async () => { throw new Error('not reached'); } } as never,
    { assertCanIssue: () => { throw new Error('not reached'); } } as never,
    undefined,
    undefined,
    matcher,
  );
  app.use('/api', router);
  httpServer = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, () => r(s));
  });
  return `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a JSON body read field by field
type Body = Record<string, any>;
async function call(base: string, tool: string, body: Record<string, unknown>): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}/api/agent/tools/${tool}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
    body: JSON.stringify({ branch: DRAFT, ...body }),
  });
  return { status: res.status, body: (await res.json()) as Body };
}

afterEach(async () => {
  if (httpServer) await new Promise<void>((r) => httpServer!.close(() => r()));
  httpServer = undefined;
  await matcher?.close();
  await extractor?.close();
  matcher = undefined;
  extractor = undefined;
  for (const dir of [root, docCacheDir]) if (dir) await rm(dir, { recursive: true, force: true });
  root = '';
  docCacheDir = '';
});

// ── read_file ─────────────────────────────────────────────────────────────

describe('read_file on a tmp ref answers exactly as the same file under a repository path', () => {
  const CASES: Array<[string, Buffer, RegExp]> = [
    ['plan-a1b2c3d4e5f6.xlsx', SPREADSHEET, /\[sheet: Plan\][\s\S]*Q1[\s\S]*\[sheet: Notes\][\s\S]*supply chain/],
    ['brief.pdf', pdfBytes('Hello from the brief'), /\[page 1\][\s\S]*Hello from the brief/],
    ['deck.pptx', pptxBytes([['First slide'], ['Second slide']]), /\[slide 1\][\s\S]*First slide[\s\S]*\[slide 2\][\s\S]*Second slide/],
    ['memo.docx', docxBytes('A memo paragraph'), /A memo paragraph/],
    ['mail.eml', EML, /\[subject\] Quarterly plan[\s\S]*The plan is attached/],
    ['mail.msg', msgBytes('Outlook subject', 'Outlook body text'), /\[subject\] Outlook subject[\s\S]*Outlook body text/],
    ['notes.txt', Buffer.from('plain notes\n'), /^plain notes\n$/],
    ['page.md', Buffer.from('# Page\n\nbody\n'), /^# Page\n\nbody\n$/],
  ];

  it.each(CASES)('%s', async (name, bytes, expected) => {
    const base = await start();
    await stage(`chat-uploads/${name}`, bytes);
    await commitFixture(`KnowledgeBase/${name}`, bytes);
    const ref = `__tmp__/chat-uploads/${name}`;
    const repo = `${KB_DIR}/KnowledgeBase/${name}`;

    const fromTmp = await call(base, 'read_file', { path: ref });
    const fromRepo = await call(base, 'read_file', { path: repo });

    expect(fromTmp.status).toBe(200);
    expect(fromTmp.body.path).toBe(ref);
    expect(fromTmp.body.content).toMatch(expected);
    // The same reader and the same extraction: only the name it is shown under differs.
    expect(fromTmp.body.content).toBe(fromRepo.body.content.replaceAll(repo, ref));
    expect(fromTmp.body.canWrite).toBe(false);
  });

  it('a .png answers as the image itself, as a repository image does', async () => {
    const base = await start();
    await stage('chat-uploads/logo.png', PNG_1X1);
    await commitFixture('KnowledgeBase/logo.png', PNG_1X1);

    const fromTmp = await call(base, 'read_file', { path: '__tmp__/chat-uploads/logo.png' });
    const fromRepo = await call(base, 'read_file', { path: `${KB_DIR}/KnowledgeBase/logo.png` });

    expect(fromTmp.status).toBe(200);
    expect(fromTmp.body).toMatchObject({ kind: 'bevel/mcp-image@v1', mimeType: 'image/png', data: PNG_1X1.toString('base64') });
    expect(fromTmp.body.note).toContain('__tmp__/chat-uploads/logo.png');
    expect(fromTmp.body.note).toContain('canWrite: false');
    expect(fromTmp.body.data).toBe(fromRepo.body.data);
  });

  it('offset/limit slice a tmp file as they slice any other', async () => {
    const base = await start();
    await stage('notes.txt', 'abcdefghij');
    expect((await call(base, 'read_file', { path: '__tmp__/notes.txt', offset: 2, limit: 3 })).body.content).toBe('cde');
  });

  it('a tool result saved for the caller reads back whole and in slices, whichever branch the read names', async () => {
    const base = await start();
    const text = JSON.stringify({ rows: 'ä row, '.repeat(50) });
    // Saved where no branch is named: it reads back whichever branch the call names.
    const saved = await parkedResultsIn(service)(ME).write(text);

    expect(saved.ref).toMatch(/^__tmp__\/tool-results\/[0-9a-f-]+\.json$/);
    expect(saved.bytes).toBe(Buffer.byteLength(text));
    for (const branch of [DRAFT, PROTECTED, SECOND_REPO_BRANCH]) {
      const whole = await call(base, 'read_file', { branch, path: saved.ref });
      expect(whole.status, branch).toBe(200);
      expect(whole.body.content, branch).toBe(text);
    }
    // Slices count characters, as for every other file.
    const slice = await call(base, 'read_file', { path: saved.ref, offset: 9, limit: 5 });
    expect(slice.body.content).toBe(text.slice(9, 14));
  });

  it('a saved result holding a NUL character still reads as text, the NUL written as JSON writes it', async () => {
    const base = await start();
    const saved = await parkedResultsIn(service)(ME).write('before\0after ä');

    const read = await call(base, 'read_file', { path: saved.ref });
    expect(read.status).toBe(200);
    expect(read.body.content).toBe('before\\u0000after ä');
    expect(saved.bytes).toBe(Buffer.byteLength('before\\u0000after ä'));
  });

  it('a tool result saved for another account is not there for the caller', async () => {
    const base = await start();
    const mine = await parkedResultsIn(service)(ME).write('mine');
    const theirs = await parkedResultsIn(service)('someone-else').write('theirs');

    expect(theirs.ref).not.toBe(mine.ref);
    expect((await call(base, 'read_file', { path: mine.ref })).body.content).toBe('mine');
    const res = await call(base, 'read_file', { path: theirs.ref });
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('theirs');
  });

  it.each([
    ['a default branch', PROTECTED],
    ['a draft', DRAFT],
    ['a branch of a second repository', SECOND_REPO_BRANCH],
  ])('a file staged for the caller reads by its ref through read_file, file_stat, grep and copy_file when the call names %s', async (_label, branch) => {
    const base = await start();
    const ref = await service.stageTmpFile(ME, 'chat-uploads/notes.txt', Buffer.from('staged once\nsupply chain\n'));
    const read = await call(base, 'read_file', { branch, path: ref });
    expect(read.status).toBe(200);
    expect(read.body.content).toBe('staged once\nsupply chain\n');
    const st = await call(base, 'file_stat', { branch, path: ref });
    expect(st.status).toBe(200);
    expect(st.body).toMatchObject({ path: ref, size: Buffer.byteLength('staged once\nsupply chain\n') });
    const found = await call(base, 'grep', { branch, pattern: 'supply', path: ref });
    expect(found.status).toBe(200);
    expect(found.body.matches).toHaveLength(1);
    const copied = await call(base, 'copy_file', { branch, src: ref, dest: 'KnowledgeBase/notes.txt' });
    expect(copied.status, JSON.stringify(copied.body)).toBe(200);
    expect(await readFile(join(workspaceDir(branch), KB_DIR, 'KnowledgeBase/notes.txt'), 'utf8')).toBe('staged once\nsupply chain\n');
  });

  it.each([
    ['a default branch', PROTECTED],
    ['a draft', DRAFT],
    ['a branch of a second repository', SECOND_REPO_BRANCH],
  ])('a file staged for another owner is the plain not-found through all four tools when the call names %s', async (_label, branch) => {
    const base = await start();
    const ref = await service.stageTmpFile(OTHER, 'chat-uploads/notes.txt', Buffer.from('theirs\n'));
    for (const [tool, body] of [
      ['read_file', { path: ref }],
      ['file_stat', { path: ref }],
      ['grep', { pattern: 'theirs', path: ref }],
      ['copy_file', { src: ref, dest: 'KnowledgeBase/notes.txt' }],
    ] as const) {
      const res = await call(base, tool, { branch, ...body });
      expect(res.status, tool).toBe(404);
      expect(JSON.stringify(res.body), tool).toContain(ref);
      expect(JSON.stringify(res.body), tool).not.toContain('theirs\\n');
    }
    await expect(stat(join(workspaceDir(branch), KB_DIR, 'KnowledgeBase/notes.txt'))).rejects.toThrow();
  });
});

// ── the ref names one file ───────────────────────────────────────────────

describe('a tmp ref names one file inside the workspace\'s tmp folder', () => {
  it('refuses the bare prefix, a folder, `..`, an absolute path and a control character, naming the rule', async () => {
    const base = await start();
    await stage('chat-uploads/plan.xlsx', SPREADSHEET);
    await commitFixture('x', 'repository file');
    const refused: Array<[string, RegExp]> = [
      ['__tmp__/', /names the tmp folder itself/],
      ['__tmp__', /names the tmp folder itself/],
      ['__tmp__/chat-uploads', /names a folder/],
      ['__tmp__/chat-uploads/', /names a folder/],
      [`__tmp__/../${KB_DIR}/x`, /`\.\.` segment/],
      ['__tmp__/chat-uploads/../chat-uploads/plan.xlsx', /`\.\.` segment/],
      ['__tmp__//etc/passwd', /absolute/],
      ['__tmp__/C:/Windows/win.ini', /absolute/],
      ['__tmp__/a\\..\\b', /backslash/],
      ['__tmp__/chat-uploads/plan.xlsx\nzzz', /control character/],
    ];
    for (const [ref, rule] of refused) {
      const { status, body } = await call(base, 'read_file', { path: ref });
      expect(status, ref).toBe(400);
      expect(body.kind, ref).toBe('tmp-ref-invalid');
      expect(body.error, ref).toMatch(/is not a valid tmp ref/);
      expect(body.error, ref).toMatch(rule);
      // Nothing of the repository file — or of anything else — came back.
      expect(JSON.stringify(body), ref).not.toContain('repository file');
    }
  });

  it('never follows a link out of the folder, another owner\'s folder included', async () => {
    const base = await start();
    await commitFixture('secret.md', 'repository secret');
    await stage('chat-uploads/theirs.md', 'their secret', OTHER);
    await mkdir(ownerDir(), { recursive: true });
    await symlink(join(workspaceDir(DRAFT), KB_DIR), join(ownerDir(), 'kb'));
    await symlink(join(workspaceDir(DRAFT), KB_DIR, 'secret.md'), join(ownerDir(), 'secret.md'));
    await symlink(ownerDir(OTHER), join(ownerDir(), 'theirs'));
    for (const ref of ['__tmp__/kb/secret.md', '__tmp__/secret.md', '__tmp__/theirs/chat-uploads/theirs.md']) {
      const { status, body } = await call(base, 'read_file', { path: ref });
      expect(status, ref).toBe(400);
      expect(body.error, ref).toMatch(/link that leads out of your tmp folder/);
      expect(JSON.stringify(body), ref).not.toContain('repository secret');
      expect(JSON.stringify(body), ref).not.toContain('their secret');
    }
  });

  it('a file that does not exist is the ordinary not-found, naming the ref and never a disk path', async () => {
    const base = await start();
    await stage('other.txt', 'x');
    for (const ref of ['__tmp__/chat-uploads/gone.xlsx', '__tmp__/other.txt/below']) {
      const { status, body } = await call(base, 'read_file', { path: ref });
      expect(status, ref).toBe(404);
      expect(body.kind, ref).toBe('not_found');
      expect(body.path, ref).toBe(ref);
      expect(body.error, ref).toContain(`"${ref}"`);
      expect(JSON.stringify(body), ref).not.toContain(root);
    }
    // A workspace with no tmp folder at all answers the same.
    const none = await call(base, 'read_file', { branch: PROTECTED, path: '__tmp__/x.txt' });
    expect(none.status).toBe(404);
    expect(none.body.path).toBe('__tmp__/x.txt');
  });

  it('a loop of links is refused by the link rule, naming the ref and never a disk path', async () => {
    const base = await start();
    await mkdir(ownerDir(), { recursive: true });
    await symlink(join(ownerDir(), 'loop'), join(ownerDir(), 'loop'));
    const { status, body } = await call(base, 'read_file', { path: '__tmp__/loop' });
    expect(status).toBe(400);
    expect(body.kind).toBe('tmp-ref-invalid');
    expect(body.error).toMatch(/link that cannot be followed/);
    expect(JSON.stringify(body)).not.toContain(root);
  });

  it('a file the disk will not let it read answers a 500 naming the ref alone, in all four tools', async () => {
    const base = await start();
    await stage('chat-uploads/locked.txt', 'x');
    const realpath = fsp.realpath.bind(fsp);
    // A permission failure carries the path on disk in its message, as the
    // filesystem raises it.
    const spy = vi.spyOn(fsp, 'realpath').mockImplementation((async (p: string, ...rest: unknown[]) => {
      if (String(p).endsWith('locked.txt')) {
        throw Object.assign(new Error(`EACCES: permission denied, realpath '${String(p)}'`), { code: 'EACCES' });
      }
      return (realpath as (...a: unknown[]) => Promise<string>)(p, ...rest);
    }) as typeof fsp.realpath);
    try {
      const ref = '__tmp__/chat-uploads/locked.txt';
      const calls: Array<[string, Record<string, unknown>]> = [
        ['read_file', { path: ref }],
        ['file_stat', { path: ref }],
        ['grep', { path: ref, pattern: 'x' }],
        ['copy_file', { src: ref, dest: 'locked.txt' }],
      ];
      for (const [tool, args] of calls) {
        const { status, body } = await call(base, tool, args);
        expect(status, tool).toBe(500);
        expect(body.kind, tool).toBe('tmp-ref-unreadable');
        expect(body.path, tool).toBe(ref);
        expect(body.error, tool).toContain(`"${ref}" could not be read`);
        expect(JSON.stringify(body), tool).not.toContain(root);
        expect(JSON.stringify(body), tool).not.toContain('EACCES');
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('a repository folder spelled like the ref stays a repository path', async () => {
    const base = await start();
    await commitFixture('__tmp__/kept.md', 'in the repository');
    await stage('kept.md', 'in tmp');
    expect((await call(base, 'read_file', { path: `${KB_DIR}/__tmp__/kept.md` })).body.content).toBe('in the repository');
    expect((await call(base, 'read_file', { path: '__tmp__/kept.md' })).body.content).toBe('in tmp');
  });
});

// ── file_stat, grep ──────────────────────────────────────────────────────

describe('file_stat and grep on a tmp ref', () => {
  it('file_stat answers a repository file\'s shape, with canWrite false', async () => {
    const base = await start();
    await stage('chat-uploads/plan.xlsx', SPREADSHEET);
    await commitFixture('KnowledgeBase/plan.xlsx', SPREADSHEET);
    const tmp = (await call(base, 'file_stat', { path: '__tmp__/chat-uploads/plan.xlsx' })).body;
    const repo = (await call(base, 'file_stat', { path: `${KB_DIR}/KnowledgeBase/plan.xlsx` })).body;
    for (const key of ['name', 'type', 'size', 'contentMode', 'kind', 'mime', 'mimeSource']) {
      expect(tmp[key], key).toEqual(repo[key]);
    }
    expect(tmp).toMatchObject({ size: SPREADSHEET.length, contentMode: 'document', kind: 'document', canWrite: false, textEditable: false, movable: false, deletable: false });
    expect(tmp.access).toEqual({ read: true, write: false, download: false, owner: false });
    expect(typeof tmp.modifiedAt).toBe('string');
    expect(JSON.stringify(tmp)).not.toContain(root);
  });

  it('file_stat on a text, an image and a missing ref', async () => {
    const base = await start();
    await stage('notes.md', '# notes\n');
    await stage('logo.png', PNG_1X1);
    expect((await call(base, 'file_stat', { path: '__tmp__/notes.md' })).body).toMatchObject({ contentMode: 'text', kind: 'text', textEditable: false });
    expect((await call(base, 'file_stat', { path: '__tmp__/logo.png' })).body).toMatchObject({ kind: 'image', mime: 'image/png' });
    const missing = await call(base, 'file_stat', { path: '__tmp__/nope.md' });
    expect(missing.status).toBe(404);
    expect(missing.body.path).toBe('__tmp__/nope.md');
    expect((await call(base, 'file_stat', { path: '__tmp__/' })).status).toBe(400);
  });

  it('grep with path set to a ref searches that one file, through its extraction', async () => {
    const base = await start();
    await stage('chat-uploads/plan.xlsx', SPREADSHEET);
    await stage('chat-uploads/other.txt', 'supply chain in another file\n');
    await commitFixture('KnowledgeBase/also.md', 'supply chain in the repository\n');
    const { status, body } = await call(base, 'grep', { path: '__tmp__/chat-uploads/plan.xlsx', pattern: 'supply chain' });
    expect(status).toBe(200);
    expect(body.matches).toHaveLength(1);
    expect(body.matches[0]).toMatchObject({ path: '__tmp__/chat-uploads/plan.xlsx' });
    expect(body.matches[0].text).toContain('supply chain');
    // The line number is the one read_file's extraction gives the line.
    const read = (await call(base, 'read_file', { path: '__tmp__/chat-uploads/plan.xlsx' })).body.content as string;
    expect(read.split('\n')[body.matches[0].line - 1]).toBe(body.matches[0].text);
  });

  it('grep on a folder ref or a missing ref is refused, never an empty result', async () => {
    const base = await start();
    await stage('chat-uploads/a.txt', 'x');
    expect((await call(base, 'grep', { path: '__tmp__/chat-uploads', pattern: 'x' })).status).toBe(400);
    const missing = await call(base, 'grep', { path: '__tmp__/chat-uploads/b.txt', pattern: 'x' });
    expect(missing.status).toBe(404);
    expect(missing.body.path).toBe('__tmp__/chat-uploads/b.txt');
  });
});

// ── copy_file out of tmp ─────────────────────────────────────────────────

describe('copy_file from a tmp ref to a repository path', () => {
  it('places the bytes in the repository, a normal repository file from then on', async () => {
    const base = await start();
    await stage('chat-uploads/plan-a1b2c3d4e5f6.xlsx', SPREADSHEET);
    const ref = '__tmp__/chat-uploads/plan-a1b2c3d4e5f6.xlsx';
    const dest = 'KnowledgeBase/Sales/Plan.xlsx';

    const dry = await call(base, 'copy_file', { src: ref, dest, dryRun: true });
    expect(dry.body).toMatchObject({ kind: 'file', descendants: 1, allowed: true, dryRun: true, copied: false });

    const { status, body } = await call(base, 'copy_file', { src: ref, dest });
    expect(status).toBe(200);
    expect(body).toMatchObject({ src: ref, dest: `${KB_DIR}/${dest}`, copied: true });
    expect(await readFile(join(workspaceDir(DRAFT), KB_DIR, dest))).toEqual(SPREADSHEET);

    // Read back at the repository path: the same extraction, now writable,
    // and the staged file is where it was.
    const repoRead = (await call(base, 'read_file', { path: dest })).body;
    const tmpRead = (await call(base, 'read_file', { path: ref })).body;
    expect(repoRead.content).toBe((tmpRead.content as string).replaceAll(ref, `${KB_DIR}/${dest}`));
    expect(repoRead.canWrite).toBe(true);
    expect((await call(base, 'file_stat', { path: dest })).body).toMatchObject({ managed: false, movable: true, deletable: true, textEditable: false });
    expect(await readFile(join(ownerDir(), 'chat-uploads/plan-a1b2c3d4e5f6.xlsx'))).toEqual(SPREADSHEET);
  });

  it('the dry run previews the access the staged file carries in, as a repository copy does', async () => {
    const base = await start();
    const staged = '---\nread:\n  - deny everyone\n---\n# Staged\n';
    await stage('a.md', staged);
    previews.length = 0;

    const dry = await call(base, 'copy_file', { src: '__tmp__/a.md', dest: 'KnowledgeBase/a.md', dryRun: true });

    expect(dry.status).toBe(200);
    // The ref as the source, its text as what travels: the same relocation
    // reading a repository source gets, never "nothing travels".
    expect(previews).toEqual([
      [expect.any(String), 'e@x', '__tmp__/a.md', 'KnowledgeBase/a.md', { sourceRemains: true, sourceContent: staged }],
    ]);
    expect(dry.body.access.after).toEqual({ read: true, write: true, download: true, owner: true });
  });

  it('never replaces what is at the destination', async () => {
    const base = await start();
    await stage('a.md', 'staged');
    await commitFixture('KnowledgeBase/a.md', 'existing');
    const { status, body } = await call(base, 'copy_file', { src: '__tmp__/a.md', dest: 'KnowledgeBase/a.md' });
    expect(status).toBe(409);
    expect(body.error).toContain('already exists');
    expect(await readFile(join(workspaceDir(DRAFT), KB_DIR, 'KnowledgeBase/a.md'), 'utf8')).toBe('existing');
  });

  it('to a path the caller may not write: the refusal any repository write gives, and nothing lands', async () => {
    const base = await start();
    await stage('a.md', 'staged');
    await commitFixture('KnowledgeBase/a.md', 'repository', PROTECTED);
    const fromTmp = await call(base, 'copy_file', { branch: PROTECTED, src: '__tmp__/a.md', dest: 'Locked/a.md' });
    const fromRepo = await call(base, 'copy_file', { branch: PROTECTED, src: 'KnowledgeBase/a.md', dest: 'Locked/a.md' });
    expect(fromTmp.status).toBe(403);
    expect(fromTmp.status).toBe(fromRepo.status);
    expect(fromTmp.body.kind).toBe('write-denied');
    expect(fromTmp.body.error).toBe(fromRepo.body.error);
    // Asked before the source is: a missing staged file is refused the same way.
    const missing = await call(base, 'copy_file', { branch: PROTECTED, src: '__tmp__/gone.md', dest: 'Locked/a.md' });
    expect(missing.body.error).toBe(fromRepo.body.error);
    await expect(stat(join(workspaceDir(PROTECTED), KB_DIR, 'Locked/a.md'))).rejects.toThrow();
  });

  it('a dry run to a path the caller may not write is refused before the staged bytes are read', async () => {
    const base = await start();
    await stage('a.md', '---\nread:\n  - deny everyone\n---\n# Staged\n');
    previews.length = 0;
    const read = vi.spyOn(service, 'readTmpFile');
    try {
      const dry = await call(base, 'copy_file', { branch: PROTECTED, src: '__tmp__/a.md', dest: 'Locked/a.md', dryRun: true });
      expect(dry.status).toBe(200);
      expect(dry.body).toMatchObject({ allowed: false, dryRun: true, copied: false });
      expect(dry.body.kind).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
      // Nothing of the source travels into a denied preview.
      expect(previews).toEqual([
        [expect.any(String), 'e@x', '__tmp__/a.md', 'Locked/a.md', { sourceRemains: true, sourceContent: '' }],
      ]);
    } finally {
      read.mockRestore();
    }
  });

  it('a missing staged file is not-found naming the ref', async () => {
    const base = await start();
    const { status, body } = await call(base, 'copy_file', { src: '__tmp__/gone.xlsx', dest: 'KnowledgeBase/x.xlsx' });
    expect(status).toBe(404);
    expect(body.path).toBe('__tmp__/gone.xlsx');
    expect(JSON.stringify(body)).not.toContain(root);
  });
});

// ── read-only through the ref ────────────────────────────────────────────

describe('every writing tool refuses a tmp ref', () => {
  const REF = '__tmp__/chat-uploads/plan.xlsx';
  const CALLS: Array<[string, Record<string, unknown>]> = [
    ['write_file', { path: REF, content: 'x' }],
    ['write_files', { files: [{ path: REF, content: 'x' }] }],
    ['edit_file', { path: REF, old_string: 'a', new_string: 'b' }],
    ['move_file', { src: REF, dest: 'KnowledgeBase/moved.xlsx' }],
    ['move_file', { src: 'KnowledgeBase/a.md', dest: REF }],
    ['copy_file', { src: 'KnowledgeBase/a.md', dest: REF }],
    ['delete_file', { path: REF }],
    ['delete_folder', { path: '__tmp__/chat-uploads', confirm: true }],
    ['mkdir', { path: '__tmp__/new' }],
    ['unzip', { path: '__tmp__/archive.zip' }],
    ['apply_file_upload', { token: 'x', destination: '__tmp__/chat-uploads' }],
    ['list_files', { path: '__tmp__/chat-uploads' }],
    ['request_file_download', { paths: ['KnowledgeBase/a.md', REF] }],
  ];

  it.each(CALLS)('%s %j', async (tool, args) => {
    const base = await start();
    const staged = await stage('chat-uploads/plan.xlsx', SPREADSHEET);
    await commitFixture('KnowledgeBase/a.md', 'a');
    const { status, body } = await call(base, tool, args);
    expect(status).toBe(400);
    expect(body.kind).toBe('tmp-ref-read-only');
    expect(body.error).toContain('read-only through the ref');
    expect(body.error).toContain('copy_file');
    expect(body.error).toContain(tool);
    // Untouched, and nothing appeared in the repository under the ref's name.
    expect(await readFile(staged)).toEqual(SPREADSHEET);
    await expect(stat(join(workspaceDir(DRAFT), KB_DIR, '__tmp__'))).rejects.toThrow();
    expect(await readFile(join(workspaceDir(DRAFT), KB_DIR, 'KnowledgeBase/a.md'), 'utf8')).toBe('a');
  });

  it('request_file_upload takes no path, so it has no ref to refuse', async () => {
    const base = await start();
    expect((await call(base, 'request_file_upload', { path: REF })).status).toBe(400);
  });
});

// ── the ref reaches the caller's own files ───────────────────────────────

describe("a tmp ref reaches the caller's own staged files and nobody else's", () => {
  it('what somebody else staged is not there: the plain not-found, naming the ref, from every tool that takes one', async () => {
    const base = await start();
    await stage('chat-uploads/notes.txt', 'theirs\n', OTHER);
    await stage('chat-uploads/notes.txt', 'theirs\n', OTHER);
    const ref = '__tmp__/chat-uploads/notes.txt';
    const never = '__tmp__/chat-uploads/never.txt';
    for (const [tool, args] of [
      ['read_file', { path: ref }],
      ['file_stat', { path: ref }],
      ['grep', { path: ref, pattern: 'theirs' }],
      ['copy_file', { src: ref, dest: 'KnowledgeBase/notes.txt' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const { status, body } = await call(base, tool, args);
      expect(status, tool).toBe(404);
      expect(body.kind, tool).toBe('not_found');
      expect(body.path, tool).toBe(ref);
      // The same answer, word for word, as for a file nobody ever staged.
      const nobody = await call(base, tool, { ...args, ...(tool === 'copy_file' ? { src: never } : { path: never }) });
      expect(nobody.status, tool).toBe(404);
      expect(body.error.replaceAll(ref, ''), tool).toBe(nobody.body.error.replaceAll(never, ''));
      expect(JSON.stringify(body), tool).not.toContain('theirs');
    }
    // Nothing of theirs was copied, and the same ref IS the caller's own file once they stage one.
    await expect(stat(join(workspaceDir(DRAFT), KB_DIR, 'KnowledgeBase/notes.txt'))).rejects.toThrow();
    await stage('chat-uploads/notes.txt', 'mine\n');
    expect((await call(base, 'read_file', { path: ref })).body.content).toBe('mine\n');
    expect((await call(base, 'grep', { path: ref, pattern: 'mine' })).body.matches).toHaveLength(1);
  });

  it('the caller cannot reach another owner by spelling their folder into the ref', async () => {
    const base = await start();
    await stage('chat-uploads/plan.xlsx', SPREADSHEET, OTHER);
    for (const ref of [`__tmp__/../${OTHER}/chat-uploads/plan.xlsx`, `__tmp__/${OTHER}/chat-uploads/plan.xlsx`]) {
      const { status, body } = await call(base, 'read_file', { path: ref });
      expect([400, 404], ref).toContain(status);
      expect(JSON.stringify(body), ref).not.toContain('supply chain');
    }
  });

  it('WorkspaceService.stageTmpFile lays a file out where the owner, and only the owner, reads it back', async () => {
    await start();
    const ref = await service.stageTmpFile(ME, 'chat-uploads/plan.xlsx', SPREADSHEET);
    expect(ref).toBe('__tmp__/chat-uploads/plan.xlsx');
    expect(await readFile(join(ownerDir(), 'chat-uploads/plan.xlsx'))).toEqual(SPREADSHEET);
    expect(await service.readTmpFile(ME, ref)).toEqual(SPREADSHEET);
    expect((await service.statTmpFile(ME, ref)).size).toBe(SPREADSHEET.length);
    await expect(service.readTmpFile(OTHER, ref)).rejects.toBeInstanceOf(PathNotFoundError);
    await expect(service.readTmpFile(ME, '__tmp__/chat-uploads')).rejects.toThrow(/names a folder/);
    await expect(service.readTmpFile(ME, `__tmp__/../${KB_DIR}/x`)).rejects.toThrow(/`\.\.` segment/);
    await expect(service.readTmpFile(ME, '__tmp__/gone.xlsx')).rejects.toMatchObject({ path: '__tmp__/gone.xlsx' });
    // Staging again replaces: a staged file is the stager's own scratch.
    await service.stageTmpFile(ME, 'chat-uploads/plan.xlsx', Buffer.from('v2'));
    expect((await service.readTmpFile(ME, ref)).toString()).toBe('v2');
    // Nothing lands in a workspace directory: a staged file belongs to no branch.
    for (const branch of [DRAFT, PROTECTED]) await expect(stat(join(workspaceDir(branch), 'tmp'))).rejects.toThrow();
    // The path obeys the ref's rules, and the refusal names the one it breaks.
    await expect(service.stageTmpFile(ME, '../escape.txt', Buffer.from('x'))).rejects.toThrow(/`\.\.` segment/);
    await expect(service.stageTmpFile(ME, '/abs.txt', Buffer.from('x'))).rejects.toThrow(/absolute/);
    await expect(service.stageTmpFile(ME, 'a\\b.txt', Buffer.from('x'))).rejects.toThrow(/backslash/);
    await expect(service.stageTmpFile(ME, 'folder/', Buffer.from('x'))).rejects.toThrow(/names a folder/);
    await expect(stat(join(stagedRoot(), 'tmp', 'escape.txt'))).rejects.toThrow();
    // An owner id that is not one path segment is a programming error, not a folder to make.
    for (const bad of ['', '.', '..', 'a/b', 'a\\b']) {
      await expect(service.stageTmpFile(bad, 'x.txt', Buffer.from('x')), bad).rejects.toThrow(/owner id/);
      await expect(service.readTmpFile(bad, '__tmp__/x.txt'), bad).rejects.toThrow(/owner id/);
    }
  });

  it('the constructor\'s default keeps the staged files beside the workspaces root, outside it', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ws-tmp-default-'));
    try {
      const wsRoot = join(parent, 'workspaces');
      await mkdir(wsRoot);

      const own = new WorkspaceService(
        wsRoot,
        'https://example.invalid/kb.git',
        { kbDirName: KB_DIR, ...oneDefaultBranch(PROTECTED), layout: DEFAULT_KB_LAYOUT },
        realDisk(),
        undefined,
        undefined,
        undefined,
        onlyRepository(testKbRepository(wsRoot, KB_DIR, 'https://example.invalid/kb.git')),
      );
      const ref = await own.stageTmpFile(ME, 'a.txt', Buffer.from('beside'));
      expect(await readFile(join(parent, 'staged-files', 'tmp', ME, 'a.txt'), 'utf8')).toBe('beside');
      expect((await own.readTmpFile(ME, ref)).toString()).toBe('beside');
      expect((await fsp.readdir(wsRoot))).toEqual([]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("never stages through a link: not on the way, not at the file's own name, not where the owner's folder or tmp/ should be", async () => {
    await start();
    await commitFixture('secret.md', 'repository secret');
    await mkdir(ownerDir(), { recursive: true });
    // A link on the way.
    await symlink(join(workspaceDir(DRAFT), KB_DIR), join(ownerDir(), 'kb'));
    await expect(service.stageTmpFile(ME, 'kb/planted.md', Buffer.from('x'))).rejects.toThrow(/link that leads out/);
    await expect(stat(join(workspaceDir(DRAFT), KB_DIR, 'planted.md'))).rejects.toThrow();
    // Nor are folders made through it: the link is refused before anything
    // beyond it is created, so nothing lands where the link leads.
    await expect(service.stageTmpFile(ME, 'kb/deep/er/planted.md', Buffer.from('x'))).rejects.toThrow(/link that leads out/);
    await expect(stat(join(workspaceDir(DRAFT), KB_DIR, 'deep'))).rejects.toThrow();
    // A link at the file's own name: a write would follow it into the repository.
    await symlink(join(workspaceDir(DRAFT), KB_DIR, 'secret.md'), join(ownerDir(), 'secret.md'));
    await expect(service.stageTmpFile(ME, 'secret.md', Buffer.from('overwritten'))).rejects.toThrow(/not a file/);
    expect(await readFile(join(workspaceDir(DRAFT), KB_DIR, 'secret.md'), 'utf8')).toBe('repository secret');
    // A link standing where the owner's folder should be: both real paths
    // would agree about the link's target, so it is refused before any of that.
    await symlink(join(workspaceDir(DRAFT), KB_DIR), ownerDir(OTHER));
    await expect(service.stageTmpFile(OTHER, 'planted.md', Buffer.from('x'))).rejects.toThrow(/not a folder of this workspace/);
    await expect(service.readTmpFile(OTHER, '__tmp__/secret.md')).rejects.toThrow(/not a folder of this workspace/);
    await expect(stat(join(workspaceDir(DRAFT), KB_DIR, 'planted.md'))).rejects.toThrow();
  });

  it('never stages through a link standing where tmp/ itself should be', async () => {
    await start();
    await mkdir(stagedRoot(), { recursive: true });
    await symlink(join(workspaceDir(PROTECTED), KB_DIR), join(stagedRoot(), 'tmp'));
    await expect(service.stageTmpFile(ME, 'planted.md', Buffer.from('x'))).rejects.toThrow(/not a folder of this workspace/);
    await expect(service.readTmpFile(ME, '__tmp__/planted.md')).rejects.toThrow(/not a folder of this workspace/);
    await expect(stat(join(workspaceDir(PROTECTED), KB_DIR, 'planted.md'))).rejects.toThrow();
    await expect(stat(join(workspaceDir(PROTECTED), KB_DIR, ME))).rejects.toThrow();
  });
});

describe('the periodic sweep of the staged files', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const age = async (abs: string, days: number) => {
    const when = new Date(Date.now() - days * DAY);
    await utimes(abs, when, when);
  };

  it('removes an entry last modified eight days ago and keeps one modified yesterday, for every owner, in the one staged-files folder', async () => {
    await start();
    const old = await stage('chat-uploads/old.xlsx', SPREADSHEET);
    const fresh = await stage('chat-uploads/fresh.xlsx', SPREADSHEET);
    const theirs = await stage('chat-uploads/theirs.xlsx', SPREADSHEET, OTHER);
    const oldFolder = await stage('sharepoint/abc/doc.docx', docxBytes('x'));
    await age(old, 8);
    await age(fresh, 1);
    await age(theirs, 8);
    await age(oldFolder, 8);
    await age(dirname(oldFolder), 8);
    await age(join(ownerDir(), 'sharepoint'), 8);
    // `chat-uploads/` itself is young (an upload landed in it yesterday): the
    // old file in it goes all the same, judged on its own.
    const { removed } = await service.sweepTmp();
    await expect(stat(old)).rejects.toThrow();
    await expect(stat(theirs)).rejects.toThrow();
    expect(await readFile(fresh)).toEqual(SPREADSHEET);
    await expect(stat(join(ownerDir(), 'sharepoint'))).rejects.toThrow();
    // Both owners' old files, then the folders the old docx emptied that were old themselves: one sweep, one count.
    expect(removed).toBe(5);
    expect((await stat(join(ownerDir(), 'chat-uploads'))).isDirectory()).toBe(true);
  });

  it('keeps the tmp folder itself, however old, and an old folder that still holds a young file', async () => {
    await start();
    const file = await stage('a.txt', 'x');
    const young = await stage('old-folder/young.txt', 'y');
    await age(file, 8);
    await age(young, 1);
    await age(dirname(young), 8);
    await age(join(stagedRoot(), 'tmp'), 8);
    await service.sweepTmp();
    await expect(stat(file)).rejects.toThrow();
    expect(await readFile(young, 'utf8')).toBe('y');
    expect((await stat(join(stagedRoot(), 'tmp'))).isDirectory()).toBe(true);
  });

  it('removes a stale link as the link, never what it points at', async () => {
    await start();
    await commitFixture('keep.md', 'kept');
    await mkdir(join(stagedRoot(), 'tmp'), { recursive: true });
    const link = join(stagedRoot(), 'tmp', 'kb');
    await symlink(join(workspaceDir(DRAFT), KB_DIR), link);
    const when = new Date(Date.now() - 8 * DAY);
    const { lutimes } = await import('node:fs/promises');
    await lutimes(link, when, when);
    await service.sweepTmp();
    await expect(stat(link)).rejects.toThrow();
    expect(await readFile(join(workspaceDir(DRAFT), KB_DIR, 'keep.md'), 'utf8')).toBe('kept');
  });

  it('is a job the workspace service declares: hourly, once across the deployment', async () => {
    await start();
    expect(service.jobs().map(({ name, runs, everyMs }) => ({ name, runs, everyMs }))).toEqual([
      { name: 'workspace-tmp-sweep', runs: 'once', everyMs: 60 * 60 * 1000 },
    ]);
  });

  it('is what the platform runs on its timer: at start, then every interval, until stopped', async () => {
    await start();
    const abs = await stage('old.txt', 'x');
    await age(abs, 8);
    // The declared job, run as a server-worker runs it, at a pace a test can wait for.
    const runner = new JobRunner(new AlwaysHeldLease());
    let sweeps = 0;
    const [job] = service.jobs();
    runner.register({
      ...job!,
      everyMs: 20,
      run: async (signal) => {
        sweeps += 1;
        await job!.run(signal);
      },
    });
    runner.start();
    // Until it has run twice, however long a sweep takes on this disk: the
    // next period starts when a run ends, so no fixed wait fits two of them.
    await vi.waitFor(() => expect(sweeps).toBeGreaterThanOrEqual(2), { timeout: 10_000, interval: 10 });
    await runner.stop();
    await expect(stat(abs)).rejects.toThrow();
    const stopped = sweeps;
    expect(stopped).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 60));
    expect(sweeps).toBe(stopped);
  });

  it('stopping cancels the sweep in flight: it removes nothing more, and the stop waits for it to end', async () => {
    await start();
    const files: string[] = [];
    for (const owner of [ME, OTHER]) {
      for (let i = 0; i < 3; i += 1) {
        const abs = await stage(`old-${i}.txt`, 'x', owner);
        await age(abs, 8);
        files.push(abs);
      }
    }
    const signals: AbortSignal[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let ended = false;
    const runner = new JobRunner(new AlwaysHeldLease());
    const [job] = service.jobs();
    runner.register({
      ...job!,
      run: async (signal) => {
        signals.push(signal);
        // Stopped before the sweep gets to look at anything.
        await held;
        await job!.run(signal);
        ended = true;
      },
    });
    runner.start();
    await new Promise((r) => setTimeout(r, 20));
    const stopping = runner.stop();
    expect(signals[0]!.aborted).toBe(true);
    release();
    await stopping;
    expect(ended).toBe(true);
    for (const abs of files) expect(await readFile(abs, 'utf8')).toBe('x');
    // Not cancelled, the same sweep removes them all.
    await service.sweepTmp();
    for (const abs of files) await expect(stat(abs)).rejects.toThrow();
  });

  it('a stop that comes while an entry is being looked at removes nothing more, that entry included', async () => {
    await start();
    const abs = await stage('old.txt', 'x');
    await age(abs, 8);
    const stop = new AbortController();
    const lstat = fsp.lstat.bind(fsp);
    // The stop lands DURING the look at the old file, after the abort check
    // that came before it.
    const spy = vi.spyOn(fsp, 'lstat').mockImplementation((async (p: string, ...rest: unknown[]) => {
      const stat = await (lstat as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      if (String(p) === abs) stop.abort();
      return stat;
    }) as typeof fsp.lstat);
    try {
      const { removed } = await service.sweepTmp(undefined, undefined, stop.signal);
      expect(stop.signal.aborted).toBe(true);
      expect(removed).toBe(0);
    } finally {
      spy.mockRestore();
    }
    expect(await readFile(abs, 'utf8')).toBe('x');
  });

  it('sweeps at seven days', () => {
    expect(TMP_MAX_AGE_MS).toBe(7 * DAY);
  });
});

// ── the agent guide ──────────────────────────────────────────────────────

describe('the agent guide\'s file-tools section describes the ref', () => {
  it("states the ref, that it reaches the caller's own files, that it is read-only, copy_file to keep, and up to seven days", async () => {
    const rule = sharedFileRules(DEFAULT_KB_LAYOUT, '').find((r) => r.id === 'workspace-tmp')!.body;
    expect(rule).toContain('`__tmp__/<path>`');
    expect(rule).not.toContain('`tmp/` folder');
    expect(rule).not.toMatch(/default branch/);
    expect(rule).toContain('to you and to no branch');
    expect(rule).toContain('whichever branch the call names');
    expect(rule).toContain('YOU staged');
    expect(rule).toContain("nobody else's staged files");
    expect(rule).toContain('read-only');
    expect(rule).toContain('copy_file it to a repository path');
    expect(rule).toContain('up to seven days');
    for (const tool of ['read_file', 'file_stat', 'grep', 'copy_file']) expect(rule).toContain(tool);
    expect(sharedFileRulesSection(DEFAULT_KB_LAYOUT, '')).toContain(rule);
    const sections = await agentGuideSections(DEFAULT_KB_LAYOUT);
    const files = sections.find((s) => s.id === WORKING_WITH_FILES_SECTION_ID)!;
    expect(files.body).toContain(rule);
  });
});

// ── the former tmp folders ───────────────────────────────────────────────

describe('removeFormerTmpFolders', () => {
  it('removes every workspace directory\'s tmp/, whole and whatever its age, and leaves the rest of the root alone', async () => {
    await start();
    await commitFixture('keep.md', 'kept');
    const fresh = join(workspaceDir(DRAFT), 'tmp', ME, 'chat-uploads', 'fresh.txt');
    const other = join(workspaceDir(PROTECTED), 'tmp', OTHER, 'x.txt');
    for (const abs of [fresh, other]) {
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, 'former');
    }
    // A workspace directory without one, and a plain file at the root.
    await mkdir(join(workspaceDir(SECOND_REPO_BRANCH), KB_DIR), { recursive: true });
    await writeFile(join(root, 'plain-file'), 'plain');
    // The new folder is not touched.
    const staged = await stage('kept.txt', 'staged');

    await service.removeFormerTmpFolders();

    await expect(stat(join(workspaceDir(DRAFT), 'tmp'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(workspaceDir(PROTECTED), 'tmp'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(workspaceDir(DRAFT), KB_DIR, 'keep.md'), 'utf8')).toBe('kept');
    expect((await stat(join(workspaceDir(SECOND_REPO_BRANCH), KB_DIR))).isDirectory()).toBe(true);
    expect(await readFile(join(root, 'plain-file'), 'utf8')).toBe('plain');
    expect(await readFile(staged, 'utf8')).toBe('staged');
  });

  it('a missing workspaces root is nothing to do', async () => {
    await start();
    const gone = await mkdtemp(join(tmpdir(), 'ws-tmp-gone-'));
    await rm(gone, { recursive: true, force: true });
    const svc = newWorkspaceService(gone, 'https://example.invalid/kb.git', testKbContext(), realDisk());
    await expect(svc.removeFormerTmpFolders()).resolves.toBeUndefined();
    await expect(stat(gone)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('one folder that cannot be removed is said in the log, and the others still go', async () => {
    await start();
    for (const branch of [DRAFT, PROTECTED]) await mkdir(join(workspaceDir(branch), 'tmp', ME), { recursive: true });
    const stuck = join(workspaceDir(DRAFT), 'tmp');
    const rmReal = fsp.rm.bind(fsp);
    const spy = vi.spyOn(fsp, 'rm').mockImplementation((async (p: string, ...rest: unknown[]) => {
      if (String(p) === stuck) throw Object.assign(new Error(`EBUSY: resource busy, rm '${p}'`), { code: 'EBUSY' });
      return (rmReal as (...a: unknown[]) => Promise<void>)(p, ...rest);
    }) as typeof fsp.rm);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(service.removeFormerTmpFolders()).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    const logged = warn.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    warn.mockRestore();
    expect((await stat(stuck)).isDirectory()).toBe(true);
    await expect(stat(join(workspaceDir(PROTECTED), 'tmp'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(logged).toContain(`the former tmp folder of "${encodeURIComponent(DRAFT)}" could not be removed`);
  });
});

// ── the staged-files folder is not a path ────────────────────────────────

describe('the staged-files folder is not reachable as a path', () => {
  it('a path that climbs to it, or a link in the space that leads to it, is refused and reads nothing', async () => {
    const base = await start();
    await stage('secret.txt', 'staged secret');
    const name = `${root.split('/').pop()}.staged-files`;
    for (const path of [
      `../staged-files/tmp/${ME}/secret.txt`,
      `../../${name}/tmp/${ME}/secret.txt`,
      `${KB_DIR}/../../../${name}/tmp/${ME}/secret.txt`,
      `KnowledgeBase/../../../../${name}/tmp/${ME}/secret.txt`,
      `${stagedRoot()}/tmp/${ME}/secret.txt`,
    ]) {
      for (const [tool, body] of [
        ['read_file', { path }],
        ['file_stat', { path }],
        ['grep', { pattern: 'secret', path }],
        ['copy_file', { src: path, dest: 'KnowledgeBase/copied.txt' }],
      ] as const) {
        const res = await call(base, tool, body);
        expect(res.status, `${tool} ${path}`).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(res.body), `${tool} ${path}`).not.toContain('staged secret');
      }
    }
    // A link inside the space that leads to the folder.
    await mkdir(join(workspaceDir(DRAFT), KB_DIR, 'KnowledgeBase'), { recursive: true });
    await symlink(stagedRoot(), join(workspaceDir(DRAFT), KB_DIR, 'KnowledgeBase', 'staged'));
    await symlink(join(ownerDir(), 'secret.txt'), join(workspaceDir(DRAFT), KB_DIR, 'KnowledgeBase', 'secret-link.txt'));
    for (const path of [`KnowledgeBase/staged/tmp/${ME}/secret.txt`, 'KnowledgeBase/secret-link.txt']) {
      for (const [tool, body] of [
        ['read_file', { path }],
        ['file_stat', { path }],
        ['grep', { pattern: 'secret', path }],
        ['copy_file', { src: path, dest: 'KnowledgeBase/copied.txt' }],
      ] as const) {
        const res = await call(base, tool, body);
        expect(JSON.stringify(res.body), `${tool} ${path}`).not.toContain('staged secret');
        if (tool !== 'grep') expect(res.status, `${tool} ${path}`).toBeGreaterThanOrEqual(400);
      }
    }
    const grepAll = await call(base, 'grep', { pattern: 'staged secret' });
    expect(JSON.stringify(grepAll.body)).not.toContain('staged secret');
    await expect(stat(join(workspaceDir(DRAFT), KB_DIR, 'KnowledgeBase/copied.txt'))).rejects.toThrow();
  });
});
