import { primaryBranch } from '../../../__tests__/branch-refs.js';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { createGitInternalsRouteGuard } from '../../../__tests__/tool-wiring.js';
import { gitFolderFileSpellings } from '../../../__tests__/git-folder-spellings.js';
import { GIT_INTERNALS_MESSAGE, GitInternalsError } from '../../../shared/domain-errors.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { WorkspaceMutex } from '../../kb-fs/index.js';
import type { IAccessControl } from '../../access/index.js';
import type { AuthService } from '../../auth/index.js';
import { createDiffRoutes } from '../diff.routes.js';
import { DiffService, type DraftReviewRows } from '../diff.service.js';

/**
 * Security regression, the diff module's share of it: the repository's
 * internal git folder is unreachable through the review routes and through
 * `DiffService` itself, in every spelling — plain, dotted, percent-encoded,
 * upper-case — and through a symbolic link in the repository that points into
 * it. Each refusal is the same 403 with the same message, whether or not
 * anything is at the path, and leaves the git folder exactly as it was. The
 * workspace tools and routes are held to the same rule, with the same
 * spellings, in `workspace/__tests__/git-internals.security.test.ts`.
 *
 * Real disk, a real WorkspaceService and DiffService; only the lock service
 * and the access rules are stubbed (allow-all), so nothing but the git-folder
 * rule can refuse.
 */

const KB = 'knowledge-base';
const BRANCH = 'main';
const WS = workspaceIdForBranch(primaryBranch(BRANCH));
const USER = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };

/** Every spelling of a path INSIDE the git folder (see `gitFolderFileSpellings`). */
const fileForms = (name: string): Record<string, string> => gitFolderFileSpellings(KB, name);

/**
 * The absolute forms name the workspace on disk, which only exists once the
 * temp root does — so they carry a placeholder until the test runs.
 */
const resolved = (form: string): string => form.replace('{{WORKSPACE_DIR}}', workspaceDir);

const FILE_FORMS = { ...fileForms('config'), 'symlinked file': `${KB}/cfglink` };
const MISSING_FORMS = fileForms('no-such-file');

let root = '';
let workspaceDir = '';
let gitSnapshot = '';

