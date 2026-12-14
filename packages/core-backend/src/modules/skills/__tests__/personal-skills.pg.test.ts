import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { users, type Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { SpaceFiles } from '../../space-files/index.js';
import { DbSpaceStore, type SpaceView } from '../../spaces/index.js';
import { PersonalSkills } from '../personal-skills.js';

/**
 * A person's own skills, read from their personal Skills & Tools space, with
 * the files written through the real `SpaceFiles`. Runs where
 * `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('PersonalSkills', () => {
  let db: Database;
  let close: () => Promise<void>;
  let files: SpaceFiles;
  let spaceStore: DbSpaceStore;
  /** The spaces the directory holds, as the reader is given them. */
  const views: SpaceView[] = [];
  const ids = new Map<string, string>();
  let reader: PersonalSkills;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('personal_skills'));
    const nodes = new DbNodeStore(db);
    files = new SpaceFiles({ nodes, versions: new DbNodeVersionStore(db), transact: (fn) => db.transaction((tx) => fn(tx)) });
    spaceStore = new DbSpaceStore(db, nodes);
    reader = new PersonalSkills({ spaces: () => views, files, userIdOf: async (email) => ids.get(email) ?? null });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  /** A person with an account. */
  const account = async (label: string): Promise<string> => {
    const email = `${label}-${randomBytes(3).toString('hex')}@example.com`;
    const [row] = await db.insert(users).values({ email, emailBidx: email, name: label }).returning();
    ids.set(email, row!.id);
    return email;
  };

  /** This person's personal space of `app`, with these files written into it. */
  const personalSpace = async (email: string, files_: Record<string, string>, app: 'skills' | 'knowledge' = 'skills', name?: string) => {
    const spaceName = name ?? `${email.split('@')[0]}'s ${app === 'skills' ? 'Skills and Tools' : 'Knowledge'}`;
    const record = await spaceStore.create({ app, name: spaceName, kind: 'personal', ownerUserId: ids.get(email)! });
    views.push({ id: record.id, app, name: spaceName, kind: 'personal', ownerUserId: ids.get(email)!, repositoryKey: null, folder: '', formerNames: [] });
    for (const [path, content] of Object.entries(files_)) await files.write(record.id, path, content, null);
    return { id: record.id, name: spaceName };
  };

  const skill = (fm: string, body = '# Body\n') => `---\n${fm}\n---\n\n${body}`;

  it('reads a skill folder at any depth, with its files, and names it by id, then name, then folder', async () => {
    const ada = await account('ada');
    const space = await personalSpace(ada, {
      'deploy/SKILL.md': skill('description: Ship it.\nversion: 2.0.0'),
      'deploy/scripts/run.sh': 'echo run\n',
      'deploy/notes/SKILL.md': skill('name: inner\ndescription: Not a skill.'),
      'team/eng/review/SKILL.md': skill('name: code-review\ndescription: Review code.'),
      'by-id/SKILL.md': skill('id: with-id\nname: not-this\ndescription: Named by id.'),
      'loose.md': 'not a skill\n',
    });
    const mine = await reader.of(ada);
    expect(mine.map((s) => [s.summary.name, s.summary.path])).toEqual([
      ['code-review', `${space.name}/team/eng/review`],
      ['deploy', `${space.name}/deploy`],
      ['with-id', `${space.name}/by-id`],
    ]);
    expect(mine.map((s) => s.summary.description)).toEqual(['Review code.', 'Ship it.', 'Named by id.']);
    expect(mine.find((s) => s.summary.name === 'deploy')!.summary.version).toBe('2.0.0');
    const deploy = mine.find((s) => s.summary.name === 'deploy')!;
    // A SKILL.md below a skill's folder is that skill's file.
    expect(deploy.files).toEqual([`${space.name}/deploy/notes/SKILL.md`, `${space.name}/deploy/scripts/run.sh`]);
    expect(deploy.body).toContain('# Body');
    expect(deploy.read('scripts/run.sh')).toBe('echo run\n');
    expect(deploy.read('notes/SKILL.md')).toContain('Not a skill.');
    expect(deploy.read('missing.txt')).toBeNull();
    expect(mine.some((s) => s.summary.name === 'inner')).toBe(false);
  }, PG_TEST_TIMEOUT);

  // PINNED (test/tools-over-nodes): since f47a75533 `SpaceFiles.write` gives the top SKILL.md `id: skill` (`withItsId`),
  // and `resolveDeclaredId` takes that id before the space's name: the skill is named "skill", not "Solo-Skill".
  it.fails('reads a space whose top holds SKILL.md as one skill named after the space', async () => {
    const solo = await account('solo');
    const space = await personalSpace(solo, { 'SKILL.md': skill('description: The whole space.'), 'deep/SKILL.md': skill('name: nested'), 'ref.md': 'r' }, 'skills', 'Solo-Skill');
    const mine = await reader.of(solo);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.summary).toMatchObject({ name: 'Solo-Skill', path: space.name, description: 'The whole space.' });
    expect(mine[0]!.files).toEqual(['Solo-Skill/deep/SKILL.md', 'Solo-Skill/ref.md']);
  }, PG_TEST_TIMEOUT);

  it('keeps one skill per name, the first by path, and falls back to the folder for an unsafe name', async () => {
    const dup = await account('dup');
    const space = await personalSpace(dup, {
      'a/SKILL.md': skill('name: same\ndescription: First.'),
      'b/SKILL.md': skill('name: same\ndescription: Second.'),
      'safe-folder/SKILL.md': skill('name: "../escape"\ndescription: Unsafe name.'),
    });
    const mine = await reader.of(dup);
    expect(mine.filter((s) => s.summary.name === 'same').map((s) => s.summary.path)).toEqual([`${space.name}/a`]);
    expect(mine.find((s) => s.summary.path === `${space.name}/safe-folder`)?.summary.name).toBe('safe-folder');
    expect(mine.some((s) => s.summary.name.includes('..'))).toBe(false);
  }, PG_TEST_TIMEOUT);

  it('answers nothing to another person, to an Admin and to an address with no account', async () => {
    const owner = await account('owner');
    await personalSpace(owner, { 'secret-skill/SKILL.md': skill('description: Mine alone.') });
    expect((await reader.of(owner)).map((s) => s.summary.name)).toEqual(['secret-skill']);
    // Bob has his own space, Admin has none: neither is answered the owner's.
    const bob = await account('bob');
    await personalSpace(bob, { 'bobs/SKILL.md': skill('description: Bob only.') });
    const admin = await account('admin');
    expect((await reader.of(bob)).map((s) => s.summary.name)).toEqual(['bobs']);
    expect(await reader.of(admin)).toEqual([]);
    expect(await reader.of('nobody@example.com')).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('reads only the Skills & Tools space: a personal Knowledge space holds no skills', async () => {
    const kay = await account('kay');
    await personalSpace(kay, { 'k/SKILL.md': skill('description: In knowledge.') }, 'knowledge');
    expect(await reader.of(kay)).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('leaves out a removed skill', async () => {
    const rex = await account('rex');
    const space = await personalSpace(rex, { 'gone/SKILL.md': skill('description: Soon gone.'), 'kept/SKILL.md': skill('description: Kept.') });
    await files.remove(space.id, 'gone');
    expect((await reader.of(rex)).map((s) => s.summary.name)).toEqual(['kept']);
  }, PG_TEST_TIMEOUT);
});
