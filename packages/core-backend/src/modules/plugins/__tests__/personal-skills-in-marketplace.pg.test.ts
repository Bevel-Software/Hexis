import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH } from '@bevel-software/platform-shared';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { ownersRead } from '../../../__tests__/owners-read.js';
import { realDisk, realPluginSource } from '../../../__tests__/real-disk.js';
import { realSkillService } from '../../../__tests__/real-skills.js';
import { firstRepositorySpaces, releasedPlacesOf, withSpaces, withWorkingCopyReads } from '../../../__tests__/released-places.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { users, type Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { SpaceFiles } from '../../space-files/index.js';
import { DbSpaceStore, type SpaceView } from '../../spaces/index.js';
import { fileNodeInput } from '../../node-projection/index.js';
import { PersonalSkills } from '../../skills/personal-skills.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import { MarketplaceRepoService } from '../../marketplace/marketplace-repo.service.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { PluginLinkIndex } from '../plugin-links.js';
import { MarketplaceCompilerService, type PersonalSkillsReader } from '../compile/marketplace-compiler.service.js';

/**
 * A person's own skills (their personal Skills & Tools space, kept in the
 * database) in the marketplace tree their installs read: the real
 * `PersonalSkills` over Postgres, the real compiler over a repository on
 * disk, and the real repo service over a bare git repository.
 */

const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
const KB = 'knowledge-base';
const FIRST = workspaceIdForBranch(DEFAULT_BRANCH);
const HEAD = 'a'.repeat(40);
const LEFTOVERS = 'plugins/skills-and-knowledge/skills';