async function snapshotGit(): Promise<string> {
  const gitDir = join(workspaceDir, KB, '.git');
  const names = (await readdir(gitDir, { recursive: true })).sort();
  return JSON.stringify({ names, config: await readFile(join(gitDir, 'config'), 'utf8') });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'diff-git-internals-sec-'));
  workspaceDir = join(root, WS);
  const kb = join(workspaceDir, KB);
  await mkdir(join(kb, '.git', 'refs', 'heads'), { recursive: true });
  await writeFile(join(kb, '.git', 'config'), '[credential]\n\thelper = store --file=/secret\n');
  await writeFile(join(kb, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await mkdir(join(kb, 'Notes'), { recursive: true });
  await writeFile(join(kb, 'Notes', 'a.md'), '# A\nhelper\n');
  await symlink('.git', join(kb, 'gitlink'));
  await symlink('.git/config', join(kb, 'cfglink'));
  await symlink('gitlink', join(kb, 'chained'));
  await symlink(join(KB, '.git'), join(workspaceDir, '..link'));
  gitSnapshot = await snapshotGit();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const allowAll = {
  canRead: async () => true,
  canReadBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  canWrite: async () => true,
  canWriteBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  canWriteBatchAtRef: async (_w: string, _r: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  canDownload: async () => true,
  canDownloadBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  canOwner: async () => true,
  eligibleWritersAtRef: async () => [],
} as unknown as IAccessControl;

/**
 * The ONE refusal, for every spelling: the WHOLE body, not a search through
 * it, so no field beside the sanitized message can carry a spelling of the
 * caller's path. The routes add the error's `kind`, so the shape the answer
 * claims is the one it is held to, exactly.
 */
async function expectRefused(res: Response): Promise<void> {
  const body = (await res.json()) as Record<string, unknown>;
  expect(res.status).toBe(403);
  expect(body).toEqual(
    'kind' in body ? { kind: 'git-internals', error: GIT_INTERNALS_MESSAGE } : { error: GIT_INTERNALS_MESSAGE },
  );
}

describe('review routes refuse the git folder', () => {
  let server: Server | undefined;
  let baseUrl = '';
  let acquireLock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    acquireLock = vi.fn(async () => ({ acquired: true, lock: { holderUserId: USER.id, holderName: USER.name } }));
    const versionControl = {
      getLock: vi.fn(async () => null),
      acquireLock,
      releaseLock: vi.fn(async () => null),
      releaseLockNoCommit: vi.fn(async () => undefined),
      releaseLockUntouched: vi.fn(async () => undefined),
      commitChanges: vi.fn(async () => null),
    };
    const service = newWorkspaceService(root, 'https://example.invalid/kb.git', testKbContext({ kbDirName: KB, branchModel: { defaultBranch: BRANCH, protectedBranches: [BRANCH] } }), realDisk());
    const diffService = new DiffService(service, new WorkspaceMutex(), KB);
    const app = express();
    app.use(express.json());
    app.use('/api', (req, _res, next) => {
      (req as unknown as { userId: string }).userId = USER.id;
      next();
    });
    // Exactly the production mounting: ONE guard for the whole prefix, ahead
    // of every router under it — so the review routes are covered by the fact
    // of their path, not by their own guard.
    app.use('/api/workspace/:id', createGitInternalsRouteGuard(service));
    app.use(
      '/api',
      createDiffRoutes(
        diffService,
        { getUserById: vi.fn(async () => USER) } as unknown as AuthService,
        versionControl as unknown as IVersionControlService,
        allowAll,
        KB,
        // Nothing reaches a writer: the guard refuses first.
        vi.fn(async () => null),
      ),
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    expect(acquireLock).not.toHaveBeenCalled();
    expect(await snapshotGit()).toBe(gitSnapshot);
  });

  const json = (method: string, url: string, body: unknown) =>
    fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const reviewRoutes: Array<[string, (p: string) => Promise<Response>]> = [
    ['review diff (GET /review/file)', (p) => fetch(`${baseUrl}/api/workspace/${WS}/review/file?path=${encodeURIComponent(p)}`)],
    ['review accept (POST /review/accept)', (p) => json('POST', `${baseUrl}/api/workspace/${WS}/review/accept`, { path: p })],
    ['review reject (POST /review/reject)', (p) => json('POST', `${baseUrl}/api/workspace/${WS}/review/reject`, { path: p })],
  ];

  for (const [name, send] of reviewRoutes) {
    describe(name, () => {
      it.each(Object.entries(FILE_FORMS))('%s form', async (_form, raw) => {
        await expectRefused(await send(resolved(raw)));
      });

      it('answers a missing path exactly as an existing one', async () => {
        for (const form of Object.keys(MISSING_FORMS)) {
          const existing = await send(resolved(fileForms('config')[form]));
          const missing = await send(resolved(MISSING_FORMS[form]));
          expect(missing.status).toBe(existing.status);
          expect(await missing.json()).toEqual(await existing.json());
        }
      });
    });
  }
});

describe('DiffService refuses the git folder on its own', () => {
  // As on a draft, the one place the review reads files: a ledger, and the
  // draft's files read from the real folder (links and all), so a path the
  // rule let through WOULD be read. Nothing is pending on a default branch,
  // so there the service reads no path at all.
  let diffService: DiffService;
  let reads: string[];

  beforeEach(() => {
    reads = [];
    const ledger: DraftReviewRows = {
      rows: async () => new Map(),
      before: async () => undefined,
      bytesOf: async () => Buffer.alloc(0),
      confirm: async () => {},
      clock: async () => ({ at: new Date().toISOString() }),
      clear: async () => {},
    };
    const repoDir = join(workspaceDir, KB);
    const workspaces = {
      readPlaceOf: async () => ({
        repoDir,
        gitDir: repoDir,
        store: {
          files: {
            readBytes: async (abs: string) => {
              reads.push(abs);
              return readFile(abs);
            },
          },
        },
      }),
    } as unknown as ConstructorParameters<typeof DiffService>[0];
    diffService = new DiffService(workspaces, new WorkspaceMutex(), KB);
    diffService.reviewDraftsWith(ledger);
  });

  afterEach(async () => {
    expect(await snapshotGit()).toBe(gitSnapshot);
  });

  const ops: Array<[string, (p: string) => Promise<unknown>]> = [
    ['fileDiff', (p) => diffService.fileDiff(WS, p)],
    ['acceptOne', (p) => diffService.acceptOne(WS, p)],
    ['revertPlan', (p) => diffService.revertPlan(WS, [p])],
  ];

  for (const [name, run] of ops) {
    it.each(Object.entries(FILE_FORMS))(`${name} — %s form`, async (_form, raw) => {
      const p = resolved(raw);
      await expect(run(p)).rejects.toBeInstanceOf(GitInternalsError);
      expect(reads).toEqual([]);
    });
  }

  it('refuses a path through a link made after the start, before anything is read', async () => {
    await symlink('.git', join(workspaceDir, KB, 'gitlink-diff'));
    await expect(diffService.fileDiff(WS, `${KB}/gitlink-diff/config`)).rejects.toMatchObject({ status: 403 });
    expect(reads).toEqual([]);
  });

  it('an ordinary file still diffs', async () => {
    await expect(diffService.fileDiff(WS, `${KB}/Notes/a.md`)).resolves.toMatchObject({ path: `${KB}/Notes/a.md`, kind: 'modified' });
  });
});
