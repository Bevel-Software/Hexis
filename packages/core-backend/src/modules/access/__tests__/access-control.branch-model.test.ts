import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { realDisk } from '../../../__tests__/real-disk.js';
import { MemorySignalHub } from '../../../__tests__/memory-signal-hub.js';
import type { IGitRunner } from '../../../shared/git.contract.js';
import { NodeGitRunner } from '../../version-control/index.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { ISignal } from '../../../contracts/state/index.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import type { RolesGroups } from '../../roles-groups/index.js';
import { AccessControlService } from '../access-control.service.js';

/**
 * One live model for each branch, changed only where a reported write
 * changed something (ticket hx-access-follows-each-write). Everything here
 * goes through the service's public interface, with the file system, the git
 * runner and the signal injected or watched from outside:
 *
 * - a LISTING is a walk of the branch through the injected tree walker;
 * - a GIT PROCESS is a call of the injected runner;
 * - a READ is a `readFile` of a file in the checkout (rule files are read
 *   whole; a file's own entries are read by its start, through `open`).
 */

const execFileAsync = promisify(execFile);
const KB = 'knowledge-base';
const WS = 'ws';
const ADMIN = 'admin@x.io';
const ANN = 'ann@x.io';
const BOB = 'bob@x.io';
const OUT = 'out@x.io';
const USERS = [ADMIN, ANN, BOB, OUT];

const ROLES = { Admin: [ADMIN], Sales: [ANN] };
const rules = (body: string) => `---\nread:\n  - Admin\n---\n${body}`;

let root: string;
let repo: string;
/** The deployment's roles and groups: every service of a test reads these. */
let rolesGroups: RolesGroups;

/** Make the members of each named role, or group, exactly these; one is made when it is not there. */
async function setMembers(kind: 'roles' | 'groups', sets: Record<string, string[]>): Promise<void> {
  await rolesGroups.edit({ id: null }, (draft) => {
    for (const [name, members] of Object.entries(sets)) {
      if (kind === 'roles') {
        const role = draft.roles.find((r) => r.name === name);
        if (role) role.members = [...members];
        else draft.roles.push({ name, members: [...members], groups: [] });
      } else {
        const group = draft.groups.find((g) => g.name === name);
        if (group) group.members = [...members];
        else draft.groups.push({ name, members: [...members], synced: false });
      }
    }
  });
}

async function put(rel: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
  await fs.writeFile(path.join(repo, rel), text);
}
async function remove(rel: string): Promise<void> {
  await fs.rm(path.join(repo, rel), { recursive: true, force: true });
}
async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repo,
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.io', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.io', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull },
  });
  return stdout.trim();
}
async function commitAll(message: string): Promise<string> {
  await git(['add', '-A']);
  await git(['commit', '-qm', message, '--allow-empty']);
  return git(['rev-parse', 'HEAD']);
}

/** The git runner the service is given, counting each process it would start. */
class CountingGit {
  calls: string[][] = [];
  private readonly real = new NodeGitRunner();
  /** Answers instead of git for a `diff`, when set: the paths between two heads. */
  diffAnswer: string[] | null = null;
  readonly runner: IGitRunner = {
    defaultTimeoutMs: this.real.defaultTimeoutMs,
    run: (async (cwd: string, args: string[], opts?: never) => {
      this.calls.push(args);
      if (this.diffAnswer && args[0] === 'diff') return { stdout: this.diffAnswer.join('\0'), stderr: '' };
      return this.real.run(cwd, args, opts);
    }) as IGitRunner['run'],
  };
}

interface Built {
  svc: AccessControlService;
  git: CountingGit;
  /** Walks of the branch (full builds), through the injected walker. */
  walks: () => number;
}

function service(opts: { signal?: ISignal; workspacePath?: (id: string) => string } = {}): Built {
  const disk = realDisk();
  const walk = vi.spyOn(disk, 'walkKb');
  const counting = new CountingGit();
  const workspaces = {
    getWorkspacePath: async (id: string) => opts.workspacePath?.(id) ?? path.join(root, id),
    ensureRemotesFetched: async () => undefined,
  } as unknown as WorkspaceService;
  const svc = new AccessControlService(workspaces, KB, disk, rolesGroups, [], counting.runner, undefined, {}, undefined, undefined, opts.signal);
  return { svc, git: counting, walks: () => walk.mock.calls.length };
}

