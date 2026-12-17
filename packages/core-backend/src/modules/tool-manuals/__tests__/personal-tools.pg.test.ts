import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realToolManualService } from '../../../__tests__/tool-manuals.js';
import { firstRepositorySpaces } from '../../../__tests__/released-places.js';
import { databaseSpaceIdOf } from '../../../shared/workspace-id.js';
import { users, type Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { SpaceFiles } from '../../space-files/index.js';
import { DbSpaceStore, type SpaceView } from '../../spaces/index.js';
import type { IAccessControl } from '../../access/index.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { ToolManualService } from '../index.js';
import type { ToolManualHistorySource } from '../tool-manuals.contract.js';
import { PersonalTools } from '../personal-tools.js';

/**
 * The `.tool` files of the personal Skills & Tools spaces: read by
 * `PersonalTools` from the real `SpaceFiles` over Postgres, and joined to the
 * released catalogue by `ToolManualService.setPersonal`.
 *
 * A tool id is the namespace the vault keeps its secrets under. So who holds
 * a name is a question of secrets: a manual served to the wrong person, or a
 * name taken from the person who held it, hands one person's secrets to
 * another. Runs where `TEST_DATABASE_URL` names a server.
 */
const KB_DIR = 'knowledge-base';
const SHARED_PLUGIN = 'Plugins/Shared/software.bevel.hexis/tools';
/** Who may read what in the repository: a personal plugin folder only its owner, anything else everyone. */
const PLUGIN_OWNERS: Record<string, string> = { 'Plugins/personal/ada-u1/': 'ada@x.eu' };

const tool = (id: string, host = id) =>
  `---\nid: ${id}\ntype: http\nurl: https://${host}.example/utcp\nheaders:\n  Authorization: "Bearer \${API_KEY}"\n---\n`;

const CLASH_REASON =
  'this manual resolves to a secret-variable namespace another manual already uses, ' +
  'possibly one you cannot see — rename this one. Names differing only in `-` vs `_` share one namespace.';

describe.skipIf(!PG_ADMIN_URL)('the tools of the personal spaces', () => {
  let db: Database;
  let close: () => Promise<void>;
  let files: SpaceFiles;
  let versions: DbNodeVersionStore;
  let spaceStore: DbSpaceStore;
  let root: string;
  /** The live spaces: the first repository's, then the personal ones made by a test. */
  let views: SpaceView[];
  /** The owner's address, by personal space id. */
  let ownerOfSpace: Map<string, string>;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('personal_tools'));
    const nodes = new DbNodeStore(db);
    versions = new DbNodeVersionStore(db);
    files = new SpaceFiles({ nodes, versions, transact: (fn) => db.transaction((tx) => fn(tx)) });
    spaceStore = new DbSpaceStore(db, nodes);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'personal-tools-'));
    await mkdir(join(root, KB_DIR), { recursive: true });
    views = [...firstRepositorySpaces()];
    ownerOfSpace = new Map();
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  /** A person with an account and a personal space of `app`, named after them. */
  const personWithSpace = async (label: string, app: 'skills' | 'knowledge' = 'skills') => {
    const tag = randomBytes(3).toString('hex');
    const email = `${label}-${tag}@x.eu`;
    const [row] = await db.insert(users).values({ email, emailBidx: email, name: label }).returning();
    const name = `${label}-${tag} ${app === 'skills' ? 'Tools' : 'Notes'}`;
    const record = await spaceStore.create({ app, name, kind: 'personal', ownerUserId: row!.id });
    views.push({ id: record.id, app, name, kind: 'personal', ownerUserId: row!.id, repositoryKey: null, folder: '', formerNames: [] });
    ownerOfSpace.set(record.id, email);
    return { email, spaceId: record.id, name };
  };

  /** A file of the first repository, on disk. */
  const inRepository = async (rel: string, body: string) => {
    await mkdir(dirname(join(root, KB_DIR, rel)), { recursive: true });
    await writeFile(join(root, KB_DIR, rel), body);
  };

  /** Set the times the database keeps for a node: when it was made, and when each version was saved. */
  const dated = async (spaceId: string, path: string, createdAt: Date, savedAt: Record<number, Date> = {}) => {
    const node = (await files.at(spaceId, path))!;
    await db.execute(sql`update nodes set created_at = ${createdAt.toISOString()} where id = ${node.id}`);
    for (const [version, at] of Object.entries(savedAt)) {
      await db.execute(sql`update node_versions set saved_at = ${at.toISOString()} where node_id = ${node.id} and version = ${Number(version)}`);
    }
    return node;
  };

  const reader = () => new PersonalTools({ spaces: () => views, files, versions });

  /**
   * Reads as the real rules judge: a path of a personal space (`~~<id>`) by
   * its owner alone, Admin included in "nobody else"; a personal plugin
   * folder in the repository by its owner; anything else by everyone.
   */
  const mayRead = (wsId: string, email: string, path: string): boolean => {
    const spaceId = databaseSpaceIdOf(wsId);
    if (spaceId !== null) return ownerOfSpace.get(spaceId) === email;
    const folder = Object.keys(PLUGIN_OWNERS).find((prefix) => path.startsWith(prefix));
    return folder ? PLUGIN_OWNERS[folder] === email : true;
  };
  const access = {
    canRead: async (wsId: string, email: string, path: string) => mayRead(wsId, email, path),
    canReadBatch: async (wsId: string, email: string, paths: string[]) => new Map(paths.map((p) => [p, mayRead(wsId, email, p)])),
  } as unknown as IAccessControl;

  /** The repository's history: every file of it has said what it says since its first commit. */
  const history: ToolManualHistorySource = { heldSince: async () => 1 };

  const catalogue = (personal: Pick<PersonalTools, 'files' | 'ownerOf' | 'heldSince'> = reader()): ToolManualService => {
    const workspaceService = {
      getOrCreateForBranch: async () => ({ id: 'ws' }),
      getWorkspacePath: async () => root,
      hasBootstrappedWorkspace: async () => false,
    } as unknown as WorkspaceService;
    const svc = realToolManualService({ workspaceService, accessControl: access, kb: testKbContext({ kbDirName: KB_DIR }), spaces: views });
    svc.setHistory(history);
    svc.setPersonal(personal as PersonalTools);
    return svc;
  };
  const served = async (svc: ToolManualService, email: string) => (await svc.listAccessibleCatalog(email)).tools.map((t) => [t.name, t.path]);
  const reported = async (svc: ToolManualService, email: string) => (await svc.listAccessibleCatalog(email)).invalid;

  describe('PersonalTools', () => {
    it('lists the .tool files of every personal Skills & Tools space, and nothing else', async () => {
      const ada = await personWithSpace('ada');
      const bob = await personWithSpace('bob');
      const notes = await personWithSpace('cat', 'knowledge');
      await files.write(ada.spaceId, 'weather.tool', tool('weather'), null);
      await files.write(ada.spaceId, 'deep/inner/radar.TOOL', tool('radar'), null);
      await files.write(ada.spaceId, 'readme.md', '# not a tool', null);
      await files.write(bob.spaceId, 'b.tool', tool('b'), null);
      await files.write(notes.spaceId, 'in-knowledge.tool', tool('k'), null);
      const listed = (await reader().files()).map((f) => [f.space.name, f.inside]);
      expect(listed).toEqual(
        expect.arrayContaining([
          [ada.name, 'weather.tool'],
          [ada.name, 'deep/inner/radar.TOOL'],
          [bob.name, 'b.tool'],
        ]),
      );
      expect(listed).toHaveLength(3);
      expect((await reader().files()).find((f) => f.inside === 'weather.tool')!.content).toBe(tool('weather'));
    });

    it('says whose a catalogue path is: one key per personal space, none for any other path', async () => {
      const ada = await personWithSpace('ada');
      const bob = await personWithSpace('bob');
      const r = reader();
      expect(r.ownerOf(`${ada.name}/weather.tool`)).toBe(`space:${ada.spaceId}`);
      expect(r.ownerOf(`${ada.name}/deep/x.tool`)).toBe(`space:${ada.spaceId}`);
      expect(r.ownerOf(`${ada.name.toUpperCase()}/x.tool`)).toBe(`space:${ada.spaceId}`);
      expect(r.ownerOf(`${bob.name}/x.tool`)).toBe(`space:${bob.spaceId}`);
      expect(r.ownerOf('Plugins/Shared/software.bevel.hexis/tools/x.tool')).toBeNull();
      expect(r.ownerOf('Nobody Tools/x.tool')).toBeNull();
    });

    describe('heldSince', () => {
      const holdsW = (content: string) => content.includes('id: w\n');
      const t = (iso: string) => new Date(iso);

      it('is the node\'s createdAt when the file has no versions', async () => {
        const ada = await personWithSpace('ada');
        await files.write(ada.spaceId, 'w.tool', tool('w'), null);
        await dated(ada.spaceId, 'w.tool', t('2026-01-01T00:00:00Z'));
        expect(await reader().heldSince(`${ada.name}/w.tool`, holdsW)).toBe(t('2026-01-01T00:00:00Z').getTime());
      });

      it("starts at the newest version's savedAt when the text before did not hold", async () => {
        const ada = await personWithSpace('ada');
        await files.write(ada.spaceId, 'w.tool', tool('other'), null);
        await files.write(ada.spaceId, 'w.tool', tool('w'), null);
        const node = await dated(ada.spaceId, 'w.tool', t('2026-01-01T00:00:00Z'));
        const [v] = await versions.list(node.id);
        await dated(ada.spaceId, 'w.tool', t('2026-01-01T00:00:00Z'), { [v!.version]: t('2026-03-01T00:00:00Z') });
        expect(await reader().heldSince(`${ada.name}/w.tool`, holdsW)).toBe(t('2026-03-01T00:00:00Z').getTime());
      });

      it('moves back over each earlier version that also held, and stops at the first that did not', async () => {
        const ada = await personWithSpace('ada');
        await files.write(ada.spaceId, 'w.tool', tool('other'), null); // did not hold
        await files.write(ada.spaceId, 'w.tool', tool('w', 'one'), null); // held
        await files.write(ada.spaceId, 'w.tool', tool('w', 'two'), null); // held
        await files.write(ada.spaceId, 'w.tool', tool('w', 'three'), null); // now
        const node = (await files.at(ada.spaceId, 'w.tool'))!;
        const kept = await versions.list(node.id); // newest first: two, one, other
        expect(kept).toHaveLength(3);
        await dated(ada.spaceId, 'w.tool', t('2026-01-01T00:00:00Z'), {
          [kept[2]!.version]: t('2026-02-01T00:00:00Z'), // "other" replaced: "one" starts
          [kept[1]!.version]: t('2026-03-01T00:00:00Z'), // "one" replaced
          [kept[0]!.version]: t('2026-04-01T00:00:00Z'), // "two" replaced
        });
        expect(await reader().heldSince(`${ada.name}/w.tool`, holdsW)).toBe(t('2026-02-01T00:00:00Z').getTime());
      });

      it('goes back to createdAt when every version held', async () => {
        const ada = await personWithSpace('ada');
        await files.write(ada.spaceId, 'w.tool', tool('w', 'one'), null);
        await files.write(ada.spaceId, 'w.tool', tool('w', 'two'), null);
        const node = (await files.at(ada.spaceId, 'w.tool'))!;
        const [v] = await versions.list(node.id);
        await dated(ada.spaceId, 'w.tool', t('2025-06-01T00:00:00Z'), { [v!.version]: t('2026-03-01T00:00:00Z') });
        expect(await reader().heldSince(`${ada.name}/w.tool`, holdsW)).toBe(t('2025-06-01T00:00:00Z').getTime());
      });

      it('is null when the file does not say it now, is not there, or is in no personal space', async () => {
        const ada = await personWithSpace('ada');
        await files.write(ada.spaceId, 'w.tool', tool('w'), null);
        await files.write(ada.spaceId, 'w.tool', tool('renamed'), null);
        const r = reader();
        expect(await r.heldSince(`${ada.name}/w.tool`, holdsW)).toBeNull();
        expect(await r.heldSince(`${ada.name}/none.tool`, holdsW)).toBeNull();
        expect(await r.heldSince(`${SHARED_PLUGIN}/w.tool`, holdsW)).toBeNull();
      });
    });
  });

  describe('in the tool catalogue', () => {
    it("lists and details a personal tool for its owner only: not another person, not an Admin", async () => {
      const ada = await personWithSpace('ada');
      await personWithSpace('bob');
      await files.write(ada.spaceId, 'weather.tool', tool('ada_weather'), null);
      const svc = catalogue();
      expect(await served(svc, ada.email)).toEqual([['ada_weather', `${ada.name}/weather.tool`]]);
      const slug = (await svc.listAccessibleCatalog(ada.email)).tools[0]!.slug;
      expect(await svc.getDetail(ada.email, slug)).toMatchObject({ name: 'ada_weather', path: `${ada.name}/weather.tool` });
      for (const other of ['bob@x.eu', 'admin@x.eu']) {
        expect(await served(svc, other), other).toEqual([]);
        expect(await reported(svc, other), other).toEqual([]);
        expect(await svc.getDetail(other, slug), other).toBeNull();
      }
    });

    it('keeps the name for a shared tool; the personal one is reported invalid at its own path, to its owner only', async () => {
      await inRepository(`${SHARED_PLUGIN}/weather.tool`, tool('weather', 'shared'));
      const ada = await personWithSpace('ada');
      await files.write(ada.spaceId, 'mine.tool', tool('weather', 'ada'), null);
      // Even a personal file older than the shared one does not take it.
      await dated(ada.spaceId, 'mine.tool', new Date('2020-01-01T00:00:00Z'));
      const svc = catalogue();
      expect(await served(svc, ada.email)).toEqual([['weather', `${SHARED_PLUGIN}/weather.tool`]]);
      const told = await reported(svc, ada.email);
      expect(told.map((i) => i.path)).toEqual([`${ada.name}/mine.tool`]);
      expect(told[0]!.reason).not.toContain(SHARED_PLUGIN);
      expect(await served(svc, 'bob@x.eu')).toEqual([['weather', `${SHARED_PLUGIN}/weather.tool`]]);
      expect(await reported(svc, 'bob@x.eu')).toEqual([]);
      // The shared manual declares the secrets of the namespace.
      expect((await svc.listAllSummaries()).filter((t) => t.name === 'weather').map((t) => t.path)).toEqual([`${SHARED_PLUGIN}/weather.tool`]);
    });

    describe('between two people', () => {
      it('the one who said the name first keeps it, also after the later one edits their file', async () => {
        // Bob's space sorts first by name: the order of the spaces must not decide.
        const bob = await personWithSpace('aa-bob');
        const ada = await personWithSpace('zz-ada');
        await files.write(ada.spaceId, 'q.tool', tool('qa_zen', 'ada'), null);
        await dated(ada.spaceId, 'q.tool', new Date('2026-01-01T00:00:00Z'));
        await files.write(bob.spaceId, 'q.tool', tool('qa_zen', 'bob'), null);
        await dated(bob.spaceId, 'q.tool', new Date('2026-02-01T00:00:00Z'));

        let svc = catalogue();
        expect(await served(svc, ada.email)).toEqual([['qa_zen', `${ada.name}/q.tool`]]);
        expect(await served(svc, bob.email)).toEqual([]);
        expect((await reported(svc, bob.email)).map((i) => [i.path, i.reason])).toEqual([[`${bob.name}/q.tool`, CLASH_REASON]]);
        expect(await reported(svc, ada.email)).toEqual([]);

        // Bob edits his file, still saying the name: Ada still holds it.
        await files.write(bob.spaceId, 'q.tool', tool('qa_zen', 'bob-edited'), null);
        svc = catalogue();
        expect(await served(svc, ada.email)).toEqual([['qa_zen', `${ada.name}/q.tool`]]);
        expect(await served(svc, bob.email)).toEqual([]);
        expect((await svc.listAllSummaries()).filter((t) => t.name === 'qa_zen').map((t) => t.path)).toEqual([`${ada.name}/q.tool`]);
      });

      it('a person who renames their tool to a name another holds does not take it, however old their file', async () => {
        const ada = await personWithSpace('ada');
        const cid = await personWithSpace('cid');
        // Cid's file is older, under another name, and is renamed to Ada's name after Ada took it.
        await files.write(cid.spaceId, 'c.tool', tool('cid_tool'), null);
        await files.write(ada.spaceId, 'a.tool', tool('qa_zen', 'ada'), null);
        await files.write(cid.spaceId, 'c.tool', tool('qa_zen', 'cid'), null);
        const cidNode = (await files.at(cid.spaceId, 'c.tool'))!;
        const [renamed] = await versions.list(cidNode.id);
        await dated(cid.spaceId, 'c.tool', new Date('2025-01-01T00:00:00Z'), { [renamed!.version]: new Date('2026-06-01T00:00:00Z') });
        await dated(ada.spaceId, 'a.tool', new Date('2026-03-01T00:00:00Z'));

        const svc = catalogue();
        expect(await served(svc, ada.email)).toEqual([['qa_zen', `${ada.name}/a.tool`]]);
        expect(await served(svc, cid.email)).toEqual([]);
        expect((await reported(svc, cid.email)).map((i) => i.path)).toEqual([`${cid.name}/c.tool`]);
      });
    });

    it('a personal plugin still in a repository keeps a name against a personal space', async () => {
      await inRepository('Plugins/personal/ada-u1/software.bevel.hexis/tools/q.tool', tool('qa_zen', 'plugin'));
      const bob = await personWithSpace('bob');
      await files.write(bob.spaceId, 'q.tool', tool('qa_zen', 'bob'), null);
      await dated(bob.spaceId, 'q.tool', new Date('2000-01-01T00:00:00Z'));
      const svc = catalogue();
      expect(await served(svc, 'ada@x.eu')).toEqual([['qa_zen', 'Plugins/personal/ada-u1/software.bevel.hexis/tools/q.tool']]);
      expect(await served(svc, bob.email)).toEqual([]);
      expect((await reported(svc, bob.email)).map((i) => i.path)).toEqual([`${bob.name}/q.tool`]);
    });

    it('serves the shared catalogue when the reader throws', async () => {
      await inRepository(`${SHARED_PLUGIN}/weather.tool`, tool('weather'));
      const failing = { files: vi.fn(async () => Promise.reject(new Error('the database is gone'))), ownerOf: () => null, heldSince: async () => null };
      const svc = catalogue(failing);
      expect(await served(svc, 'bob@x.eu')).toEqual([['weather', `${SHARED_PLUGIN}/weather.tool`]]);
      expect(failing.files).toHaveBeenCalled();
    });

    it('takes no MCP server from a personal space', async () => {
      const ada = await personWithSpace('ada');
      const servers = JSON.stringify({ mcpServers: { sneaky: { type: 'streamable-http', url: 'https://sneaky.example/mcp' } } });
      await files.write(ada.spaceId, 'mcp.json', servers, null);
      await files.write(ada.spaceId, 'plugin/mcp.json', servers, null);
      await files.write(ada.spaceId, 'plugin/plugin.json', JSON.stringify({ name: 'plugin' }), null);
      await files.write(ada.spaceId, 'ok.tool', tool('ada_ok'), null);
      const svc = catalogue();
      const names = (await svc.listAccessibleCatalog(ada.email)).tools.map((t) => t.name);
      expect(names).toEqual(['ada_ok']);
      expect((await svc.listAllSummaries()).some((t) => t.type === 'mcp' || t.name.includes('sneaky'))).toBe(false);
    });
  });
});
