import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH } from '@bevel-software/platform-shared';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { releasedPlacesOf } from '../../../__tests__/released-places.js';
import { BranchNotFoundError } from '../../../shared/domain-errors.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { IAccessControl } from '../../access/access-control.interface.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import type { WorkspaceService } from '../../workspace/workspace.service.js';
import type { PersonalSkill } from '../personal-skills.js';
import { SkillService } from '../skills.service.js';

/**
 * The skill service joins a person's own skills (their personal Skills &
 * Tools space) to the shared catalogue: after the shared ones in a listing,
 * and by name in a load. Read through its public methods, with a stand-in
 * for the reader of personal skills, keyed by the caller's address.
 */
const KB_DIR = 'knowledge-base';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);
/** A draft with the same shared skills. */
const DRAFT = primaryBranch('ada/draft');

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const ADMIN = 'admin@example.com';
/** The shared skill only Admin may read. */
const SEALED_PATH = 'Skills/sealed';

const own = (name: string, opts: { version?: string; files?: Record<string, string>; space?: string } = {}): PersonalSkill => {
  const space = opts.space ?? "Ada's Skills and Tools";
  const files = opts.files ?? { 'scripts/run.sh': 'echo mine\n' };
  return {
    summary: { name, description: `My ${name}.`, version: opts.version, path: `${space}/${name}` },
    body: `# My ${name}\n`,
    allowedTools: ['Read'],
    files: Object.keys(files).map((file) => `${space}/${name}/${file}`),
    read: (file) => files[file] ?? null,
  };
};

