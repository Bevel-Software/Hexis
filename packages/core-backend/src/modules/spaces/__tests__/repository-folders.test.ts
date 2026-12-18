import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RepositoryFolders } from '../repository-folders.js';

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

describe('the folders of a repository on disk', () => {
  let root: string;
  let forgotten: string[];
  let folders: RepositoryFolders;
  /** Every folder the test made, by a short name. */
  let made: Record<string, string>;

  const folder = async (...parts: string[]): Promise<string> => {
    const dir = join(root, ...parts);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'file'), 'x');
    return dir;
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'repository-folders-'));
    forgotten = [];
    made = {
      firstStore: await folder('backups', '.kb-repositories', 'primary', 'knowledge-base.git'),
      firstCopy: await folder('workspaces', 'main', 'knowledge-base'),
      firstDraft: await folder('workspaces', 'alice%2Fdocs', 'knowledge-base'),
      store: await folder('backups', '.kb-repositories', 'docs', 'knowledge-base.git'),
      managed: await folder('backups', 'managed-repositories', 'docs', 'knowledge-base.git'),
      copy: await folder('workspaces', '~docs~main', 'knowledge-base'),
      draft: await folder('workspaces', '~docs~alice%2Ffix', 'knowledge-base'),
      ledger: await folder('backups', '~docs~main', 'knowledge-base'),
      otherStore: await folder('backups', '.kb-repositories', 'docs-2', 'knowledge-base.git'),
      otherManaged: await folder('backups', 'managed-repositories', 'docs-2', 'knowledge-base.git'),
      otherCopy: await folder('workspaces', '~docs-2~main', 'knowledge-base'),
    };
    folders = new RepositoryFolders({
      primaryRepositoryDir: made.firstStore!,
      perBranchRoots: [join(root, 'workspaces'), join(root, 'backups')],
      managedRoot: join(root, 'backups', 'managed-repositories'),
      forgotten: (workspaceId) => forgotten.push(workspaceId),
    });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('removes the store, the repository Hexis keeps, the working copies and what is kept beside them, and nothing of another repository', async () => {
    await folders.remove('docs');
    for (const gone of ['store', 'managed', 'copy', 'draft', 'ledger']) expect(await exists(made[gone]!), gone).toBe(false);
    for (const kept of ['firstStore', 'firstCopy', 'firstDraft', 'otherStore', 'otherManaged', 'otherCopy']) {
      expect(await exists(made[kept]!), kept).toBe(true);
    }
    expect(await exists(join(root, 'backups', '.kb-repositories', 'docs')), 'the folder of its key').toBe(false);
    expect(forgotten.sort()).toEqual(['~docs~alice%2Ffix', '~docs~main', '~docs~main']);
    // Again, with nothing left: nothing to do.
    await folders.remove('docs');
  });

  it('refuses the first repository, and anything that is not a repository key', async () => {
    for (const key of ['primary', '', '..', '../docs', 'docs/..', 'Docs', '~docs~main', '.kb-repository', '.kb-repositories']) {
      await expect(folders.remove(key), key).rejects.toThrow(/not the key of a repository/);
    }
    for (const kept of Object.values(made)) expect(await exists(kept)).toBe(true);
    expect(forgotten).toEqual([]);
  });
});
