import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryAccessRules, type RulePrincipal, type RuleTarget } from '../../access-index/index.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { AccessMirror, type MirroredSpace } from '../index.js';

/**
 * The generated `access.md` files, against a real git repository and the
 * rules kept in memory: what the rules say is what the default branch holds,
 * one commit per write, and nothing when nothing changed.
 */
describe('AccessMirror', () => {
  const git = new NodeGitRunner();
  let root: string;
  let repo: string;
  let rules: MemoryAccessRules;
  let space: MirroredSpace;
  let commits: number;

  const run = (...args: string[]) => git.run(repo, args);
  const write = async (file: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await fs.writeFile(path.join(repo, file), content);
  };
  const commit = async (message: string) => {
    await run('add', '-A');
    await run('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', message);
  };
  const read = (file: string) => fs.readFile(path.join(repo, file), 'utf-8').catch(() => null);

  const mirror = () =>
    new AccessMirror({
      rules,
      spaces: async () => [space],
      folderId: async (spaceId, folder) => rules.putNode(spaceId, folder, 'folder'),
      git,
      repositoryDir: () => repo,
      commit: async (_key, files) => {
        for (const [file, text] of files) {
          if (text === null) await fs.rm(path.join(repo, file));
          else await write(file, text);
        }
        await commit('Update access.md from the access settings');
        commits += 1;
      },
    });

  const grant = (target: RuleTarget, principal: RulePrincipal, verb: 'read' | 'write' | 'download' | 'owner', deny = false) =>
    rules.write({ userId: null }, (writer) => writer.edit({ target, principal, action: 'grant', verb, next: (now) => [...now, { verb, deny }] }));

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'access-mirror-'));
    repo = path.join(root, 'docs');
    await fs.mkdir(repo, { recursive: true });
    await run('init', '-q', '--initial-branch=main');
    rules = new MemoryAccessRules({
      current: async () => ({ roles: [{ id: 'r-admin', name: 'Admin' }], groups: [{ id: 'g-sales', name: 'Sales', synced: false }], groupsSource: 'manual' }),
    });
    space = { id: 'space-1', repositoryKey: 'docs', folder: 'Docs', gitBranch: 'main', imported: true };
    rules.addSpace(space.id, 'Docs');
    commits = 0;
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it('writes one file per ruled folder, with the rules of its files, in a stable form', async () => {
    await write('Docs/Team/plan.md', '# Plan\n');
    await write('Docs/Team/budget.xlsx', 'x');
    await write('Docs/Open/note.md', '# Note\n');
    await commit('first');
    const team = rules.putNode(space.id, 'Team', 'folder');
    rules.putNode(space.id, 'Team/budget.xlsx', 'file');
    await grant({ spaceId: space.id, path: '' }, { kind: 'role', name: 'Admin' }, 'owner');
    await grant({ spaceId: space.id, path: '' }, { kind: 'role', name: 'Admin' }, 'download');
    await grant({ spaceId: space.id, path: 'Team' }, { kind: 'person', email: 'ada@example.test', displayName: 'Ada  Lovelace' }, 'write');
    await grant({ spaceId: space.id, path: 'Team' }, { kind: 'group', name: 'Sales' }, 'read');
    await grant({ spaceId: space.id, path: 'Team' }, { kind: 'everyone' }, 'read', true);
    await grant({ spaceId: space.id, path: 'Team/budget.xlsx' }, { kind: 'agents' }, 'read', true);

    expect(await mirror().writeRepository('docs')).toEqual({ written: ['Docs/Team/access.md', 'Docs/access.md'], removed: [] });
    expect(await read('Docs/access.md')).toBe(
      ['---', `folder: ${space.id}`, '# Written by Hexis from the access settings. Changes made here are not read.', '---', 'download:', '  - role/Admin', 'owner:', '  - role/Admin', ''].join('\n'),
    );
    expect(await read('Docs/Team/access.md')).toBe(
      [
        '---',
        `folder: ${team}`,
        '# Written by Hexis from the access settings. Changes made here are not read.',
        '---',
        'read:',
        '  - group/Sales',
        '  - deny everyone',
        'write:',
        '  - Ada Lovelace <ada@example.test>',
        'files:',
        '  budget.xlsx:',
        '    read:',
        '      - deny Agents',
        '',
      ].join('\n'),
    );
    expect(await read('Docs/Open/access.md')).toBeNull();
    expect(commits).toBe(1);

    // Twice: nothing to write.
    expect(await mirror().writeRepository('docs')).toEqual({ written: [], removed: [] });
    expect(commits).toBe(1);
  });

  it('removes the file of a folder with no rules left, and replaces or removes the files people wrote', async () => {
    await write('Docs/access.md', 'read:\n  - everyone\n');
    await write('Docs/Old/access.md', 'read:\n  - group/Sales\n');
    await write('Docs/Old/x.md', '# X\n');
    await write('Docs/Team/x.md', '# X\n');
    await write('Outside/access.md', 'read:\n  - everyone\n');
    await commit('as people wrote them');
    await grant({ spaceId: space.id, path: '' }, { kind: 'everyone' }, 'read');
    rules.putNode(space.id, 'Team', 'folder');
    await grant({ spaceId: space.id, path: 'Team' }, { kind: 'group', name: 'Sales' }, 'read');

    expect(await mirror().writeRepository('docs')).toEqual({ written: ['Docs/Team/access.md', 'Docs/access.md'], removed: ['Docs/Old/access.md'] });
    expect(await read('Docs/access.md')).toContain(`folder: ${space.id}\n`);
    // A file outside every space is no one's to write.
    expect(await read('Outside/access.md')).toBe('read:\n  - everyone\n');

    await rules.write({ userId: null }, (writer) => writer.clear({ spaceId: space.id, path: 'Team' }));
    expect(await mirror().writeRepository('docs')).toEqual({ written: [], removed: ['Docs/Team/access.md'] });
  });

  it('leaves a space alone until its own files were brought in, and a folder not on the branch yet', async () => {
    await write('Docs/access.md', 'read:\n  - everyone\n');
    await commit('first');
    rules.putNode(space.id, 'Reserved', 'folder');
    await grant({ spaceId: space.id, path: 'Reserved' }, { kind: 'group', name: 'Sales' }, 'read');

    space = { ...space, imported: false };
    expect(await mirror().writeRepository('docs')).toEqual({ written: [], removed: [] });
    space = { ...space, imported: true };
    expect(await mirror().writeRepository('docs')).toEqual({ written: [], removed: ['Docs/access.md'] });
    expect(commits).toBe(1);
  });

  it('writes what was asked for in a burst as one commit, by the worker that runs the job', async () => {
    await write('Docs/a.md', '# A\n');
    await commit('first');
    const written = mirror();
    await written.writeWanted();
    expect(commits).toBe(0);
    await grant({ spaceId: space.id, path: '' }, { kind: 'group', name: 'Sales' }, 'read');
    written.repositoryRead('docs');
    written.repositoryRead('docs');
    await written.writeWanted();
    expect(commits).toBe(1);
    expect(await read('Docs/access.md')).toContain('  - group/Sales\n');
  });
});