/** The files of the checkout read whole from now on, repo-relative. */
function watchReads(): { reads: () => string[] } {
  const realRead = fs.readFile.bind(fs);
  const seen: string[] = [];
  vi.spyOn(fs, 'readFile').mockImplementation((async (file: Parameters<typeof fs.readFile>[0], ...rest: unknown[]) => {
    const p = String(file);
    if (p.startsWith(`${repo}${path.sep}`)) seen.push(path.relative(repo, p).split(path.sep).join('/'));
    return (realRead as (...a: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFile);
  return { reads: () => [...seen] };
}

/** Every answer the service gives about `paths`, as one comparable value. */
async function answers(svc: AccessControlService, paths: string[], folders: string[]): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const user of USERS) {
    out[`${user} read batch`] = Object.fromEntries(await svc.canReadBatch(WS, user, paths));
    out[`${user} write batch`] = Object.fromEntries(await svc.canWriteBatch(WS, user, paths));
    for (const p of paths.slice(0, 6)) {
      out[`${user} read ${p}`] = await svc.canRead(WS, user, p);
      out[`${user} write ${p}`] = await svc.canWrite(WS, user, p);
    }
  }
  for (const p of [...paths.slice(0, 6), ...folders]) {
    const readers = await svc.eligibleReaders(WS, p);
    out[`readers ${p}`] = { restricted: readers.restricted, roles: readers.roles, users: readers.users };
    const writers = await svc.eligibleWriters(WS, p);
    out[`writers ${p}`] = { roles: writers.roles, users: writers.users };
  }
  out['plugin members'] = await svc.groupsOfUser(ANN);
  // The gates at the branch's present state: the write gate (`HEAD`) and the approval gates of a
  // change request into it (`origin/<branch>`, asked of another workspace), when the ref is there.
  for (const [asker, ref] of [[WS, 'HEAD'], ['ws-source', `origin/${WS}`]] as const) {
    for (const user of USERS) {
      const gate = await svc.canWriteBatchAtRef(asker, ref, user, paths);
      out[`${user} gate ${ref}`] = gate && Object.fromEntries(gate);
    }
    const holders = await svc.eligibleWritersForPathsAtRef(asker, ref, paths);
    out[`approvers ${ref}`] =
      holders && Object.fromEntries([...holders].map(([p, h]) => [p, { roles: h.roles, users: h.users, emails: [...h.emails].sort() }]));
  }
  return out;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-branch-model-'));
  repo = path.join(root, WS, KB);
  await fs.mkdir(repo, { recursive: true });
  rolesGroups = await rolesGroupsOf({ roles: ROLES });
  await put('access.md', rules('read:\n  - everyone\nwrite:\n  - Sales\n'));
  await put('Sales/access.md', rules('read:\n  - Sales\n  - deny everyone\nwrite:\n  - Sales\n'));
  await put('Sales/Plan.md', '# plan\n');
  await put('Open/Doc.md', '# doc\n');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.chmod(path.join(repo, 'Sales', 'access.md'), 0o644).catch(() => undefined);
  await fs.rm(root, { recursive: true, force: true });
});

describe('AccessControlService: one live model for each branch', () => {
  it('lists nothing and starts no git for an ordinary write on 20,000 files, nor for the read check after it', async () => {
    for (let d = 0; d < 100; d++) {
      await fs.mkdir(path.join(repo, 'Bulk', `d${d}`), { recursive: true });
      await Promise.all(Array.from({ length: 200 }, (_, i) => fs.writeFile(path.join(repo, 'Bulk', `d${d}`, `p${i}.md`), '# page\n')));
    }
    const { svc, git, walks } = service();
    expect(await svc.canRead(WS, OUT, 'Bulk/d1/p1.md')).toBe(true);
    expect(walks()).toBe(1);
    const gitBefore = git.calls.length;
    const { reads } = watchReads();

    await put('Bulk/d7/p7.md', '# changed\n');
    svc.filesChanged(WS, ['Bulk/d7/p7.md']);
    expect(await svc.canRead(WS, OUT, 'Bulk/d7/p7.md')).toBe(true);
    expect(await svc.canWrite(WS, ANN, 'Bulk/d7/p7.md')).toBe(true);
    expect(Object.fromEntries(await svc.canReadBatch(WS, OUT, ['Bulk/d7/p7.md', 'Sales/Plan.md']))).toEqual({
      'Bulk/d7/p7.md': true,
      'Sales/Plan.md': false,
    });

    expect(walks()).toBe(1);
    expect(git.calls.length).toBe(gitBefore);
    // No rule file read again; the asked files are read by their start alone.
    expect(reads()).toEqual([]);
  }, 120_000);

  it('reads only a saved access.md, and follows it at once', async () => {
    const { svc, walks } = service();
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(false);
    const { reads } = watchReads();

    await put('Sales/access.md', rules('read:\n  - everyone\nwrite:\n  - Sales\n'));
    svc.filesChanged(WS, ['Sales/access.md']);
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
    expect(reads()).toEqual(['Sales/access.md']);
    expect(walks()).toBe(1);
  });

  it('reads no file for a changed role or group, only a changed plugin manifest or rule file, and derives the rules from what it holds', async () => {
    await put('Plugins/Tools/plugin.json', '{"name":"tools"}');
    await put('Plugins/Tools/access.md', rules('read:\n  - Sales\n'));
    await put('ForTools/access.md', rules('read:\n  - plugin/tools/read\n  - deny everyone\n'));
    await put('ForTools/Page.md', '# for tools\n');
    const { svc, walks } = service();
    expect(await svc.canRead(WS, BOB, 'Sales/Plan.md')).toBe(false);
    expect(await svc.canRead(WS, BOB, 'ForTools/Page.md')).toBe(false);

    const { reads } = watchReads();
    // A role gains a member: nothing is told to the service, and nothing is read.
    await setMembers('roles', { Sales: [ANN, BOB] });
    expect(await svc.canRead(WS, BOB, 'Sales/Plan.md')).toBe(true);
    expect(await svc.canRead(WS, BOB, 'ForTools/Page.md')).toBe(true);
    expect(reads()).toEqual([]);

    await setMembers('groups', { Partners: [OUT] });
    await put('Sales/access.md', rules('read:\n  - Sales\n  - Partners\n  - deny everyone\n'));
    svc.filesChanged(WS, ['Sales/access.md']);
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
    expect(reads()).toEqual(['Sales/access.md']);

    await remove('Plugins/Tools/plugin.json');
    svc.filesChanged(WS, ['Plugins/Tools/plugin.json']);
    expect(await svc.canRead(WS, ANN, 'ForTools/Page.md')).toBe(false);
    expect(walks()).toBe(1);
  });

  it('builds once for 1,000 ordinary writes and 1,000 head moves that change no rule file', async () => {
    const { svc, git, walks } = service();
    expect(await svc.canRead(WS, OUT, 'Open/Doc.md')).toBe(true);
    for (let i = 0; i < 1000; i++) {
      svc.filesChanged(WS, [`Open/Note-${i}.md`]);
      expect(await svc.canRead(WS, OUT, 'Open/Doc.md')).toBe(true);
    }
    git.diffAnswer = ['Open/Doc.md', 'Open/Other.md'];
    for (let i = 0; i < 1000; i++) {
      svc.headMoved(WS, `${i}`.padStart(40, 'a'), `${i + 1}`.padStart(40, 'a'));
      expect(await svc.canRead(WS, OUT, 'Open/Doc.md')).toBe(true);
    }
    expect(walks()).toBe(1);
    expect(git.calls.filter((c) => c[0] === 'diff')).toHaveLength(1000);
  });

  it('applies a moved head from the paths git names between the two heads, and builds once for an unknown head', async () => {
    await git(['init', '-q', '-b', 'main']);
    const first = await commitAll('first');
    const { svc, walks } = service();
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(false);

    await put('Sales/access.md', rules('read:\n  - everyone\n'));
    const second = await commitAll('open sales');
    svc.headMoved(WS, first, second);
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
    expect(walks()).toBe(1);

    await put('Sales/access.md', rules('read:\n  - Sales\n  - deny everyone\n'));
    const third = await commitAll('close sales');
    svc.headMoved(WS, 'f'.repeat(40), third);
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(false);
    expect(walks()).toBe(2);
  });

  it('answers as a service built fresh over the same files, after every step of seeded sequences', async () => {
    const PAGES = ['Open/Doc.md', 'Sales/Plan.md', 'Sales/Deep/Note.md', 'Team/Page.md', 'ForTools/Page.md', 'Loose.md'];
    const FOLDERS = ['Sales', 'Sales/Deep', 'Team', 'ForTools', 'Plugins/Tools'];
    const RULE_TEXTS = [
      rules('read:\n  - everyone\n'),
      rules('read:\n  - Sales\n  - deny everyone\nwrite:\n  - Sales\n'),
      rules(`read:\n  - Bob <${BOB}>\n  - Partners\n  - deny Ann <${ANN}>\n`),
      rules('read:\n  - plugin/tools/read\nwrite:\n  - Admin\n'),
      'not: [valid',
    ];
    const OWN = ['# plain\n', `---\nread:\n  - Out <${OUT}>\n---\n# mine\n`, '---\nread:\n  - deny everyone\n---\n# closed\n'];
    const SALES = [[ANN], [ANN, BOB], [OUT]];
    const PARTNERS = [[OUT], [ANN, BOB]];

    for (const seed of [1, 2, 3]) {
      let state = seed;
      const rand = (n: number) => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state % n;
      };
      const pick = <T,>(xs: readonly T[]): T => xs[rand(xs.length)]!;
      await remove('.');
      await fs.mkdir(repo, { recursive: true });
      rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN], Sales: pick(SALES) } });
      await put('access.md', rules('read:\n  - everyone\nwrite:\n  - Sales\n'));
      for (const p of PAGES) await put(p, pick(OWN));
      await put('Plugins/Tools/plugin.json', '{"name":"tools"}');
      await put('Plugins/Tools/access.md', rules('read:\n  - Sales\n'));
      await git(['init', '-q', '-b', 'main']);
      let head = await commitAll('start');
      await git(['update-ref', `refs/remotes/origin/${WS}`, head]);
      const { svc } = service({ workspacePath: () => path.join(root, WS) });
      await svc.canRead(WS, OUT, 'Open/Doc.md');

      for (let step = 0; step < 25; step++) {
        const changed: string[] = [];
        const kind = rand(8);
        if (kind === 0) {
          const p = pick(PAGES);
          await put(p, pick(OWN));
          changed.push(p);
        } else if (kind === 1) {
          const p = `${pick(FOLDERS)}/access.md`;
          await put(p, pick(RULE_TEXTS));
          changed.push(p);
        } else if (kind === 2) {
          const p = `${pick(FOLDERS)}/access.md`;
          await remove(p);
          changed.push(p);
        } else if (kind === 3) {
          // A role or a group changes: no file does, and the service is told nothing.
          await setMembers('roles', { Sales: pick(SALES) });
        } else if (kind === 4) {
          await setMembers('groups', { Partners: pick(PARTNERS) });
        } else if (kind === 5) {
          // A folder moved: its rules go with it, and the folder it left is answered by the rules above.
          const from = pick(['Sales/Deep', 'Team']);
          const to = from === 'Team' ? 'Moved/Team' : 'Moved/Deep';
          await remove(to);
          await fs.mkdir(path.dirname(path.join(repo, to)), { recursive: true });
          await fs.rename(path.join(repo, from), path.join(repo, to)).catch(() => undefined);
          changed.push(from, to, `${to}/access.md`);
          await put(`${from}/${path.posix.basename(pick(PAGES))}`, pick(OWN));
          changed.push(`${from}/${path.posix.basename(pick(PAGES))}`);
        } else if (kind === 6) {
          await put('Plugins/Tools/plugin.json', pick(['{"name":"tools"}', '{"name":"other"}', 'not json']));
          changed.push('Plugins/Tools/plugin.json');
        } else {
          // A head move: committed elsewhere, applied from the paths between the two heads.
          const p = pick(['Team/access.md', 'Sales/access.md']);
          await put(p, pick(RULE_TEXTS));
          const next = await commitAll(`step ${step}`);
          svc.headMoved(WS, head, next);
          head = next;
        }
        svc.filesChanged(WS, changed);
        const fresh = service({ workspacePath: () => path.join(root, WS) }).svc;
        const paths = [...PAGES, 'Moved/Team/Page.md', 'Moved/Deep/Note.md'];
        const live = await answers(svc, paths, FOLDERS).catch((err: unknown) => ({ failed: String(err) }));
        const built = await answers(fresh, paths, FOLDERS).catch((err: unknown) => ({ failed: String(err) }));
        expect(live, `seed ${seed}, step ${step}, kind ${kind}`).toEqual(built);
      }
      await remove('.git');
    }
  }, 120_000);

  it('judges a self-granting save on the rules as they were, and applies a grant or a revoke to the next write', async () => {
    const { svc } = service();
    // Bob may not write Sales' rules, so a save granting himself is refused on the rules as they are.
    expect(await svc.canWrite(WS, BOB, 'Sales/access.md')).toBe(false);
    expect(await svc.canWrite(WS, BOB, 'Sales/Plan.md')).toBe(false);

    // The owner grants him: his next write is allowed, before any commit.
    await put('Sales/access.md', rules(`read:\n  - Sales\n  - Bob <${BOB}>\n  - deny everyone\nwrite:\n  - Sales\n  - Bob <${BOB}>\n`));
    svc.filesChanged(WS, ['Sales/access.md']);
    expect(await svc.canWrite(WS, BOB, 'Sales/Plan.md')).toBe(true);
    expect((await svc.explainAccess(WS, BOB, 'file', 'Sales/Plan.md')).write.allowed).toBe(true);
    expect((await svc.eligibleWriters(WS, 'Sales/Plan.md')).users.map((u) => u.email)).toContain(BOB);

    // And revokes Sales: Ann's next write is refused, and both surfaces agree on their first call.
    await put('Sales/access.md', rules(`read:\n  - Sales\n  - Bob <${BOB}>\n  - deny everyone\nwrite:\n  - Bob <${BOB}>\n`));
    svc.filesChanged(WS, ['Sales/access.md']);
    expect(await svc.canWrite(WS, ANN, 'Sales/Plan.md')).toBe(false);
    expect((await svc.explainAccess(WS, ANN, 'file', 'Sales/Plan.md')).write.allowed).toBe(false);
    expect((await svc.eligibleWriters(WS, 'Sales/Plan.md')).roles).not.toContain('Sales');
  });

  it('holds one model for a draft branch whichever spelling of its id asks, so a grant creating a folder rule applies at once', async () => {
    // A route's `:id` arrives decoded (`alice/x`); the agent tools ask with
    // `workspaceIdForBranch` (`alice%2Fx`). Both name the one checkout.
    const decoded = 'alice/x';
    const encoded = 'alice%2Fx';
    const { svc, walks } = service({ workspacePath: () => path.join(root, WS) });
    await put('Fresh/Note.md', '# note\n');
    // Both spellings asked before the grant, as the dialog and the tools are in a running server.
    expect(await svc.canWrite(decoded, BOB, 'Fresh/Note.md')).toBe(false);
    expect(await svc.canRead(encoded, BOB, 'Fresh/Note.md')).toBe(true);
    expect(await svc.canWrite(encoded, BOB, 'Fresh/Note.md')).toBe(false);

    // The dialog's grant creates the folder's first access.md and reports it under the decoded id.
    await put('Fresh/access.md', rules(`read:\n  - everyone\nwrite:\n  - Bob <${BOB}>\n`));
    svc.filesChanged(decoded, ['Fresh/access.md']);
    expect((await svc.eligibleWriters(decoded, 'Fresh/Note.md')).users.map((u) => u.email)).toContain(BOB);
    // The tools' first call agrees, with no commit and no second build.
    expect(await svc.canWrite(encoded, BOB, 'Fresh/Note.md')).toBe(true);
    expect(await svc.canWrite(encoded, BOB, 'Fresh/New.md')).toBe(true);
    expect(walks()).toBe(1);

    // A revoke reported under the encoded id refuses the next write asked under the decoded one.
    await put('Fresh/access.md', rules('read:\n  - everyone\n'));
    svc.filesChanged(encoded, ['Fresh/access.md']);
    expect(await svc.canWrite(decoded, BOB, 'Fresh/Note.md')).toBe(false);
    expect((await svc.eligibleWriters(encoded, 'Fresh/Note.md')).users.map((u) => u.email)).not.toContain(BOB);
    expect(walks()).toBe(1);
  });

  it('applies a write whose bytes are taken back like any other change', async () => {
    const { svc } = service();
    await put('Sales/access.md', rules('read:\n  - everyone\n'));
    svc.filesChanged(WS, ['Sales/access.md']);
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
    await put('Sales/access.md', rules('read:\n  - Sales\n  - deny everyone\nwrite:\n  - Sales\n'));
    svc.filesChanged(WS, ['Sales/access.md']);
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(false);
  });

  it('drops the model when an update cannot be completed, and never answers from part of one', async () => {
    const { svc, walks } = service();
    expect(await svc.canRead(WS, OUT, 'Open/Doc.md')).toBe(true);
    await put('Sales/access.md', rules('read:\n  - everyone\n'));
    await fs.chmod(path.join(repo, 'Sales', 'access.md'), 0o000);
    svc.filesChanged(WS, ['Sales/access.md']);
    await expect(svc.canRead(WS, OUT, 'Sales/Plan.md')).rejects.toThrow();
    // The next question builds in full, and fails as a full build fails while the file cannot be read.
    await expect(svc.canRead(WS, OUT, 'Sales/Plan.md')).rejects.toThrow();
    expect(walks()).toBe(2);
    await fs.chmod(path.join(repo, 'Sales', 'access.md'), 0o644);
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
    expect(walks()).toBe(3);
  });

  it('answers a request from one state when a restriction moves from the file itself to its folder rule meanwhile', async () => {
    const { svc } = service();
    // The folder is open and the file restricts itself.
    await put('Sales/access.md', rules('read:\n  - everyone\n'));
    await put('Sales/Moved.md', '---\nread:\n  - Sales\n  - deny everyone\n---\n# moved\n');
    for (const ask of ['batch', 'single'] as const) {
      await put('Sales/access.md', rules('read:\n  - everyone\n'));
      await put('Sales/Moved.md', '---\nread:\n  - Sales\n  - deny everyone\n---\n# moved\n');
      svc.filesChanged(WS, ['Sales/access.md', 'Sales/Moved.md']);
      expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);

      // Hold the request at its read of the file, after it took the rules.
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let reached!: () => void;
      const atRead = new Promise<void>((r) => (reached = r));
      const realOpen = fs.open.bind(fs);
      vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        reached();
        await held;
        return realOpen(...args);
      });
      const answer =
        ask === 'batch'
          ? svc.canReadBatch(WS, OUT, ['Sales/Moved.md']).then((m) => m.get('Sales/Moved.md'))
          : svc.canRead(WS, OUT, 'Sales/Moved.md');
      await atRead;
      // The restriction moves to the folder. The rules of before (an open
      // folder) with the file of after (no entry of its own) hold it nowhere.
      await put('Sales/access.md', rules('read:\n  - Sales\n  - deny everyone\n'));
      await put('Sales/Moved.md', '# moved\n');
      svc.filesChanged(WS, ['Sales/access.md', 'Sales/Moved.md']);
      release();
      expect(await answer).toBe(false);
      vi.restoreAllMocks();
    }
  });

  it('answers a request wholly from the rules as they are when it ends, when an update lands meanwhile', async () => {
    const { svc } = service();
    const paths = ['Sales/Plan.md', 'Open/Doc.md'];
    expect(Object.fromEntries(await svc.canReadBatch(WS, OUT, paths))).toEqual({ 'Sales/Plan.md': false, 'Open/Doc.md': true });

    // Hold the batch at its first read of a file, after it took the rules.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const atRead = new Promise<void>((r) => (reached = r));
    const realOpen = fs.open.bind(fs);
    vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      reached();
      await held;
      return realOpen(...args);
    });
    // Files no batch has read yet, so this one opens them.
    await put('Sales/Fresh.md', '# fresh\n');
    await put('Open/Fresh.md', '# fresh\n');
    const batch = svc.canReadBatch(WS, OUT, ['Sales/Fresh.md', 'Open/Fresh.md']);
    await atRead;
    await put('Sales/access.md', rules('read:\n  - everyone\n'));
    svc.filesChanged(WS, ['Sales/access.md']);
    release();
    // One state for both paths: the rules the save left, not a mix with those the batch first took.
    expect(Object.fromEntries(await batch)).toEqual({ 'Sales/Fresh.md': true, 'Open/Fresh.md': true });
    vi.restoreAllMocks();
    expect(await svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
  });

  it('with two server-workers, applies a write reported on one from its paths on the other, and builds again after missed reports', async () => {
    const hub = new MemorySignalHub();
    const a = service({ signal: hub.join('a') });
    const b = service({ signal: hub.join('b') });
    expect(await a.svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(false);
    expect(await b.svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(false);

    await put('Sales/access.md', rules('read:\n  - everyone\n'));
    a.svc.filesChanged(WS, ['Sales/access.md']);
    await hub.settled();
    expect(await b.svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
    expect(b.walks()).toBe(1);

    hub.gapAll();
    await hub.settled();
    expect(await b.svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
    expect(b.walks()).toBe(2);

    // A model dropped on one is dropped on the other, by the call a listener there makes.
    const droppedOnB = vi.spyOn(b.svc, 'invalidateLocal');
    a.svc.invalidate(WS);
    await hub.settled();
    expect(droppedOnB).toHaveBeenCalledWith(WS);
    expect(await b.svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(true);
    expect(b.walks()).toBe(3);

    // Every model dropped on one (the startup phase ran there, and reported nothing of what it
    // changed) is dropped on the other: a rule changed on disk meanwhile is in force on both.
    await put('Sales/access.md', rules('read:\n  - Sales\n  - deny everyone\n'));
    a.svc.invalidateAll();
    await hub.settled();
    expect(await a.svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(false);
    expect(await b.svc.canRead(WS, OUT, 'Sales/Plan.md')).toBe(false);
    expect(b.walks()).toBe(4);
  });

  it('answers the approval gates at origin/<target> from the target branch model, a grant or a revoke at once', async () => {
    await git(['init', '-q', '-b', 'main']);
    const first = await commitAll('first');
    await git(['update-ref', 'refs/remotes/origin/main', first]);
    // Every workspace is this one checkout: a change request from `feature` into `main`.
    const { svc, git: runner, walks } = service({ workspacePath: () => path.join(root, WS) });
    const approvers = async () => {
      const holders = await svc.eligibleWritersForPathsAtRef('feature', 'origin/main', ['Sales/Plan.md']);
      return holders?.get('Sales/Plan.md')?.roles;
    };
    expect(await svc.canWriteAtRef('feature', 'origin/main', ANN, 'Sales/Plan.md')).toBe(true);
    expect(await approvers()).toContain('Sales');
    const gitBefore = runner.calls.length;

    // Sales loses write on the target, saved and not committed: the gates follow at once.
    await put('Sales/access.md', rules(`read:\n  - Sales\n  - deny everyone\nwrite:\n  - Bob <${BOB}>\n`));
    svc.filesChanged('main', ['Sales/access.md']);
    expect(await svc.canWriteAtRef('feature', 'origin/main', ANN, 'Sales/Plan.md')).toBe(false);
    expect(Object.fromEntries((await svc.canWriteBatchAtRef('feature', 'origin/main', BOB, ['Sales/Plan.md']))!)).toEqual({
      'Sales/Plan.md': true,
    });
    expect(await approvers()).not.toContain('Sales');
    // The same answer the branch's own write gate and its reads give.
    expect(await svc.canWriteAtRef('main', 'HEAD', ANN, 'Sales/Plan.md')).toBe(false);
    expect(await svc.canWrite('main', ANN, 'Sales/Plan.md')).toBe(false);
    // Resolved from the ref files and the model held: no listing again, and no git process.
    expect(walks()).toBe(1);
    expect(runner.calls.length).toBe(gitBefore);

    // One rule whoever asks: the branch's own workspace gets the same answer at origin/<branch>.
    expect(await svc.canWriteAtRef('main', 'origin/main', ANN, 'Sales/Plan.md')).toBe(false);
    // What is PUBLISHED is asked by its commit (the push gate does), and a rule change not pushed yet is not in it.
    expect(await svc.canWriteAtRef('main', first, ANN, 'Sales/Plan.md')).toBe(true);
    expect(await svc.canWriteAtRef('main', first, BOB, 'Sales/Plan.md')).toBe(false);

    // A ref that names no branch here answers null as it always has, and a commit is answered at that commit.
    expect(await svc.canWriteAtRef('feature', 'origin/no-such-branch', ANN, 'Sales/Plan.md')).toBeNull();
    expect(await svc.canWriteAtRef('feature', first, ANN, 'Sales/Plan.md')).toBe(true);
  });

  it('holds at most 256 branch models, dropping the least recently asked first', async () => {
    const { svc, walks } = service({ workspacePath: () => path.join(root, WS) });
    for (let i = 0; i <= 256; i++) await svc.canRead(`ws-${i}`, OUT, 'Open/Doc.md');
    expect(walks()).toBe(257);
    await svc.canRead('ws-256', OUT, 'Open/Doc.md');
    expect(walks()).toBe(257);
    await svc.canRead('ws-0', OUT, 'Open/Doc.md');
    expect(walks()).toBe(258);
  });
});