describe.skipIf(!PG_ADMIN_URL)('personal skills in the marketplace tree', () => {
  let db: Database;
  let close: () => Promise<void>;
  let files: SpaceFiles;
  let spaceStore: DbSpaceStore;
  let nodeStore: DbNodeStore;
  const views: SpaceView[] = [];
  const ids = new Map<string, string>();
  let reader: PersonalSkills;
  let root: string;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('personal_mp'));
    const nodes = new DbNodeStore(db);
    nodeStore = nodes;
    files = new SpaceFiles({ nodes, versions: new DbNodeVersionStore(db), transact: (fn) => db.transaction((tx) => fn(tx)) });
    spaceStore = new DbSpaceStore(db, nodes);
    reader = new PersonalSkills({ spaces: () => views, files, userIdOf: async (email) => ids.get(email) ?? null, access: ownersRead(views, ids) });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-personal-mp-'));
    await put('Skills/Sales/pitch/SKILL.md', '---\ndescription: Pitch.\n---\nShared pitch.\n');
    await put('Skills/Sales/pitch/script.md', 'Say hello.\n');
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  const put = async (rel: string, text: string) => {
    const abs = path.join(root, FIRST, KB, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  };

  const account = async (label: string): Promise<string> => {
    const email = `${label}-${randomBytes(3).toString('hex')}@example.com`;
    const [row] = await db.insert(users).values({ email, emailBidx: email, name: label }).returning();
    ids.set(email, row!.id);
    return email;
  };
  const personalSpace = async (email: string, content: Record<string, string>) => {
    const name = `${email.split('@')[0]} Skills and Tools`;
    const record = await spaceStore.create({ app: 'skills', name, kind: 'personal', ownerUserId: ids.get(email)! });
    views.push({ id: record.id, app: 'skills', name, kind: 'personal', ownerUserId: ids.get(email)!, repositoryKey: null, folder: '', formerNames: [] });
    for (const [p, text] of Object.entries(content)) await files.write(record.id, p, text, null);
    return { id: record.id, name };
  };

  function workspace(): WorkspaceService {
    return withWorkingCopyReads(
      {
        getOrCreateForBranch: async (branch: string) => ({ id: workspaceIdForBranch(branch) }),
        getWorkspacePath: async (id: string) => path.join(root, id),
        readFile: async (id: string, rel: string) => fs.readFile(path.join(root, id, rel), 'utf-8'),
      },
      KB,
    ) as unknown as WorkspaceService;
  }
  const allowAll = {
    canRead: async () => true,
    eligibleReaders: async () => ({ restricted: false }),
    canReadBatch: async (_ws: string, _e: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  } as unknown as IAccessControl;

  /** The compiler as the server wires it, with `personal` attached (or not). */
  function compiler(personal: PersonalSkillsReader | null = reader) {
    const kb = testKbContext({ kbDirName: KB });
    const spaces = firstRepositorySpaces();
    const ws = workspace();
    const source = realPluginSource(realDisk(), kb);
    const skills = realSkillService(ws, allowAll, kb, realDisk(), spaces);
    const links = withSpaces(new PluginLinkIndex(ws, skills, allowAll, kb, source), kb, spaces);
    const c = new MarketplaceCompilerService(ws, allowAll, skills, links, kb, { name: 'acme', owner: 'Acme' }, source, realDisk(), async () => HEAD);
    c.setSpaces(releasedPlacesOf(kb, spaces));
    if (personal) c.setPersonal(personal);
    return c;
  }
  const text = (tree: { files: Map<string, Buffer> }, p: string) => tree.files.get(p)?.toString('utf-8');
  const skillMd = (fm: string, body: string) => `---\n${fm}\n---\n\n${body}`;

  it('ships a person their own skill, SKILL.md and a bundled file byte for byte; nobody else, and not everyone', async () => {
    const ada = await account('ada');
    const bob = await account('bob');
    const raw = skillMd('description: Ship it.\nversion: 2.0.0', '# Deploy\n\nRun `scripts/run.sh` — café ✓\n');
    const script = '#!/bin/sh\necho "run" — ünïcode\n';
    await personalSpace(ada, { 'deploy/SKILL.md': raw, 'deploy/scripts/run.sh': script });

    const c = compiler();
    const mine = await c.compileFor({ userEmail: ada });
    // Byte for byte what the space keeps (a Markdown file is given its `id` on write).
    const kept = (await reader.of(ada)).find((k) => k.summary.name === 'deploy')!;
    expect(kept.raw).toContain(raw.slice(4));
    expect(mine.files.get(`${LEFTOVERS}/deploy/SKILL.md`)?.equals(Buffer.from(kept.raw, 'utf-8'))).toBe(true);
    expect(mine.files.get(`${LEFTOVERS}/deploy/scripts/run.sh`)?.equals(Buffer.from(script, 'utf-8'))).toBe(true);
    // The shared tree is still all there.
    expect(text(mine, `${LEFTOVERS}/pitch/SKILL.md`)).toContain('Shared pitch.');
    expect(text(mine, `${LEFTOVERS}/pitch/script.md`)).toBe('Say hello.\n');

    const bobs = await c.compileFor({ userEmail: bob });
    const everyone = await c.compileFor({ everyone: true });
    for (const tree of [bobs, everyone]) {
      expect([...tree.files.keys()].some((p) => p.includes('deploy'))).toBe(false);
      expect(text(tree, `${LEFTOVERS}/pitch/SKILL.md`)).toContain('Shared pitch.');
    }
  });

  it('leaves out a personal skill named like a released one: the released one ships', async () => {
    const ada = await account('ada');
    await personalSpace(ada, { 'pitch/SKILL.md': skillMd('description: Mine.', 'My pitch.\n'), 'pitch/mine.md': 'mine\n' });
    const tree = await compiler().compileFor({ userEmail: ada });
    expect(text(tree, `${LEFTOVERS}/pitch/SKILL.md`)).toContain('Shared pitch.');
    expect(tree.files.has(`${LEFTOVERS}/pitch/mine.md`)).toBe(false);
    expect([...tree.files.values()].some((b) => b.toString('utf-8').includes('My pitch.'))).toBe(false);
  });

  it('ships a skill at the root of the space (the space is one skill) and one in a nested folder', async () => {
    const ada = await account('ada');
    const rooted = await personalSpace(ada, { 'SKILL.md': skillMd('name: whole\ndescription: The space.', 'Whole.\n'), 'docs/a.md': 'A\n' });
    const bob = await account('bob');
    await personalSpace(bob, { 'team/eng/review/SKILL.md': skillMd('description: Review.', 'Review.\n'), 'team/eng/review/ref/b.md': 'B\n' });

    const c = compiler();
    const adas = await c.compileFor({ userEmail: ada });
    expect(text(adas, `${LEFTOVERS}/whole/SKILL.md`)).toContain('Whole.');
    const whole = (await reader.of(ada))[0]!;
    expect(whole.summary.path).toBe(rooted.name);
    expect(text(adas, `${LEFTOVERS}/whole/docs/a.md`)).toBe(whole.read('docs/a.md'));
    expect(text(adas, `${LEFTOVERS}/whole/docs/a.md`)).toMatch(/\nA\n$/);
    const bobs = await c.compileFor({ userEmail: bob });
    expect(text(bobs, `${LEFTOVERS}/review/SKILL.md`)).toContain('Review.');
    expect(text(bobs, `${LEFTOVERS}/review/ref/b.md`)).toMatch(/\nB\n$/);
  });

  it('with no personal space, or an empty one, the tree and the freshness value are as without the reader', async () => {
    const none = await account('none');
    const empty = await account('empty');
    await personalSpace(empty, {});
    const loose = await account('loose');
    await personalSpace(loose, { 'notes.md': 'not a skill\n' });

    const before = compiler(null);
    const after = compiler();
    for (const who of [none, empty, loose]) {
      expect(await after.sourceCommit({ userEmail: who })).toBe(HEAD);
      expect(await after.sourceCommit({ userEmail: who })).toBe(await before.sourceCommit({ userEmail: who }));
      const a = await after.compileFor({ userEmail: who });
      const b = await before.compileFor({ userEmail: who });
      expect([...a.files.keys()].sort()).toEqual([...b.files.keys()].sort());
      for (const [p, buf] of b.files) expect(a.files.get(p)?.equals(buf)).toBe(true);
    }
  });

  it('compiles nothing for a person whose own skills cannot be read: a tree without them would take them away', async () => {
    const ada = await account('ada');
    const broken: PersonalSkillsReader = { of: async () => { throw new Error('database down'); } };
    const c = compiler(broken);
    await expect(c.sourceCommit({ userEmail: ada })).rejects.toThrow('database down');
    await expect(c.compileFor({ userEmail: ada })).rejects.toThrow('database down');
  });

  it('a binary file bundled with a personal skill does not break the person\'s whole tree', async () => {
    // What SpaceFiles.writeBytes keeps for a file that is not text, in a space with file storage: no content, a blob id.
    const ada = await account('ada');
    const space = await personalSpace(ada, { 'deploy/SKILL.md': skillMd('description: Ship it.', 'Ship.\n') });
    await nodeStore.upsertFile({ ...fileNodeInput(space.id, 'deploy/diagram.png', null), blobId: 'b'.repeat(40), sizeBytes: 10, updatedBy: null });
    const [own] = await reader.of(ada);
    expect(own!.files).toContain(`${space.name}/deploy/diagram.png`);
    const dir = `${LEFTOVERS}/${own!.summary.name}`;

    const tree = await compiler().compileFor({ userEmail: ada });
    expect(text(tree, `${LEFTOVERS}/pitch/SKILL.md`)).toContain('Shared pitch.');
    expect(text(tree, `${dir}/SKILL.md`)).toContain('Ship.');
    expect(tree.files.has(`${dir}/diagram.png`)).toBe(false);
  });

  describe('ensureCompiled', () => {
    const repoOver = (c: MarketplaceCompilerService) =>
      new MarketplaceRepoService(path.join(root, 'data', 'marketplace.git'), c, new NodeGitRunner());

    it('recompiles a person on an edit, an addition and a removal of their own skill, never otherwise, and never another person', async () => {
      const ada = await account('ada');
      const bob = await account('bob');
      const space = await personalSpace(ada, { 'deploy/SKILL.md': skillMd('description: Ship it.', 'v1\n') });
      const repo = repoOver(compiler());
      const A = { id: ids.get(ada)!, email: ada };
      const B = { id: ids.get(bob)!, email: bob };

      const first = await repo.ensureCompiled(A);
      expect(first.compiled).toBe(true);
      expect(first.sourceCommit).not.toBe(HEAD);
      expect((await repo.ensureCompiled(B)).compiled).toBe(true);
      expect((await repo.ensureCompiled(A)).compiled).toBe(false);
      expect((await repo.ensureCompiled(B)).compiled).toBe(false);

      const steps: Array<() => Promise<unknown>> = [
        () => files.write(space.id, 'deploy/SKILL.md', skillMd('description: Ship it.', 'v2\n'), null),
        () => files.write(space.id, 'deploy/extra.md', 'bundled\n', null),
        () => files.write(space.id, 'audit/SKILL.md', skillMd('description: Audit.', 'Audit.\n'), null),
        () => files.remove(space.id, 'audit/SKILL.md'),
      ];
      let last = first.sourceCommit;
      for (const step of steps) {
        await step();
        const again = await repo.ensureCompiled(A);
        expect(again.compiled).toBe(true);
        expect(again.sourceCommit).not.toBe(last);
        last = again.sourceCommit;
        expect((await repo.ensureCompiled(A)).compiled).toBe(false);
        // Bob's namespace is untouched by Ada's skills.
        const bobs = await repo.ensureCompiled(B);
        expect(bobs).toMatchObject({ compiled: false, sourceCommit: HEAD });
      }
    });
  });
});
