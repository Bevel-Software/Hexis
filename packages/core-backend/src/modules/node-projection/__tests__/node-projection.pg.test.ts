import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { nodes as nodesTable, repositories as repositoriesTable, spaces as spacesTable, type Database } from '../../database/index.js';
import { DbNodeStore } from '../../nodes/index.js';
import { DbRepositoryStore } from '../../repositories/index.js';
import { DbSpaceStore } from '../../spaces/index.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { IdRepair, NodeProjection, projectedSpaces } from '../index.js';

/**
 * The nodes of a space against a real git repository and the real stores:
 * after a projection the nodes are the files of the default branch's head,
 * whatever happened between two projections. Runs where `TEST_DATABASE_URL`
 * names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('NodeProjection', () => {
  let db: Database;
  let close: () => Promise<void>;
  let root: string;
  let repo: string;
  const git = new NodeGitRunner();

  const run = (...args: string[]) => git.run(repo, args);
  const write = async (file: string, content: string | Buffer) => {
    await fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await fs.writeFile(path.join(repo, file), content);
  };
  const commit = async (message: string) => {
    await run('add', '-A');
    await run('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '--allow-empty', '-m', message);
    return (await run('rev-parse', 'HEAD')).stdout.trim();
  };

  const build = (opts: { maxTextBytes?: number } = {}) => {
    const nodes = new DbNodeStore(db);
    const spaces = new DbSpaceStore(db, nodes);
    const repositories = new DbRepositoryStore(db);
    const projection = new NodeProjection({
      git,
      repositoryDir: () => repo,
      spaces: () => projectedSpaces(spaces, repositories),
      setNodesCommit: (id, at, tx) => spaces.setNodesCommit(id, at, tx),
      nodes,
      transact: (fn) => db.transaction((tx) => fn(tx)),
      maxTextBytes: opts.maxTextBytes,
    });
    return { nodes, spaces, repositories, projection };
  };

  /** A space on `folder` of the one repository of these tests. */
  async function spaceOn(folder: string, name = folder || 'Whole') {
    const { spaces, repositories } = build();
    const repository = (await repositories.byKey('docs')) ?? (await repositories.create({ key: 'docs', source: 'managed', defaultBranch: 'main' }));
    return spaces.create({ app: 'knowledge', name, repositoryId: repository.id, folder });
  }

  /** The live nodes of a space as `path kind`, sorted. */
  async function shape(spaceId: string): Promise<string[]> {
    const page = await build().nodes.listUnder(spaceId, '', { recursive: true });
    return page.nodes.map((node) => `${node.path} ${node.kind}`).sort();
  }

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('node_projection'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  beforeEach(async () => {
    // The files of the spaces, then the spaces, then the spaces' own nodes: each row points at the next.
    await db.delete(nodesTable).where(isNotNull(nodesTable.spaceId));
    await db.delete(spacesTable);
    await db.delete(nodesTable);
    await db.delete(repositoriesTable);
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'node-projection-'));
    repo = path.join(root, 'docs.git');
    await fs.mkdir(repo, { recursive: true });
    await run('init', '-q', '--initial-branch=main');
    return async () => {
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    };
  });

  it('reads the whole folder the first time: files, their kinds, text and folders', async () => {
    await write('Guides/intro.md', '---\nid: intro\ntitle: Intro\ndate: 2026-01-02\n---\n# Intro\n');
    await write('Guides/Deep/notes.md', '# Notes\n');
    await write('Guides/pdf/SKILL.md', '---\nname: pdf\n---\nRead PDFs.\n');
    await write('Guides/crm.tool', 'name: crm\n');
    await write('Guides/access.md', 'read:\n  - everyone\n');
    await write('Guides/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    await write('Elsewhere/other.md', 'not in the space\n');
    const head = await commit('first');
    const space = await spaceOn('Guides');
    const { projection, nodes, spaces } = build();

    const [outcome] = await projection.projectAll();
    expect(outcome).toMatchObject({ spaceId: space.id, commit: head, read: 'whole', written: 6, removed: 0 });
    expect(await shape(space.id)).toEqual([
      'Deep folder',
      'Deep/notes.md page',
      'access.md access-rules',
      'crm.tool tool',
      'intro.md page',
      'logo.png file',
      'pdf folder',
      'pdf/SKILL.md skill',
    ]);
    const intro = await nodes.byPath(space.id, 'intro.md');
    expect(intro).toMatchObject({
      name: 'intro.md',
      publicId: 'intro',
      content: '---\nid: intro\ntitle: Intro\ndate: 2026-01-02\n---\n# Intro\n',
      mode: '100644',
      sizeBytes: 56,
    });
    // What the page says is in its text alone: `meta` is not encrypted.
    expect(intro!.meta).toEqual({});
    expect(intro!.blobId).toMatch(/^[0-9a-f]{40}$/);
    // A binary file is a node with its blob and size, and no text.
    expect(await nodes.byPath(space.id, 'logo.png')).toMatchObject({ content: null, sizeBytes: 6 });
    expect((await spaces.byId(space.id))!.nodesCommit).toBe(head);
  });

  it('does nothing when the nodes already reflect the head, and nothing before the branch exists', async () => {
    const space = await spaceOn('');
    const { projection } = build();
    expect(await projection.projectAll()).toEqual([{ spaceId: space.id, commit: null, read: 'none', written: 0, removed: 0 }]);
    await write('a.md', 'a\n');
    const head = await commit('first');
    expect((await projection.projectAll())[0]).toMatchObject({ read: 'whole', commit: head });
    const before = await build().nodes.byPath(space.id, 'a.md');
    expect((await projection.projectAll())[0]).toMatchObject({ read: 'none', commit: head, written: 0 });
    expect((await build().nodes.byPath(space.id, 'a.md'))!.version).toBe(before!.version);
  });

  it('applies only what changed between two commits: a change, a new file, a removal', async () => {
    await write('keep.md', 'keep\n');
    await write('change.md', 'one\n');
    await write('Old/gone.md', 'gone\n');
    await commit('first');
    const space = await spaceOn('');
    const { projection, nodes } = build();
    await projection.projectAll();
    const kept = await nodes.byPath(space.id, 'keep.md');
    const changed = await nodes.byPath(space.id, 'change.md');

    await write('change.md', 'two\n');
    await write('New/Sub/added.md', 'added\n');
    await fs.rm(path.join(repo, 'Old'), { recursive: true });
    const head = await commit('second');

    expect((await projection.projectAll())[0]).toMatchObject({ read: 'changes', commit: head, written: 2, removed: 1 });
    expect(await shape(space.id)).toEqual(['New folder', 'New/Sub folder', 'New/Sub/added.md page', 'change.md page', 'keep.md page']);
    // The changed file is the same node, one version on; the untouched one was not written at all.
    const after = await nodes.byPath(space.id, 'change.md');
    expect(after).toMatchObject({ id: changed!.id, content: 'two\n', version: changed!.version + 1 });
    expect((await nodes.byPath(space.id, 'keep.md'))!.version).toBe(kept!.version);
  });

  it('leaves out a file whose name no node can have, and reads every other file of the space', async () => {
    // Made as git objects: not every file system can hold these names.
    const commitOf = async (files: Record<string, string>, parent?: string) => {
      const entries: string[] = [];
      for (const [name, content] of Object.entries(files)) {
        const blob = (await git.run(repo, ['hash-object', '-w', '--stdin'], { input: content })).stdout.trim();
        entries.push(`100644 blob ${blob}\t${name}\0`);
      }
      const tree = (await git.run(repo, ['mktree', '-z'], { input: entries.sort().join('') })).stdout.trim();
      const made = (await run('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'x')).stdout.trim();
      await run('update-ref', 'refs/heads/main', made);
      return made;
    };
    const first = await commitOf({ 'plain.md': 'plain\n', 'a\\b.md': 'odd\n', 'moves.md': 'moves away\n' });
    const space = await spaceOn('');
    const { projection } = build();
    expect((await projection.projectAll())[0]).toMatchObject({ read: 'whole', commit: first });
    expect(await shape(space.id)).toEqual(['moves.md page', 'plain.md page']);

    // One appears, one is renamed to a name that can be a node, and one away from such a name.
    const second = await commitOf({ 'plain.md': 'changed\n', 'ab.md': 'odd\n', 'line\nbreak.md': 'moves away\n', 'c\\d.md': 'new\n' }, first);
    expect((await projection.projectAll())[0]).toMatchObject({ read: 'changes', commit: second });
    expect(await shape(space.id)).toEqual(['ab.md page', 'plain.md page']);
  });

  it('keeps a file its node when it moves: by its content, and a Markdown file that also changed by its id', async () => {
    await write('Plans/q3.md', '---\nid: q3-plan\n---\nDraft\n');
    await write('Plans/chart.bin', Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));
    await commit('first');
    const space = await spaceOn('');
    const { projection, nodes } = build();
    await projection.projectAll();
    const plan = await nodes.byPath(space.id, 'Plans/q3.md');
    const chart = await nodes.byPath(space.id, 'Plans/chart.bin');

    await fs.mkdir(path.join(repo, 'Assets'));
    await fs.rename(path.join(repo, 'Plans/chart.bin'), path.join(repo, 'Assets/chart.bin'));
    await fs.rm(path.join(repo, 'Plans/q3.md'));
    await write('Archive/2026/q3-final.md', '---\nid: q3-plan\n---\nFinal, and much longer than the draft was.\n');
    await commit('reorganise');
    await projection.projectAll();

    expect(await shape(space.id)).toEqual([
      'Archive folder',
      'Archive/2026 folder',
      'Archive/2026/q3-final.md page',
      'Assets folder',
      'Assets/chart.bin file',
    ]);
    expect((await nodes.byPath(space.id, 'Assets/chart.bin'))!.id).toBe(chart!.id);
    expect(await nodes.byPath(space.id, 'Archive/2026/q3-final.md')).toMatchObject({
      id: plan!.id,
      publicId: 'q3-plan',
      name: 'q3-final.md',
      content: '---\nid: q3-plan\n---\nFinal, and much longer than the draft was.\n',
    });
  });

  it('keeps a file whose id another node has, without the id, and says which id it was', async () => {
    await write('a.md', '---\nid: same\n---\nA\n');
    await write('b.md', '---\nid: same\n---\nB\n');
    await commit('first');
    const space = await spaceOn('');
    const { projection, nodes } = build();
    await projection.projectAll();
    expect(await nodes.byPath(space.id, 'a.md')).toMatchObject({ publicId: 'same' });
    expect(await nodes.byPath(space.id, 'b.md')).toMatchObject({ publicId: null, content: '---\nid: same\n---\nB\n', meta: { idTakenByAnotherNode: 'same' } });
  });

  it('hands on one id two files in two spaces declare; once repaired, the next projection reads the first keeping it and the second with a number', async () => {
    await write('Ops/fix.md', '---\nid: fix-login\n---\nOps\n');
    await write('Eng/fix.md', '---\nid: fix-login\n---\nEng\n');
    await commit('first');
    const ops = await spaceOn('Ops');
    const eng = await spaceOn('Eng');
    const folderOf = new Map([
      [ops.id, 'Ops'],
      [eng.id, 'Eng'],
    ]);
    const { projection, nodes } = build();
    const outcomes = await projection.projectAll();
    const taken = outcomes.flatMap((outcome) => outcome.idsTaken ?? []);
    expect(taken).toHaveLength(1);
    const later = taken[0]!;
    expect(later).toMatchObject({ path: 'fix.md', id: 'fix-login' });
    const first = later.spaceId === ops.id ? eng : ops;
    expect(await nodes.byPath(first.id, 'fix.md')).toMatchObject({ publicId: 'fix-login' });
    expect(await nodes.byPath(later.spaceId, 'fix.md')).toMatchObject({ publicId: null });

    // The repair, as the composition root wires it: ids asked of the nodes, the file written and committed in the repository.
    await new IdRepair({
      // As the composition root asks: another node's id, not the file's own node's (b9c99e07e).
      taken: async (id, file) => {
        const holder = await nodes.byPublicId(id);
        return holder !== null && !(holder.spaceId === file.spaceId && holder.path === file.path);
      },
      read: async (spaceId, file) => fs.readFile(path.join(repo, folderOf.get(spaceId)!, file), 'utf-8').catch(() => null),
      write: async (spaceId, file, text) => {
        await write(`${folderOf.get(spaceId)}/${file}`, text);
      },
      together: async (_spaceId, paths, make) => {
        await make();
        await commit(`Give ${paths.join(', ')} an id of its own`);
      },
    }).repair(taken);

    const again = await projection.projectAll();
    expect(again.flatMap((outcome) => outcome.idsTaken ?? [])).toEqual([]);
    expect(await nodes.byPath(first.id, 'fix.md')).toMatchObject({ publicId: 'fix-login' });
    expect(await nodes.byPath(later.spaceId, 'fix.md')).toMatchObject({ publicId: 'fix-login2' });
    expect((await nodes.byPath(later.spaceId, 'fix.md'))!.content).toContain('id: fix-login2');
  });

  it('notes every Markdown file with no id, and the repair writes one: the name, a number on a clash, a skill its known id', async () => {
    await write('Ops/Meeting Notes.md', '# Notes\n');
    await write('Ops/sub/meeting-notes.md', '# Other notes\n');
    await write('Ops/pdf-reader/SKILL.md', '---\nname: pdf\n---\nRead PDFs.\n');
    await write('Ops/access.md', 'read:\n  - everyone\n');
    await write('Ops/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await write('Ops/has-id.md', '---\nid: kept\n---\nKept\n');
    await write('Eng/Release Plan.md', '# Plan\n');
    await commit('first');
    const ops = await spaceOn('Ops');
    const eng = await spaceOn('Eng');
    const folderOf = new Map([
      [ops.id, 'Ops'],
      [eng.id, 'Eng'],
    ]);
    const { projection, nodes } = build();

    const outcomes = await projection.projectAll();
    const noted = outcomes.flatMap((outcome) => outcome.idsTaken ?? []);
    expect(noted.map((t) => `${folderOf.get(t.spaceId)}/${t.path} ${t.id} ${String(t.missing)}`).sort()).toEqual([
      'Eng/Release Plan.md release-plan true',
      'Ops/Meeting Notes.md meeting-notes true',
      'Ops/pdf-reader/SKILL.md pdf true',
      'Ops/sub/meeting-notes.md meeting-notes true',
    ]);
    // Kept without an id until the repair writes one.
    expect(await nodes.byPath(ops.id, 'Meeting Notes.md')).toMatchObject({ publicId: null });

    // An id a node had before is no free id either (D85): a node of a space on a folder git does not have.
    const elsewhere = await spaceOn('Archive', 'Elsewhere');
    const page = (publicId: string) => ({ spaceId: elsewhere.id, path: 'old.md', kind: 'page', name: 'old.md', content: 'x', blobId: null, mode: '100644', publicId });
    await nodes.upsertFile(page('release-plan'));
    await nodes.upsertFile(page('renamed'));

    const written: string[] = [];
    await new IdRepair({
      // As the composition root asks: another node's id, not the file's own node's (b9c99e07e).
      taken: async (id, file) => {
        const holder = await nodes.byPublicId(id);
        return holder !== null && !(holder.spaceId === file.spaceId && holder.path === file.path);
      },
      read: async (spaceId, file) => fs.readFile(path.join(repo, folderOf.get(spaceId)!, file), 'utf-8').catch(() => null),
      write: async (spaceId, file, text) => {
        await write(`${folderOf.get(spaceId)}/${file}`, text);
        written.push(`${folderOf.get(spaceId)}/${file}`);
      },
      together: async (_spaceId, paths, make) => {
        await make();
        await commit(`Give ${paths.join(', ')} an id`);
      },
    }).repair(noted);
    // Each written once.
    expect(written.sort()).toEqual(noted.map((t) => `${folderOf.get(t.spaceId)}/${t.path}`).sort());

    await projection.projectAll();
    const idOf = async (spaceId: string, file: string) => (await nodes.byPath(spaceId, file))?.publicId;
    // Two files of one name in one pass: kept apart.
    expect([await idOf(ops.id, 'Meeting Notes.md'), await idOf(ops.id, 'sub/meeting-notes.md')].sort()).toEqual(['meeting-notes', 'meeting-notes2']);
    // A skill keeps the id it is known by: its name.
    expect(await idOf(ops.id, 'pdf-reader/SKILL.md')).toBe('pdf');
    expect((await nodes.byPath(ops.id, 'pdf-reader/SKILL.md'))!.content).toContain('id: pdf');
    // A former id of another node is numbered past.
    expect(await idOf(eng.id, 'Release Plan.md')).toBe('release-plan2');
    // The generated access file and a binary file get none; a file with one keeps it.
    expect(await idOf(ops.id, 'access.md')).toBeNull();
    expect(await idOf(ops.id, 'logo.png')).toBeNull();
    expect(await idOf(ops.id, 'has-id.md')).toBe('kept');
    // Nothing is left to repair.
    const again = await projection.projectAll();
    expect(again.flatMap((outcome) => outcome.idsTaken ?? [])).toEqual([]);
  });

  it('reads the whole folder again when the commit it remembers is gone, and removes what is no longer there', async () => {
    await write('a.md', 'a\n');
    await write('Sub/b.md', 'b\n');
    await commit('first');
    const space = await spaceOn('');
    const { projection, spaces } = build();
    await projection.projectAll();

    await fs.rm(path.join(repo, 'Sub'), { recursive: true });
    await write('c.md', 'c\n');
    const head = await commit('second');
    // As after a restored backup or a rewritten history: the remembered commit is not in the repository.
    await spaces.setNodesCommit(space.id, 'f'.repeat(40));

    expect((await projection.projectAll())[0]).toMatchObject({ read: 'whole', commit: head, removed: 2 });
    expect(await shape(space.id)).toEqual(['a.md page', 'c.md page']);
  });

  it('gives two spaces on one repository each its own folder, and tells a repository apart by its key', async () => {
    await write('Skills/pdf/SKILL.md', 'pdf\n');
    await write('Plugins/gtm/plugin.json', '{}\n');
    await commit('first');
    const skills = await spaceOn('Skills');
    const plugins = await spaceOn('Plugins');
    const { projection } = build();

    expect(await projection.projectRepository('another')).toEqual([]);
    expect(await projection.projectRepository('docs')).toHaveLength(2);
    expect(await shape(skills.id)).toEqual(['pdf folder', 'pdf/SKILL.md skill']);
    expect(await shape(plugins.id)).toEqual(['gtm folder', 'gtm/plugin.json file']);

    // A change in one folder leaves the other space as it was.
    await write('Skills/pdf/SKILL.md', 'pdf, better\n');
    await commit('second');
    const outcomes = await projection.projectRepository('docs');
    expect(outcomes.map((o) => [o.spaceId, o.written])).toEqual(
      expect.arrayContaining([
        [skills.id, 1],
        [plugins.id, 0],
      ]),
    );
  });

  it('keeps no text of a file larger than the limit', async () => {
    await write('small.md', 'small\n');
    await write('large.md', 'x'.repeat(2000));
    await commit('first');
    const space = await spaceOn('');
    const { projection, nodes } = build({ maxTextBytes: 1000 });
    await projection.projectAll();
    expect(await nodes.byPath(space.id, 'small.md')).toMatchObject({ content: 'small\n' });
    expect(await nodes.byPath(space.id, 'large.md')).toMatchObject({ content: null, sizeBytes: 2000 });
  });

  describe('a folder named by its access.md', () => {
    const accessFile = (folderId: string) => `---\nfolder: ${folderId}\n# Written by Hexis from the access settings. Changes made here are not read.\n---\nread:\n  - role/Sales\n`;

    /** A space with `Team/plan.md`, `Team/Deep/notes.md` and `Team/access.md` naming the folder `Team`. Answers the folder's node id. */
    async function teamFolder() {
      await write('Team/plan.md', '# Plan\n');
      await write('Team/Deep/notes.md', '# Notes\n');
      await commit('first');
      const space = await spaceOn('');
      const { projection, nodes } = build();
      await projection.projectAll();
      const team = (await nodes.byPath(space.id, 'Team'))!;
      await write('Team/access.md', accessFile(team.id));
      await commit('the access file');
      await projection.projectAll();
      return { space, team, projection, nodes };
    }

    it('keeps the node of a folder moved on the git host, and what was in it', async () => {
      const { space, team, projection, nodes } = await teamFolder();
      await run('mv', 'Team', 'Crew');
      await commit('renamed on the host');

      expect((await projection.projectAll())[0]).toMatchObject({ read: 'changes' });
      expect((await nodes.byPath(space.id, 'Crew'))).toMatchObject({ id: team.id, name: 'Crew' });
      expect(await nodes.byPath(space.id, 'Team')).toBeNull();
      expect(await shape(space.id)).toEqual(['Crew folder', 'Crew/Deep folder', 'Crew/Deep/notes.md page', 'Crew/access.md access-rules', 'Crew/plan.md page']);
    });

    it('keeps it when the whole folder is read again, as after a merge the remembered commit cannot follow', async () => {
      const { space, team, projection, nodes } = await teamFolder();
      await run('mv', 'Team', 'Crew');
      await write('Crew/plan.md', '# Plan, changed in the same commit\n');
      await commit('moved and changed');
      await build().spaces.setNodesCommit(space.id, 'f'.repeat(40));

      expect((await projection.projectAll())[0]).toMatchObject({ read: 'whole' });
      expect((await nodes.byPath(space.id, 'Crew'))!.id).toBe(team.id);
      expect(await shape(space.id)).toEqual(['Crew folder', 'Crew/Deep folder', 'Crew/Deep/notes.md page', 'Crew/access.md access-rules', 'Crew/plan.md page']);
    });

    it('leaves the folder where it is when a copy of its access.md is somewhere else', async () => {
      const { space, team, projection, nodes } = await teamFolder();
      await write('Copy/access.md', accessFile(team.id));
      await write('Copy/other.md', '# Other\n');
      await commit('a copy');

      await projection.projectAll();
      expect((await nodes.byPath(space.id, 'Team'))!.id).toBe(team.id);
      expect((await nodes.byPath(space.id, 'Copy'))!.id).not.toBe(team.id);
    });
  });
});
