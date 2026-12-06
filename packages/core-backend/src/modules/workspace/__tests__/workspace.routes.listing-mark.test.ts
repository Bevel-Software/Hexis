import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { archiveLandingFor } from '../../../__tests__/archive-landing.js';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import type { IAccessControl } from '../../access/index.js';
import type { ICreatorAccess } from '../../access-model/index.js';
import type { IAdminAccessService } from '../../admin/index.js';
import type { VersionControlEventBus } from '../../version-control/index.js';
import type { AuthService } from '../../auth/index.js';
import { createWorkspaceRoutes } from '../workspace.routes.js';
import type { WorkspaceService } from '../workspace.service.js';

/**
 * What `PUT /file` says about the tree in the events it emits.
 *
 * Every write emits `fs-tree-changed`, and every open file explorer answers
 * that event by asking for the whole tree. A save that only edited a file
 * that was already there cannot have changed the tree, and says so
 * (`listingUnchanged`); anything that can have changed it says nothing.
 */

const USER = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };
const WS = 'main';
const KB = 'knowledge-base';
const PAGE = '---\nread: [Sales]\n---\n\n# Name\nA page\n';

describe('PUT /workspace/:id/file — what its events say about the tree', () => {
  let root: string;
  let server: Server;
  let baseUrl: string;
  let emitted: { kind: string; listingUnchanged?: true; path?: string }[];
  let heldBy: string | null;
  let versionControlService: IVersionControlService;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-listing-mark-'));
    await fs.mkdir(path.join(root, KB, 'Data'), { recursive: true });
    await fs.writeFile(path.join(root, KB, 'Data', 'page.md'), PAGE);
    await fs.writeFile(path.join(root, KB, 'Data', 'access.md'), 'read: [Sales]\n');
    await fs.writeFile(path.join(root, KB, 'Data', 'table.csv'), 'a,b\n');
    await fs.writeFile(path.join(root, KB, 'Data', 'notes.txt'), '---\nread: [Sales]\n---\nA note\n');
    emitted = [];
    heldBy = null;
    const workspaceService = {
      getWorkspacePath: async () => root,
      // A draft with a checkout: its writes go to it.
      writesToStore: async () => false,
      withPathTurn: async (_id: string, _p: string, op: () => Promise<unknown>) => op(),
      withPathTurns: async (_id: string, _p: readonly string[], op: () => Promise<unknown>) => op(),
      writeFile: async (_id: string, p: string, content: string) => {
        await fs.mkdir(path.dirname(path.join(root, p)), { recursive: true });
        await fs.writeFile(path.join(root, p), content);
      },
      // An archive of two files, one of them already there: both are written
      // before the route locks either, as the real extraction does.
      unzipFile: async () => {
        await fs.writeFile(path.join(root, KB, 'Data', 'page.md'), `${PAGE}\nFrom the archive.\n`);
        await fs.writeFile(path.join(root, KB, 'Data', 'unpacked.md'), '# Name\nUnpacked\n');
        return { extracted: [`${KB}/Data/page.md`, `${KB}/Data/unpacked.md`], skipped: [] };
      },
    } as unknown as WorkspaceService;
    versionControlService = {
      getLock: vi.fn(async () => (heldBy ? { holderUserId: heldBy } : null)),
      acquireLock: vi.fn(async () => ({ acquired: true, lock: { holderUserId: USER.id, holderName: 'Alice' } })),
      releaseLock: vi.fn(async () => null),
      releaseLockNoCommit: vi.fn(async () => undefined),
      releaseLockUntouched: vi.fn(async () => undefined),
    } as unknown as IVersionControlService;
    const app = express();
    app.use(express.json());
    app.use('/api', (req, _res, next) => {
      (req as unknown as { userId: string }).userId = USER.id;
      next();
    });
    app.use(
      '/api',
      createWorkspaceRoutes(
        workspaceService,
        { getUserById: vi.fn(async () => USER) } as unknown as AuthService,
        versionControlService,
        { emit: (e: { kind: string }) => void emitted.push(e) } as unknown as VersionControlEventBus,
        { canRead: async () => true, canReadBatch: async (_w: string, _e: string, ps: string[]) => new Map(ps.map((p) => [p, true])) } as unknown as IAccessControl,
        testKbContext({ kbDirName: KB }),
        { planForCreate: async () => null, noteAccessFileWritten: () => {} } as unknown as ICreatorAccess,
        { isAdmin: async () => true } as unknown as IAdminAccessService,
        realDisk(),
        undefined,
        undefined,
        archiveLandingFor({ workspaceService, versionControl: versionControlService, kbDirName: KB }),
      ),
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function save(file: string, content: string): Promise<void> {
    const res = await fetch(`${baseUrl}/api/workspace/${WS}/file?path=${encodeURIComponent(`${KB}/${file}`)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    expect(res.status).toBe(200);
  }
  const treeEvents = () => emitted.filter((e) => e.kind === 'fs-tree-changed');
  /** The one tree event of a save, when it says nothing about the listing. */
  const expectOneUnmarked = () => {
    expect(treeEvents()).toHaveLength(1);
    expect(treeEvents()[0]).not.toHaveProperty('listingUnchanged');
  };

  it('an unzip says nothing about the listing: the tree is asked for', async () => {
    // An archive adds files, so no event of its extraction may say the listing is unchanged.
    const res = await fetch(`${baseUrl}/api/workspace/${WS}/unzip`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: `${KB}/Data/pack.zip` }),
    });
    expect(res.status).toBe(200);
    expect(treeEvents().length).toBeGreaterThan(0);
    for (const event of treeEvents()) expect(event).not.toHaveProperty('listingUnchanged');
  });

  it('a save of the body of an existing page says the listing is unchanged', async () => {
    await save('Data/page.md', `${PAGE}\nMore.\n`);
    expect(treeEvents()).toEqual([expect.objectContaining({ listingUnchanged: true })]);
  });

  it('a save of an existing file of another kind says so too', async () => {
    await save('Data/table.csv', 'a,b\n1,2\n');
    expect(treeEvents()).toEqual([expect.objectContaining({ listingUnchanged: true })]);
  });

  it('a save of the body of a file of another kind with its own access entries says the listing is unchanged', async () => {
    await save('Data/notes.txt', '---\nread: [Sales]\n---\nA note, longer\n');
    expect(treeEvents()).toEqual([expect.objectContaining({ listingUnchanged: true })]);
  });

  // The access gate reads a file's own entries whatever its kind: a .txt whose `---` block
  // changes may now be hidden from someone who could read it, so the tree must be asked for.
  it('a save that changed the own access entries of a file of another kind says nothing', async () => {
    await save('Data/notes.txt', '---\nread: [Finance]\n---\nA note\n');
    expectOneUnmarked();
  });

  it('a save that added access entries to a file of another kind that had none says nothing', async () => {
    await save('Data/table.csv', '---\nread: [Finance]\n---\na,b\n');
    expectOneUnmarked();
  });

  it('a save that removed the access entries of a file of another kind says nothing', async () => {
    await save('Data/notes.txt', 'A note\n');
    expectOneUnmarked();
  });

  it('a new file says nothing, so the tree is asked for', async () => {
    await save('Data/new.md', '# Name\nNew\n');
    expectOneUnmarked();
  });

  it('a save that changed the page\'s own access entries says nothing', async () => {
    await save('Data/page.md', PAGE.replace('[Sales]', '[Sales, Finance]'));
    expectOneUnmarked();
  });

  it('a save that changed an entry behind a padded fence says nothing', async () => {
    const padded = '--- \nread: [Sales]\n--- \n\n# Name\nA page\n';
    await fs.writeFile(path.join(root, KB, 'Data', 'page.md'), padded);
    await save('Data/page.md', padded.replace('[Sales]', '[Finance]'));
    expectOneUnmarked();
  });

  it('a save of an access.md says nothing', async () => {
    await save('Data/access.md', 'read: [Finance]\n');
    expectOneUnmarked();
  });

  // What the page was before is read once the path's lock is this request's.
  // Here another holder's save lands while this request waits for the lock:
  // it opens the page, and this save closes it again, which changes who may
  // read it. Compared with the page as it was before that save, the two
  // would look the same.
  const OPENED = '# Name\nA page\n';
  const anotherHoldersSave = () => fs.writeFile(path.join(root, KB, 'Data', 'page.md'), OPENED);

  it('a save that waited for the lock is compared with what the previous holder saved', async () => {
    vi.mocked(versionControlService.acquireLock).mockImplementationOnce(async () => {
      // The previous holder saves and releases; then the lock is granted.
      await anotherHoldersSave();
      return { acquired: true, lock: { holderUserId: USER.id, holderName: 'Alice' } } as Awaited<ReturnType<IVersionControlService['acquireLock']>>;
    });
    await save('Data/page.md', PAGE);
    expectOneUnmarked();
  });

  it('an editor that took the lock after another holder\'s save is compared with that save', async () => {
    heldBy = USER.id;
    vi.mocked(versionControlService.getLock).mockImplementationOnce(async () => {
      // The previous holder saved and released, and the editor took the lock.
      await anotherHoldersSave();
      return { holderUserId: USER.id } as Awaited<ReturnType<IVersionControlService['getLock']>>;
    });
    await save('Data/page.md', PAGE);
    expect(emitted.map((e) => [e.kind, e.listingUnchanged])).toEqual([
      ['file-changed', undefined],
      ['fs-tree-changed', undefined],
    ]);
  });

  it('an editor that holds the lock saves to disk: both events carry the same answer', async () => {
    heldBy = USER.id;
    await save('Data/page.md', `${PAGE}\nMore.\n`);
    expect(emitted.map((e) => [e.kind, e.listingUnchanged])).toEqual([
      ['file-changed', true],
      ['fs-tree-changed', true],
    ]);
    emitted.length = 0;
    await save('Data/brand-new.md', '# Name\nNew\n');
    expect(emitted.map((e) => [e.kind, e.listingUnchanged])).toEqual([
      ['file-changed', undefined],
      ['fs-tree-changed', undefined],
    ]);
  });
});
