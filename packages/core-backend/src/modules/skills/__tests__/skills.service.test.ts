import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { mkdtemp, rm, mkdir, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { SkillService, unmergedSkillNotice } from '../skills.service.js';
import { BranchNotFoundError } from '../../../shared/domain-errors.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { WorkspaceService } from '../../workspace/workspace.service.js';
import type { IAccessControl } from '../../access/access-control.interface.js';
import { readFile as fsReadFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { VersionControlHooks } from '../../version-control/version-control-hooks.js';
import { GitService } from '../../version-control/git/git.service.js';
import { testKbContext } from '../../../__tests__/kb-context.js';

const execFileAsync = promisify(execFile);

const KB_DIR = 'knowledge-base';
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);

const RFI_SKILL = `---
name: rfi
version: 1.4.0
description: |
  Specialist RFI responder. Runs KB-only: every answer is
  grounded in a real knowledge-graph node.
allowed-tools: Bash Read
---

# /rfi: Specialist RFI Responder

You answer RFIs.
`;

describe('SkillService', () => {
  let root: string;
  /**
   * The branches that have a clone under `root`. A name that is not in here
   * answers the way the real service does for a branch nobody ever pushed: the
   * 404 the file tools answer, not an empty workspace.
   */
  let clones: Set<string>;

  // WorkspaceService stub: a branch's workspace lives at <root>/<branch's id>,
  // its KB clone at <root>/<id>/<KB_DIR>.
  const workspaceService = {
    getOrCreateForBranch: async (branch: string) => {
      if (!clones.has(branch)) throw new BranchNotFoundError(branch);
      return { id: workspaceIdForBranch(branch) };
    },
    getWorkspacePath: async (id: string) => join(root, id),
    readFile: async (id: string, rel: string) => fsReadFile(join(root, id, rel), 'utf-8'),
  } as unknown as WorkspaceService;

  const allowAll: IAccessControl = {
    canRead: async () => true,
    canReadBatch: async (_w: string, _e: string, paths: string[]) =>
      new Map(paths.map((p) => [p, true])),
  } as unknown as IAccessControl;

  const svc = (access: IAccessControl = allowAll) =>
    new SkillService(workspaceService, access, testKbContext({ kbDirName: KB_DIR }), new NodeFs());

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skills-'));
    clones = new Set([DEFAULT_BRANCH]);
    const skills = join(root, wsId, KB_DIR, 'Plugins');
    await mkdir(join(skills, 'rfi', 'scripts'), { recursive: true });
    await writeFile(join(skills, 'rfi', 'SKILL.md'), RFI_SKILL);
    await writeFile(join(skills, 'rfi', 'scripts', 'build_xlsx.py'), 'print("xlsx")\n');
    // A folder with no SKILL.md is not a skill.
    await mkdir(join(skills, 'not-a-skill'), { recursive: true });
    await writeFile(join(skills, 'not-a-skill', 'README.md'), '# nope\n');
    // A skill nested in a category subfolder (Plugins/Development/coding-guidelines).
    await mkdir(join(skills, 'Development', 'coding-guidelines'), { recursive: true });
    await writeFile(
      join(skills, 'Development', 'coding-guidelines', 'SKILL.md'),
      '---\nname: coding-guidelines\ndescription: Coding guidelines.\n---\n\n# Guidelines\n',
    );
    await writeFile(join(skills, 'Development', 'access.md'), '---\nwrite:\n  - Developer\n---\n');
  });
  // Retried: the version tests put a real git repository under `root`, and a
  // git child may still hold a `.git` handle for a moment on Windows.
  afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  test('lists shared skills under the Skills root alongside plugin skills', async () => {
    const shared = join(root, wsId, KB_DIR, 'Skills', 'Engineering', 'deploy');
    await mkdir(shared, { recursive: true });
    await writeFile(join(shared, 'SKILL.md'), '---\ndescription: Ship it.\n---\n\n# Deploy\n');
    // A skill directly under the root, no scope folder — also a skill.
    const bare = join(root, wsId, KB_DIR, 'Skills', 'triage');
    await mkdir(bare, { recursive: true });
    await writeFile(join(bare, 'SKILL.md'), '---\ndescription: Triage.\n---\n');

    const list = await svc().listSkills();
    expect(list.find((s) => s.name === 'deploy')?.path).toBe('Skills/Engineering/deploy');
    expect(list.find((s) => s.name === 'triage')?.path).toBe('Skills/triage');
    // The plugin tree is still scanned: the union is the catalog.
    expect(list.find((s) => s.name === 'rfi')?.path).toBe('Plugins/rfi');

    const res = await svc().getSkill('u@x.io', 'deploy');
    expect(res.ok && res.kind === 'skill' && res.skill.body).toContain('# Deploy');
  });

  test('honours a .bevelignore inside a root, so a build output never shadows the source', async () => {
    // A repository that commits a compiled copy of every skill beside the
    // source: without the ignore, `dist/…/rfi` would collide with `Plugins/rfi`.
    const dist = join(root, wsId, KB_DIR, 'Skills', 'dist', 'rfi');
    await mkdir(dist, { recursive: true });
    await writeFile(join(dist, 'SKILL.md'), '---\ndescription: compiled copy\n---\n');
    await writeFile(join(root, wsId, KB_DIR, 'Skills', '.bevelignore'), 'dist/\n');

    const list = await svc().listSkills();
    expect(list.filter((s) => s.name === 'rfi').map((s) => s.path)).toEqual(['Plugins/rfi']);
    expect(list.some((s) => s.path.includes('/dist/'))).toBe(false);
  });

  test('ignores the repo-root .bevelignore: hiding a root from the file tree must not empty the catalog', async () => {
    // The seeded template hides `Plugins/` (and `Skills/`) from the Knowledge
    // tree with exactly this file. The catalog is what those roots exist for.
    await writeFile(join(root, wsId, KB_DIR, '.bevelignore'), 'Plugins/\nSkills/\n');
    const shared = join(root, wsId, KB_DIR, 'Skills', 'deploy');
    await mkdir(shared, { recursive: true });
    await writeFile(join(shared, 'SKILL.md'), '---\ndescription: Ship it.\n---\n');

    const list = await svc().listSkills();
    expect(list.map((s) => s.name).sort()).toEqual(['coding-guidelines', 'deploy', 'rfi']);
  });

  test('a nested .bevelignore applies beneath the folder that carries it', async () => {
    const scope = join(root, wsId, KB_DIR, 'Skills', 'Sales');
    await mkdir(join(scope, 'drafts', 'pitch'), { recursive: true });
    await mkdir(join(scope, 'pitch'), { recursive: true });
    await writeFile(join(scope, 'drafts', 'pitch', 'SKILL.md'), '---\ndescription: draft\n---\n');
    await writeFile(join(scope, 'pitch', 'SKILL.md'), '---\ndescription: released\n---\n');
    await writeFile(join(scope, '.bevelignore'), 'drafts/\n');

    const list = await svc().listSkills();
    expect(list.filter((s) => s.name === 'pitch').map((s) => s.path)).toEqual(['Skills/Sales/pitch']);
  });

  test('lists skills with a block-scalar description parsed correctly', async () => {
    const skills = await svc().listSkills();
    expect(skills).toHaveLength(2);
    const rfi = skills.find((s) => s.name === 'rfi')!;
    expect(rfi).toBeDefined();
    expect(rfi.path).toBe('Plugins/rfi');
    expect(rfi.version).toBe('1.4.0');
    expect(rfi.description).not.toBe('|');
    expect(rfi.description).toContain('Specialist RFI responder');
    expect(rfi.description).toContain('grounded in a real knowledge-graph node');
  });

  test('discovers a skill nested in a category subfolder', async () => {
    const skills = await svc().listSkills();
    const cg = skills.find((s) => s.name === 'coding-guidelines')!;
    expect(cg).toBeDefined();
    expect(cg.path).toBe('Plugins/Development/coding-guidelines');
    expect(cg.description).toBe('Coding guidelines.');

    const res = await svc().getSkill('user@x.eu', 'coding-guidelines');
    expect(res.ok).toBe(true);
    if (res.ok && res.kind === 'skill') {
      expect(res.skill.path).toBe('Plugins/Development/coding-guidelines');
      expect(res.skill.body).toContain('# Guidelines');
    }
  });

  test('refuses a colliding id (no auto-suffix) — the shared dedup rule', async () => {
    const skills = join(root, wsId, KB_DIR, 'Plugins');
    // Two skills resolve to the same id `dup` (no frontmatter id/name → folder name).
    await mkdir(join(skills, 'Zeta', 'dup'), { recursive: true });
    await writeFile(join(skills, 'Zeta', 'dup', 'SKILL.md'), '---\ndescription: zeta dup\n---\n\n# Z\n');
    await mkdir(join(skills, 'Alpha', 'dup'), { recursive: true });
    await writeFile(join(skills, 'Alpha', 'dup', 'SKILL.md'), '---\ndescription: alpha dup\n---\n\n# A\n');

    const list = await svc().listSkills();
    // Only the first (smallest path) survives; the duplicate is dropped, not suffixed.
    expect(list.filter((s) => s.name === 'dup').map((s) => s.path)).toEqual(['Plugins/Alpha/dup']);
    expect(list.find((s) => s.name === 'dup2')).toBeUndefined();

    const a = await svc().getSkill('user@x.eu', 'dup');
    expect(a.ok && a.kind === 'skill' && a.skill.path).toBe('Plugins/Alpha/dup');
  });

  test('frontmatter `id`/`name` overrides the folder name for identity', async () => {
    const skills = join(root, wsId, KB_DIR, 'Plugins');
    await mkdir(join(skills, 'folderx'), { recursive: true });
    await writeFile(join(skills, 'folderx', 'SKILL.md'), '---\nid: my_skill\ndescription: d\n---\n\n# X\n');
    const list = await svc().listSkills();
    expect(list.find((s) => s.name === 'my_skill')?.path).toBe('Plugins/folderx');
  });

  test('getSkill returns body, folder path, files and allowed-tools', async () => {
    const res = await svc().getSkill('user@x.eu', 'rfi');
    expect(res.ok).toBe(true);
    if (res.ok && res.kind === 'skill') {
      expect(res.skill.path).toBe('Plugins/rfi');
      expect(res.skill.body).toContain('# /rfi: Specialist RFI Responder');
      expect(res.skill.files).toEqual(['Plugins/rfi/scripts/build_xlsx.py']);
      expect(res.skill.allowedTools).toEqual(['Bash', 'Read']);
    }
  });

  test('getSkill with a `file` returns that bundled file content', async () => {
    const res = await svc().getSkill('user@x.eu', 'rfi', 'scripts/build_xlsx.py');
    expect(res.ok).toBe(true);
    if (res.ok && res.kind === 'file') {
      expect(res.file.path).toBe('Plugins/rfi/scripts/build_xlsx.py');
      expect(res.file.content).toContain('print("xlsx")');
    }
  });

  test('getSkill rejects an unknown skill and path-traversal file', async () => {
    expect(await svc().getSkill('user@x.eu', 'nope')).toEqual({ ok: false, error: 'not_found' });
    const trav = await svc().getSkill('user@x.eu', 'rfi', '../../etc/passwd');
    expect(trav).toEqual({ ok: false, error: 'invalid_file' });
  });

  test('an ignored SKILL.md suppresses the skill and NEVER promotes its assets to skills', async () => {
    const rfi = join(root, wsId, KB_DIR, 'Plugins', 'rfi');
    await writeFile(join(rfi, '.bevelignore'), 'SKILL.md\n');
    await mkdir(join(rfi, 'examples'), { recursive: true });
    await writeFile(join(rfi, 'examples', 'SKILL.md'), '---\ndescription: An example, not a skill.\n---\n');
    const names = (await svc().listSkills()).map((s) => s.name);
    expect(names).not.toContain('rfi');
    expect(names).not.toContain('examples');
  });

  test('ignore rules reach a skill\'s bundled files: hidden from the listing and refused when asked for', async () => {
    const rfi = join(root, wsId, KB_DIR, 'Plugins', 'rfi');
    await writeFile(join(rfi, '.bevelignore'), 'scripts/\n');
    const res = await svc().getSkill('user@x.eu', 'rfi');
    expect(res.ok && res.kind === 'skill' ? res.skill.files : null).toEqual([]);
    expect(await svc().getSkill('user@x.eu', 'rfi', 'scripts/build_xlsx.py')).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  test('a skill that exists inline AND under the shared root resolves to the shared copy', async () => {
    const shared = join(root, wsId, KB_DIR, 'Skills', 'Ops', 'rfi');
    await mkdir(shared, { recursive: true });
    await writeFile(join(shared, 'SKILL.md'), '---\ndescription: The canonical one.\n---\n');
    const rfi = (await svc().listSkills()).find((s) => s.name === 'rfi');
    expect(rfi?.path).toBe('Skills/Ops/rfi');
  });

  test('listSkills filters by canRead for a given user', async () => {
    const denyRfi: IAccessControl = {
      canRead: async () => false,
      canReadBatch: async (_w: string, _e: string, paths: string[]) =>
        new Map(paths.map((p) => [p, false])),
    } as unknown as IAccessControl;
    expect(await svc(denyRfi).listSkills('user@x.eu')).toHaveLength(0);
    // No email → global set, unfiltered.
    expect(await svc(denyRfi).listSkills()).toHaveLength(2);
  });

  test('listSkills fails CLOSED: a path the checker gave no verdict for is hidden', async () => {
    // A checker that "skips" every path (returns an empty map) must hide
    // everything — a missing answer is a denial, never an exposure.
    const noVerdicts: IAccessControl = {
      canRead: async () => false,
      canReadBatch: async () => new Map<string, boolean>(),
    } as unknown as IAccessControl;
    expect(await svc(noVerdicts).listSkills('user@x.eu')).toHaveLength(0);
  });

  test('getSkill is forbidden when the user cannot read it', async () => {
    const denyRfi = {
      canRead: async () => false,
      canReadBatch: async (_w: string, _e: string, paths: string[]) => new Map(paths.map((p) => [p, false])),
    } as unknown as IAccessControl;
    expect(await svc(denyRfi).getSkill('user@x.eu', 'rfi')).toEqual({ ok: false, error: 'forbidden' });
  });

  /**
   * A connection made as an `.agent` file narrows the skills (`within`) —
   * AFTER the person's read gate, so it can take a skill away and never give
   * one: a skill its lists name that the person may not read stays out.
   */
  describe('narrowed to a connection’s skills', () => {
    const denyGuidelines = {
      canRead: async () => true,
      canReadBatch: async (_w: string, _e: string, paths: string[]) =>
        new Map(paths.map((p) => [p, !p.startsWith('Plugins/Development/')])),
    } as unknown as IAccessControl;
    const everyPluginSkill = (folder: string) => folder.startsWith('Plugins/');

    test('lists only what is both readable and within, and loads nothing else', async () => {
      const list = await svc(denyGuidelines).listSkills('user@x.eu', { within: everyPluginSkill });
      expect(list.map((s) => s.name)).toEqual(['rfi']);
      expect(await svc().listSkills('user@x.eu', { within: (p) => p === 'Plugins/Development/coding-guidelines' })).toEqual([
        expect.objectContaining({ name: 'coding-guidelines' }),
      ]);
    });

    test('getSkill outside it is not there for the connection; inside it, the read gate still answers', async () => {
      expect(await svc().getSkill('user@x.eu', 'rfi', undefined, { within: () => false })).toEqual({
        ok: false,
        error: 'not_found',
      });
      const inside = await svc().getSkill('user@x.eu', 'rfi', undefined, { within: everyPluginSkill });
      expect(inside.ok).toBe(true);
      expect(
        await svc(denyGuidelines).getSkill('user@x.eu', 'coding-guidelines', undefined, { within: everyPluginSkill }),
      ).toEqual({ ok: false, error: 'forbidden' });
    });
  });

  /**
   * The listing and the loader must never disagree about the same skill at the
   * same instant.
   *
   * The regression: `getSkill` gated on `canRead`, which reads a file's own
   * frontmatter rules off disk per call, while `listSkills` gated on
   * `canReadBatch`, which resolves them through a per-workspace memo with its
   * own lifetime. So a freshly written SKILL.md could be loadable by name and
   * absent from the listing — an author who writes a skill and then lists them
   * not seeing their own work, and an agent discovering by listing unable to
   * find a skill it could load. Both now resolve through the one batch gate.
   */
  describe('listSkills and getSkill never disagree', () => {
    /** Records which gate each surface consulted, and answers only on the batch one. */
    function splitBrain(batchVerdict: boolean) {
      const consulted: string[] = [];
      const access = {
        canRead: async () => {
          consulted.push('canRead');
          return !batchVerdict; // the OPPOSITE answer, so any use of it shows up
        },
        canReadBatch: async (_w: string, _e: string, paths: string[]) => {
          consulted.push('canReadBatch');
          return new Map(paths.map((p) => [p, batchVerdict]));
        },
      } as unknown as IAccessControl;
      return { access, consulted };
    }

    test('a skill the batch gate allows is both listed and loadable', async () => {
      const { access, consulted } = splitBrain(true);
      const service = svc(access);
      const listed = (await service.listSkills('user@x.eu')).map((s) => s.name);
      const loaded = await service.getSkill('user@x.eu', 'rfi');

      expect(listed).toContain('rfi');
      expect(loaded.ok).toBe(true);
      // The single-file gate — whose answer here is the opposite — was never
      // asked. One resolver decides both.
      expect(consulted).not.toContain('canRead');
    });

    test('a skill the batch gate denies is neither listed nor loadable', async () => {
      const { access, consulted } = splitBrain(false);
      const service = svc(access);
      const listed = (await service.listSkills('user@x.eu')).map((s) => s.name);
      const loaded = await service.getSkill('user@x.eu', 'rfi');

      expect(listed).not.toContain('rfi');
      expect(loaded).toEqual({ ok: false, error: 'forbidden' });
      expect(consulted).not.toContain('canRead');
    });

    test('a bundled file is served on the same verdict as the listing', async () => {
      const { access } = splitBrain(false);
      // Not `not_found`: the skill exists and the caller may not read it.
      expect(await svc(access).getSkill('user@x.eu', 'rfi', 'scripts/build_xlsx.py')).toEqual({
        ok: false,
        error: 'forbidden',
      });
    });
  });

  test('the version is `metadata.version` first, then `version`, then `lifecycle.version`', async () => {
    const skills = join(root, wsId, KB_DIR, 'Plugins');
    const put = async (name: string, frontmatter: string) => {
      await mkdir(join(skills, name), { recursive: true });
      await writeFile(join(skills, name, 'SKILL.md'), `---\n${frontmatter}\n---\n\n# ${name}\n`);
    };
    await put('meta-wins', 'version: 0.9.0\nmetadata:\n  version: "2.0.0"');
    await put('lifecycle-only', 'lifecycle:\n  version: 3.1');
    await put('bare-metadata', 'metadata: notes');
    const list = await svc().listSkills();
    const version = (name: string) => list.find((s) => s.name === name)?.version;
    expect(version('meta-wins')).toBe('2.0.0');
    expect(version('rfi')).toBe('1.4.0'); // top-level `version`, no metadata
    expect(version('lifecycle-only')).toBe('3.1');
    expect(version('bare-metadata')).toBeUndefined();
  });

  /**
   * `getSkill` with a `version` reads the skill out of the default branch's
   * git history — a real repository here, driven through the real GitService,
   * because the walk (newest first, first declaring commit wins, files from
   * that commit's tree) is exactly what these assert.
   */
  describe('getSkill with a version', () => {
    let repo: string;

    const runGit = (args: string[]) =>
      execFileAsync('git', args, {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 't@x.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 't@x.com',
        },
      });
    const commit = async (message: string) => {
      await runGit(['add', '-A']);
      await runGit(['commit', '-q', '-m', message]);
    };
    const skillMd = (version: string, body: string, description = 'RFI.') =>
      `---\nname: rfi\ndescription: ${description}\nmetadata:\n  version: "${version}"\n---\n\n${body}\n`;

    const versioned = (access: IAccessControl = allowAll) => {
      const service = svc(access);
      service.setHistory(new GitService(workspaceService, new VersionControlHooks(), testKbContext({ kbDirName: KB_DIR })));
      return service;
    };

    beforeEach(async () => {
      repo = join(root, wsId, KB_DIR);
      const rfi = join(repo, 'Plugins', 'rfi');
      await runGit(['init', '-q', '-b', DEFAULT_BRANCH]);
      await runGit(['config', 'core.autocrlf', 'false']);
      // 1.0.0 — the body and one script; no build_xlsx.py yet.
      await rm(join(rfi, 'scripts', 'build_xlsx.py'));
      await writeFile(join(rfi, 'scripts', 'draft.py'), 'print("v1")\n');
      // A non-ASCII name: git would C-quote it on a line-based listing.
      await writeFile(join(rfi, 'scripts', 'übersicht.md'), 'v1\n');
      await writeFile(join(rfi, 'SKILL.md'), skillMd('1.0.0', '# RFI v1', 'First cut.'));
      await commit('rfi 1.0.0');
      // 1.1.0 — the script changes, draft.py stays.
      await writeFile(join(rfi, 'scripts', 'draft.py'), 'print("v1.1")\n');
      await writeFile(join(rfi, 'SKILL.md'), skillMd('1.1.0', '# RFI v1.1'));
      await commit('rfi 1.1.0');
      // An edit that keeps 1.1.0: the version's latest copy is this one.
      await writeFile(join(rfi, 'SKILL.md'), skillMd('1.1.0', '# RFI v1.1 (typo fixed)'));
      await commit('rfi 1.1.0 typo');
      // 1.4.0 — what is on disk now: the fixture body, build_xlsx.py, draft.py gone.
      await rm(join(rfi, 'scripts', 'draft.py'));
      await rm(join(rfi, 'scripts', 'übersicht.md'));
      await writeFile(join(rfi, 'scripts', 'build_xlsx.py'), 'print("xlsx")\n');
      await writeFile(join(rfi, 'SKILL.md'), RFI_SKILL);
      await commit('rfi 1.4.0');
    });

    test('serves the body, description and bundled files as they were at that version', async () => {
      const res = await versioned().getSkill('user@x.eu', 'rfi', undefined, { version: '1.0.0' });
      expect(res.ok && res.kind === 'skill').toBe(true);
      if (!res.ok || res.kind !== 'skill') return;
      expect(res.skill.version).toBe('1.0.0');
      expect(res.skill.description).toBe('First cut.');
      expect(res.skill.body).toBe('# RFI v1\n');
      expect(res.skill.files).toEqual(['Plugins/rfi/scripts/draft.py', 'Plugins/rfi/scripts/übersicht.md']);
      expect(res.skill.path).toBe('Plugins/rfi');
      const file = await versioned().getSkill('user@x.eu', 'rfi', 'scripts/übersicht.md', { version: '1.0.0' });
      expect(file.ok && file.kind === 'file' && file.file.content).toBe('v1\n');
    });

    test('a version declared by several commits answers with its most recent copy', async () => {
      const res = await versioned().getSkill('user@x.eu', 'rfi', undefined, { version: '1.1.0' });
      expect(res.ok && res.kind === 'skill' && res.skill.body).toBe('# RFI v1.1 (typo fixed)\n');
    });

    test('the current version, or no version, is served from disk', async () => {
      const now = await svc().getSkill('user@x.eu', 'rfi');
      // No history attached: were 1.4.0 looked up in git, this could not answer.
      expect(await svc().getSkill('user@x.eu', 'rfi', undefined, { version: '1.4.0' })).toEqual(now);
      expect(await svc().getSkill('user@x.eu', 'rfi', undefined, { version: '  ' })).toEqual(now);
    });

    test('a bundled file is read at that version, and one not there then is not found', async () => {
      const service = versioned();
      const file = await service.getSkill('user@x.eu', 'rfi', 'scripts/draft.py', { version: '1.0.0' });
      expect(file).toEqual({
        ok: true,
        kind: 'file',
        file: { name: 'rfi', file: 'scripts/draft.py', path: 'Plugins/rfi/scripts/draft.py', content: 'print("v1")\n' },
      });
      expect(await service.getSkill('user@x.eu', 'rfi', 'scripts/build_xlsx.py', { version: '1.0.0' })).toEqual({
        ok: false,
        error: 'not_found',
      });
      expect(await service.getSkill('user@x.eu', 'rfi', '../etc/passwd', { version: '1.0.0' })).toEqual({
        ok: false,
        error: 'invalid_file',
      });
    });

    test('a version never declared lists the ones that were, newest first', async () => {
      expect(await versioned().getSkill('user@x.eu', 'rfi', undefined, { version: '9.9.9' })).toEqual({
        ok: false,
        error: 'version_not_found',
        versions: ['1.4.0', '1.1.0', '1.0.0'],
      });
    });

    test('without a history source a version cannot be answered and lists nothing', async () => {
      expect(await svc().getSkill('user@x.eu', 'rfi', undefined, { version: '1.0.0' })).toEqual({
        ok: false,
        error: 'version_not_found',
        versions: [],
      });
    });

    test('history is gated on the caller reading the skill now', async () => {
      const denyRfi: IAccessControl = {
        canRead: async () => true,
        canReadBatch: async (_w: string, _e: string, paths: string[]) =>
          new Map(paths.map((p) => [p, !p.includes('/rfi/')])),
      } as unknown as IAccessControl;
      expect(await versioned(denyRfi).getSkill('user@x.eu', 'rfi', undefined, { version: '1.0.0' })).toEqual({
        ok: false,
        error: 'forbidden',
      });
    });

    test('an invalid newer revision refuses only itself: the older version asked for still ships', async () => {
      // A push from outside the write gate lands 2.0.0 with a description
      // above the limit. The copy a caller asks for is the copy judged:
      // 1.0.0 stays loadable by agents.
      await writeFile(
        join(repo, 'Plugins', 'rfi', 'SKILL.md'),
        skillMd('2.0.0', '# RFI v2', 'Q'.repeat(1025)),
      );
      await commit('rfi 2.0.0 (invalid description)');

      const old = await versioned().getSkill('user@x.eu', 'rfi', undefined, { version: '1.0.0', agentDelivery: true });
      expect(old.ok && old.kind === 'skill' && old.skill.version).toBe('1.0.0');
      // The live copy's diagnostics never travel onto the older copy: 1.0.0
      // is judged on its own bytes, and it has none to answer for.
      expect(old.ok && old.kind === 'skill' && old.skill.skillValidation).toBeUndefined();

      const broken = await versioned().getSkill('user@x.eu', 'rfi', undefined, { version: '2.0.0', agentDelivery: true });
      expect(broken).toMatchObject({ ok: false, error: 'skill_invalid' });
      if (!broken.ok && broken.error === 'skill_invalid') {
        expect(broken.skillValidation[0]).toMatchObject({ field: 'description', actual: '1025', maximum: 1024 });
      }
      // The live copy is invalid, so an unversioned agent load refuses too.
      expect(await versioned().getSkill('user@x.eu', 'rfi', undefined, { agentDelivery: true })).toMatchObject({
        ok: false,
        error: 'skill_invalid',
      });
    });
  });

  /**
   * Agent delivery is the trust boundary the agent tools read through: a
   * push from outside the write gate can land an invalid SKILL.md, so the
   * catalog judges every skill at scan time and the delivery surfaces
   * withhold one that fails. Inspection (no `agentDelivery`) keeps the skill
   * listed and loadable WITH its diagnostics: the repair path.
   */
  describe('agent delivery withholds invalid skills', () => {
    const user = 'user@x.eu';
    const skills = () => join(root, wsId, KB_DIR, 'Skills');

    beforeEach(async () => {
      // A description above the standard limit, as a push from outside the
      // write gate would land one.
      await mkdir(join(skills(), 'broken'), { recursive: true });
      await writeFile(
        join(skills(), 'broken', 'SKILL.md'),
        `---\nname: broken\ndescription: ${'B'.repeat(1087)}\n---\n\n# Broken\n`,
      );
      await mkdir(join(skills(), 'fine'), { recursive: true });
      await writeFile(join(skills(), 'fine', 'SKILL.md'), '---\nname: fine\ndescription: Fine.\n---\n\n# Fine\n');
    });

    test('inspection lists an invalid skill with its diagnostics; agent delivery omits it', async () => {
      const service = svc();
      const listed = (await service.listSkills(user)).find((s) => s.name === 'broken');
      expect(listed?.skillValidation?.map((d) => d.code)).toEqual(['description.length']);
      const agent = (await service.listSkills(user, { agentDelivery: true })).map((s) => s.name);
      expect(agent).toContain('fine');
      expect(agent).toContain('rfi');
      expect(agent).not.toContain('broken');
    });

    test('a direct load under agent delivery refuses with the diagnostics and never a body or file', async () => {
      const service = svc();
      const refused = await service.getSkill(user, 'broken', undefined, { agentDelivery: true });
      expect(refused).toMatchObject({ ok: false, error: 'skill_invalid' });
      if (!refused.ok && refused.error === 'skill_invalid') {
        expect(refused.skillValidation[0]).toMatchObject({ field: 'description', actual: '1087', maximum: 1024 });
      }
      // A bundled file is delivery too.
      expect(await service.getSkill(user, 'broken', 'SKILL.md', { agentDelivery: true })).toMatchObject({
        ok: false,
        error: 'skill_invalid',
      });
    });

    test('inspection still answers an invalid skill itself: the repair path', async () => {
      const res = await svc().getSkill(user, 'broken');
      expect(res.ok && res.kind === 'skill' && res.skill.body).toBe('# Broken\n');
    });

    test('authorization is judged before the refusal: a denied caller learns nothing', async () => {
      const deny: IAccessControl = {
        canRead: async () => true,
        canReadBatch: async (_w: string, _e: string, paths: string[]) =>
          new Map(paths.map((p) => [p, !p.includes('/broken/') && !p.includes('/fine/')])),
      } as unknown as IAccessControl;
      const service = svc(deny);
      expect(await service.getSkill(user, 'broken', undefined, { agentDelivery: true })).toEqual({
        ok: false,
        error: 'forbidden',
      });
      const agent = (await service.listSkills(user, { agentDelivery: true })).map((s) => s.name);
      expect(agent).not.toContain('broken');
      expect(agent).not.toContain('fine');
      expect(agent).toContain('rfi');
    });
  });

  /**
   * Reading a DRAFT branch: what an agent needs to try the skill it has just
   * written, with the answer saying plainly that nobody approved it.
   *
   * The draft starts as a copy of the released tree — which is what a clone of
   * a branch with no skill changes on it is — and each test changes it.
   */
  describe('reading a branch', () => {
    const DRAFT = 'juan/skill-deck';
    const draftWsId = workspaceIdForBranch(DRAFT);
    const user = 'user@x.eu';
    const draftKb = () => join(root, draftWsId, KB_DIR);
    const named = async (service = svc()) =>
      Object.fromEntries((await service.listSkills(user, { branch: DRAFT })).map((s) => [s.name, s]));

    const writeDeck = (body = '# Deck\n') =>
      mkdir(join(draftKb(), 'Plugins', 'make-deck'), { recursive: true }).then(() =>
        writeFile(join(draftKb(), 'Plugins', 'make-deck', 'SKILL.md'), `---\ndescription: Decks.\n---\n\n${body}`),
      );

    beforeEach(async () => {
      await cp(join(root, wsId), join(root, draftWsId), { recursive: true });
      clones.add(DRAFT);
    });

    test('a skill that exists only on the branch is listed as unmerged; the released ones are not marked', async () => {
      await writeDeck();
      const list = await named();
      expect(Object.keys(list).sort()).toEqual(['coding-guidelines', 'make-deck', 'rfi']);
      expect(list['make-deck']).toMatchObject({ unmerged: true, branch: DRAFT, description: 'Decks.' });
      // The skills the branch shares with the default branch are the released
      // ones, read through a draft's clone: nothing about them is unapproved.
      expect(list['rfi'].unmerged).toBeUndefined();
      expect(list['rfi'].branch).toBeUndefined();
      expect(list['coding-guidelines'].unmerged).toBeUndefined();
    });

    test('without a branch the draft-only skill is absent, and nothing carries a mark', async () => {
      await writeDeck();
      const list = await svc().listSkills(user);
      expect(list.map((s) => s.name)).toEqual(['coding-guidelines', 'rfi']);
      expect(list.some((s) => s.unmerged !== undefined || s.branch !== undefined)).toBe(false);
    });

    test('get_skill loads the draft-only skill, body starting with the unmerged line', async () => {
      await writeDeck();
      const res = await svc().getSkill(user, 'make-deck', undefined, { branch: DRAFT });
      expect(res.ok && res.kind === 'skill').toBe(true);
      if (!res.ok || res.kind !== 'skill') return;
      expect(res.skill.body.split('\n')[0]).toBe(
        `This skill is read from the unmerged branch "${DRAFT}" and is not approved.`,
      );
      expect(res.skill.body.split('\n')[0]).toBe(unmergedSkillNotice(DRAFT));
      expect(res.skill.body).toContain('# Deck');
      expect(res.skill).toMatchObject({ unmerged: true, branch: DRAFT, path: 'Plugins/make-deck' });
      // Without the branch there is no such skill at all.
      expect(await svc().getSkill(user, 'make-deck')).toEqual({ ok: false, error: 'not_found' });
    });

    test('a skill changed on the branch loads changed there and released without the branch', async () => {
      await writeFile(
        join(draftKb(), 'Plugins', 'rfi', 'SKILL.md'),
        RFI_SKILL.replace('You answer RFIs.', 'You answer RFIs, in three paragraphs.'),
      );
      const service = svc();
      const draft = await service.getSkill(user, 'rfi', undefined, { branch: DRAFT });
      expect(draft.ok && draft.kind === 'skill' && draft.skill.body).toContain('in three paragraphs');
      expect(draft.ok && draft.kind === 'skill' && draft.skill.body.split('\n')[0]).toBe(unmergedSkillNotice(DRAFT));
      expect(draft.ok && draft.kind === 'skill' && draft.skill.unmerged).toBe(true);
      expect((await named(service))['rfi']).toMatchObject({ unmerged: true, branch: DRAFT });

      const released = await service.getSkill(user, 'rfi');
      expect(released.ok && released.kind === 'skill' && released.skill.body).not.toContain('three paragraphs');
      expect(released.ok && released.kind === 'skill' && released.skill.body).not.toContain('unmerged');
      expect(released.ok && released.kind === 'skill' && released.skill.unmerged).toBeUndefined();
    });

    test('a skill unchanged on the branch carries no mark and no line — it is the released answer', async () => {
      const service = svc();
      expect(await service.getSkill(user, 'rfi', undefined, { branch: DRAFT })).toEqual(
        await service.getSkill(user, 'rfi'),
      );
      expect(await service.getSkill(user, 'rfi', 'scripts/build_xlsx.py', { branch: DRAFT })).toEqual(
        await service.getSkill(user, 'rfi', 'scripts/build_xlsx.py'),
      );
    });

    test('a bundled file changed on the branch makes the skill unmerged, and rides beside its content', async () => {
      // The SKILL.md is byte-identical: the difference is in the folder.
      await writeFile(join(draftKb(), 'Plugins', 'rfi', 'scripts', 'build_xlsx.py'), 'print("xlsx v2")\n');
      expect((await named())['rfi']).toMatchObject({ unmerged: true, branch: DRAFT });
      const file = await svc().getSkill(user, 'rfi', 'scripts/build_xlsx.py', { branch: DRAFT });
      expect(file).toEqual({
        ok: true,
        kind: 'file',
        file: {
          name: 'rfi',
          file: 'scripts/build_xlsx.py',
          path: 'Plugins/rfi/scripts/build_xlsx.py',
          // The notice never goes INSIDE a script.
          content: 'print("xlsx v2")\n',
          unmerged: true,
          branch: DRAFT,
        },
      });
    });

    test('an asset added on the branch is a difference too', async () => {
      await writeFile(join(draftKb(), 'Plugins', 'rfi', 'scripts', 'extra.py'), 'print("new")\n');
      expect((await named())['rfi']).toMatchObject({ unmerged: true, branch: DRAFT });
    });

    test('a skill deleted on the branch is absent there and still released without it', async () => {
      await rm(join(draftKb(), 'Plugins', 'rfi'), { recursive: true });
      const service = svc();
      expect(Object.keys(await named(service))).toEqual(['coding-guidelines']);
      expect(await service.getSkill(user, 'rfi', undefined, { branch: DRAFT })).toEqual({
        ok: false,
        error: 'not_found',
      });
      expect((await service.listSkills(user)).map((s) => s.name)).toContain('rfi');
    });

    test("access is judged on the branch, with that branch's rules", async () => {
      // The same caller, the same skill: readable on the default branch,
      // denied in the draft's own workspace.
      const perBranch: IAccessControl = {
        canRead: async () => true,
        canReadBatch: async (w: string, _e: string, paths: string[]) =>
          new Map(paths.map((p) => [p, !(w === draftWsId && p.includes('/rfi/'))])),
      } as unknown as IAccessControl;
      const service = svc(perBranch);
      expect(Object.keys(await named(service))).toEqual(['coding-guidelines']);
      // Not `forbidden`: a draft skill the caller may not read there is one
      // they must not learn exists.
      expect(await service.getSkill(user, 'rfi', undefined, { branch: DRAFT })).toEqual({
        ok: false,
        error: 'not_found',
      });
      expect(await service.getSkill(user, 'rfi', 'scripts/build_xlsx.py', { branch: DRAFT })).toEqual({
        ok: false,
        error: 'not_found',
      });
      // The released answer is untouched by the draft's rules.
      expect((await service.listSkills(user)).map((s) => s.name)).toContain('rfi');
      expect((await service.getSkill(user, 'rfi')).ok).toBe(true);
    });

    test('a branch that does not exist is a 404 naming it, as on the file tools', async () => {
      const service = svc();
      await expect(service.listSkills(user, { branch: 'juan/typo' })).rejects.toMatchObject({
        status: 404,
        kind: 'branch-not-found',
        branch: 'juan/typo',
        message: 'There is no branch named juan/typo.',
      });
      await expect(service.getSkill(user, 'rfi', undefined, { branch: 'juan/typo' })).rejects.toMatchObject({
        status: 404,
        kind: 'branch-not-found',
      });
    });

    test('naming the default branch answers exactly as naming nothing', async () => {
      await writeDeck();
      const service = svc();
      expect(await service.listSkills(user, { branch: DEFAULT_BRANCH })).toEqual(await service.listSkills(user));
      expect(await service.getSkill(user, 'rfi', undefined, { branch: DEFAULT_BRANCH })).toEqual(
        await service.getSkill(user, 'rfi'),
      );
    });

    test('a branch read is never cached: the next call sees what the agent just wrote', async () => {
      const service = svc();
      expect(Object.keys(await named(service))).not.toContain('make-deck');
      await writeDeck();
      // Same instance, no `invalidate()`: the released catalog is cached, a
      // draft is not.
      expect(Object.keys(await named(service))).toContain('make-deck');
    });

    // The `unmerged` verdict compares two folder digests, and the released
    // side of that comparison is memoized per cached catalog (it used to be
    // re-hashed once per skill per call). These two pin what the memo may and
    // may not do.
    test('the memo never makes a draft stale: an edit on the branch is seen on the next call', async () => {
      const service = svc();
      expect((await named(service))['rfi'].unmerged).toBeUndefined();
      await writeFile(join(draftKb(), 'Plugins', 'rfi', 'scripts', 'build_xlsx.py'), 'print("on the branch")\n');
      // Same instance, no `invalidate()`: the draft's digests are built per
      // call along with its catalog, so the agent's own last write shows.
      expect((await named(service))['rfi']).toMatchObject({ unmerged: true, branch: DRAFT });
    });

    test('the released digests live and die with the released catalog', async () => {
      const service = svc();
      expect((await named(service))['rfi'].unmerged).toBeUndefined();
      // An asset of the RELEASED copy changes. The catalog caches the file
      // list, not the contents, so this is visible to a digest the moment one
      // is taken — and the memo holds the pre-change one for the same TTL the
      // rest of the released answer is held for.
      await writeFile(join(root, wsId, KB_DIR, 'Plugins', 'rfi', 'scripts', 'build_xlsx.py'), 'print("released")\n');
      expect((await named(service))['rfi'].unmerged).toBeUndefined();
      service.invalidate();
      expect((await named(service))['rfi']).toMatchObject({ unmerged: true, branch: DRAFT });
    });

    test('the global set (no caller) can be read from a branch too', async () => {
      await writeDeck();
      const list = await svc().listSkills(undefined, { branch: DRAFT });
      expect(list.find((s) => s.name === 'make-deck')).toMatchObject({ unmerged: true, branch: DRAFT });
    });
  });
});