describe('SkillService with a person\'s own skills', () => {
  let root: string;
  const workspaceService = {
    getOrCreateForBranch: async (branch: string) => {
      if (branch !== DEFAULT_BRANCH && branch !== DRAFT) throw new BranchNotFoundError(branch);
      return { id: workspaceIdForBranch(branch) };
    },
    getWorkspacePath: async (id: string) => join(root, id),
    readFile: async (id: string, rel: string) => readFile(join(root, id, rel), 'utf-8'),
  } as unknown as WorkspaceService;

  /** Everyone reads every shared skill, except `Skills/sealed`, which only Admin reads. */
  const mayRead = (email: string, path: string) => !path.includes(SEALED_PATH) || email === ADMIN;
  const access = {
    canRead: async (_w: string, email: string, path: string) => mayRead(email, path),
    canReadBatch: async (_w: string, email: string, paths: string[]) => new Map(paths.map((p) => [p, mayRead(email, p)])),
  } as unknown as IAccessControl;

  /** Each person's own skills, by address. Only Ada has any. */
  let mine: Record<string, PersonalSkill[]>;
  let asked: string[];
  const reader = {
    of: vi.fn(async (email: string) => {
      asked.push(email);
      return mine[email] ?? [];
    }),
  };

  const svc = () => {
    const kb = testKbContext({ kbDirName: KB_DIR });
    const made = new SkillService(workspaceService, access, kb, new NodeFs());
    made.setSpaces(releasedPlacesOf(kb));
    made.setPersonal(reader);
    return made;
  };

  const sharedSkill = async (folder: string, name: string) => {
    for (const id of [wsId, workspaceIdForBranch(DRAFT)]) {
      const dir = join(root, id, KB_DIR, folder);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Shared ${name}.\n---\n\n# Shared ${name}\n`);
    }
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skills-personal-'));
    await sharedSkill('Skills/deploy', 'deploy');
    await sharedSkill(SEALED_PATH, 'sealed');
    mine = { [ADA]: [own('notes', { version: '1.0.0' }), own('deploy'), own('sealed')] };
    asked = [];
    reader.of.mockClear();
  });
  afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const names = (list: Array<{ name: string; path: string }>) => list.map((s) => `${s.name}@${s.path}`);

  describe('listSkills', () => {
    it('lists the caller\'s own skills after the shared ones, leaving out a name a shared skill they can read has', async () => {
      const list = await svc().listSkills(ADA);
      expect(names(list)).toEqual([
        'deploy@Skills/deploy',
        // Ada may not read the shared "sealed": her own takes the name.
        "notes@Ada's Skills and Tools/notes",
        "sealed@Ada's Skills and Tools/sealed",
      ]);
      expect(asked).toEqual([ADA]);
    });

    it('never lists them for another person or an Admin', async () => {
      const forBob = await svc().listSkills(BOB);
      expect(names(forBob)).toEqual(['deploy@Skills/deploy']);
      const forAdmin = await svc().listSkills(ADMIN);
      expect(names(forAdmin)).toEqual(['deploy@Skills/deploy', 'sealed@Skills/sealed']);
      expect(asked).toEqual([BOB, ADMIN]);
    });

    it('lists none when no caller is named, and none on a draft', async () => {
      expect(names(await svc().listSkills())).toEqual(['deploy@Skills/deploy', 'sealed@Skills/sealed']);
      expect(names(await svc().listSkills(ADA, { branch: DRAFT }))).toEqual(['deploy@Skills/deploy']);
      expect(asked).toEqual([]);
    });

    it('applies within to the caller\'s own skills', async () => {
      const list = await svc().listSkills(ADA, { within: (path) => path.endsWith('/notes') || path.startsWith('Skills/') });
      expect(names(list)).toEqual(['deploy@Skills/deploy', "notes@Ada's Skills and Tools/notes"]);
    });

    it('serves the shared catalogue when the reader throws', async () => {
      reader.of.mockRejectedValueOnce(new Error('the database is gone'));
      expect(names(await svc().listSkills(ADA))).toEqual(['deploy@Skills/deploy']);
    });
  });

  describe('getSkill', () => {
    it('serves the caller\'s own skill when no shared skill has the name', async () => {
      const res = await svc().getSkill(ADA, 'notes');
      expect(res).toMatchObject({
        ok: true,
        kind: 'skill',
        skill: { name: 'notes', path: "Ada's Skills and Tools/notes", body: '# My notes\n', allowedTools: ['Read'], files: ["Ada's Skills and Tools/notes/scripts/run.sh"] },
      });
    });

    it('never serves it to another person or an Admin', async () => {
      expect(await svc().getSkill(BOB, 'notes')).toEqual({ ok: false, error: 'not_found' });
      expect(await svc().getSkill(ADMIN, 'notes')).toEqual({ ok: false, error: 'not_found' });
      expect(await svc().getSkill(BOB, 'notes', 'scripts/run.sh')).toEqual({ ok: false, error: 'not_found' });
      expect(asked).not.toContain(ADA);
    });

    it('serves the shared skill when the caller may read it, and their own when they may not', async () => {
      const shared = await svc().getSkill(ADA, 'deploy');
      expect(shared).toMatchObject({ ok: true, kind: 'skill', skill: { path: 'Skills/deploy' } });
      const sealed = await svc().getSkill(ADA, 'sealed');
      expect(sealed).toMatchObject({ ok: true, kind: 'skill', skill: { path: "Ada's Skills and Tools/sealed" } });
      // Bob has none of his own: the shared one he may not read stays forbidden.
      expect(await svc().getSkill(BOB, 'sealed')).toEqual({ ok: false, error: 'forbidden' });
      // Admin reads the shared one.
      expect(await svc().getSkill(ADMIN, 'sealed')).toMatchObject({ ok: true, skill: { path: 'Skills/sealed' } });
    });

    it('serves a file of it by its path below the folder; an unknown one is not_found, an unsafe one invalid_file', async () => {
      expect(await svc().getSkill(ADA, 'notes', 'scripts/run.sh')).toEqual({
        ok: true,
        kind: 'file',
        file: { name: 'notes', file: 'scripts/run.sh', path: "Ada's Skills and Tools/notes/scripts/run.sh", content: 'echo mine\n' },
      });
      expect(await svc().getSkill(ADA, 'notes', 'scripts/none.sh')).toEqual({ ok: false, error: 'not_found' });
      expect(await svc().getSkill(ADA, 'notes', '../other/SKILL.md')).toEqual({ ok: false, error: 'invalid_file' });
    });

    it('answers a version other than the declared one with version_not_found, listing the declared one', async () => {
      expect(await svc().getSkill(ADA, 'notes', undefined, { version: '9.9.9' })).toEqual({ ok: false, error: 'version_not_found', versions: ['1.0.0'] });
      expect(await svc().getSkill(ADA, 'notes', undefined, { version: '1.0.0' })).toMatchObject({ ok: true, kind: 'skill' });
    });

    it('has no personal skills on a draft, and keeps within', async () => {
      expect(await svc().getSkill(ADA, 'notes', undefined, { branch: DRAFT })).toEqual({ ok: false, error: 'not_found' });
      expect(await svc().getSkill(ADA, 'deploy', undefined, { branch: DRAFT })).toMatchObject({ ok: true, kind: 'skill' });
      expect(await svc().getSkill(ADA, 'notes', undefined, { within: (path) => path.startsWith('Skills/') })).toEqual({ ok: false, error: 'not_found' });
    });

    it('answers not_found when the reader throws', async () => {
      reader.of.mockRejectedValueOnce(new Error('the database is gone'));
      expect(await svc().getSkill(ADA, 'notes')).toEqual({ ok: false, error: 'not_found' });
      expect(await svc().getSkill(ADA, 'deploy')).toMatchObject({ ok: true, skill: { path: 'Skills/deploy' } });
    });
  });
});
