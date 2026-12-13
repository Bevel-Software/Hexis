import { describe, it, expect, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import type { AuthUser } from '@bevel-software/platform-shared';
import type { GitService } from '../git/git.service.js';
import type { PullRequestService } from '../git/pull-request.service.js';
import type { IChangeRequestReviewService } from '../change-request-review/change-request-review.interface.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import type { FileLockService } from '../file-lock.service.js';
import type { PendingCommitsService } from '../pending-commits.service.js';
import { VersionControlEventBus } from '../event-bus.js';
import { VersionControlService } from '../version-control.service.js';
import type { Database } from '../../database/index.js';
import { AccessDeniedError } from '../../access-model/index.js';
import type { ChangeReadVerdict, IChangeReadGate } from '../../access-model/index.js';

/**
 * The read-before-write gate sits in `acquireLock` next to the write gate:
 * every non-coordination acquire asks it, on every branch, and a refusal
 * means no lock. The gate's own verdicts are tested in
 * `change-read-gate.test.ts`; here the question is WHEN it is asked and what
 * its answer does.
 */

const USER: AuthUser = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };
const KB = 'knowledge-base';
// One of the branches the backend test config marks protected.
const PROTECTED = 'target-company-state';
const DRAFT = 'alice/propose-plan';
const WS = 'ws-1';

function gateThat(verdict: ChangeReadVerdict) {
  const judge = vi.fn(async () => verdict);
  const assertMayChange = vi.fn(async (workspaceId: string, email: string, wsPath: string, kind: 'file' | 'dir') => {
    const v = await judge(workspaceId, email, wsPath, kind);
    if (v.allowed) return;
    throw new AccessDeniedError({ path: wsPath, eligibleRoles: [], eligibleUsers: [], unreadable: v.unreadable });
  });
  const gate: IChangeReadGate = { judge, assertMayChange };
  return { gate, assertMayChange, judge };
}

function makeService(opts: {
  gate?: IChangeReadGate;
  writable?: boolean;
}) {
  const acquire = vi.fn(async () => ({ acquired: true, lock: {} as never }));
  const accessControl = {
    canWrite: vi.fn(async () => opts.writable ?? true),
    eligibleWriters: vi.fn(async () => ({ roles: [], users: [] })),
  } as unknown as IAccessControl;
  const svc = new VersionControlService(
    {} as unknown as Database,
    {} as GitService,
    {} as PullRequestService,
    {} as IChangeRequestReviewService,
    {} as WorkspaceService,
    accessControl,
    { acquire, get: vi.fn(async () => null) } as unknown as FileLockService,
    {} as PendingCommitsService,
    testKbContext({ kbDirName: KB }),
    opts.gate ?? gateThat({ allowed: true, via: 'readable' }).gate,
    new VersionControlEventBus(),
  );
  return { svc, acquire, accessControl };
}

describe('VersionControlService cannot exist without the gate', () => {
  it('refuses construction when none is given, whatever the compiler was told', () => {
    expect(
      () =>
        new VersionControlService(
          {} as unknown as Database,
          {} as GitService,
          {} as PullRequestService,
          {} as IChangeRequestReviewService,
          {} as WorkspaceService,
          {} as IAccessControl,
          {} as FileLockService,
          {} as PendingCommitsService,
          testKbContext({ kbDirName: KB }),
          undefined as unknown as IChangeReadGate,
        ),
    ).toThrow(/requires a read-before-write gate/);
  });
});

describe('acquireLock asks the read-before-write gate', () => {
  const PATH = `${KB}/KnowledgeBase/Sealed/brief.pdf`;

  it('on a DRAFT branch, where no write gate runs: a refusal means no lock', async () => {
    const { gate, assertMayChange } = gateThat({ allowed: false, unreadable: 'KnowledgeBase/Sealed/brief.pdf' });
    const { svc, acquire, accessControl } = makeService({ gate });

    await expect(svc.acquireLock(WS, DRAFT, PATH, USER)).rejects.toMatchObject({
      status: 403,
      access: { path: PATH, unreadable: 'KnowledgeBase/Sealed/brief.pdf', eligibleRoles: [], eligibleUsers: [] },
    });
    expect(assertMayChange).toHaveBeenCalledWith(WS, USER.email, PATH, 'file');
    expect(acquire).not.toHaveBeenCalled();
    // The write gate is still protected-branch only.
    expect(accessControl.canWrite).not.toHaveBeenCalled();
  });

  it('on a draft branch an allowed change takes the lock as before', async () => {
    const { gate } = gateThat({ allowed: true, via: 'readable' });
    const { svc, acquire } = makeService({ gate });

    const result = await svc.acquireLock(WS, DRAFT, PATH, USER);
    expect(result.acquired).toBe(true);
    expect(acquire).toHaveBeenCalledOnce();
  });

  it('on a PROTECTED branch, after the write gate: a write grant without read is refused', async () => {
    const { gate, assertMayChange } = gateThat({ allowed: false, unreadable: 'KnowledgeBase/Sealed/brief.pdf' });
    const { svc, acquire, accessControl } = makeService({ gate, writable: true });

    await expect(svc.acquireLock(WS, PROTECTED, PATH, USER)).rejects.toMatchObject({
      status: 403,
      access: { path: PATH, unreadable: 'KnowledgeBase/Sealed/brief.pdf', eligibleRoles: [], eligibleUsers: [] },
    });
    // The write gate asks the live rules, by the path from the repository's root.
    expect(accessControl.canWrite).toHaveBeenCalledOnce();
    expect(accessControl.canWrite).toHaveBeenCalledWith(WS, USER.email, 'KnowledgeBase/Sealed/brief.pdf');
    expect(assertMayChange).toHaveBeenCalledOnce();
    expect(acquire).not.toHaveBeenCalled();
  });

  it('a path the caller may read but not write is refused by the write gate, naming who may write it', async () => {
    const { gate, judge } = gateThat({ allowed: true, via: 'readable' });
    const { svc, acquire, accessControl } = makeService({ gate, writable: false });

    const err = await svc.acquireLock(WS, PROTECTED, PATH, USER).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ status: 403 });
    expect((err as { access: { unreadable?: string } }).access.unreadable).toBeUndefined();
    expect((err as Error).message).toContain('Eligible:');
    expect(judge).toHaveBeenCalledOnce();
    expect(judge).toHaveBeenCalledWith(WS, USER.email, PATH, 'file');
    expect(accessControl.eligibleWriters).toHaveBeenCalledOnce();
    expect(acquire).not.toHaveBeenCalled();
  });

  it('a path the caller may neither write nor read is refused for the read, without its writers', async () => {
    const { gate } = gateThat({ allowed: false, unreadable: 'KnowledgeBase/Sealed/brief.pdf' });
    const { svc, acquire, accessControl } = makeService({ gate, writable: false });

    const err = await svc.acquireLock(WS, PROTECTED, PATH, USER).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({
      status: 403,
      access: { unreadable: 'KnowledgeBase/Sealed/brief.pdf', eligibleRoles: [], eligibleUsers: [] },
    });
    // The writers a file's own entries name would say it is there.
    expect(accessControl.eligibleWriters).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });

  it('the refusal carries the unreadable path, so the route and the tools can say why', async () => {
    const { gate } = gateThat({ allowed: false, unreadable: 'KnowledgeBase/Sealed/brief.pdf' });
    const { svc } = makeService({ gate });

    const err = await svc.acquireLock(WS, DRAFT, PATH, USER).then(() => null, (e: unknown) => e);
    expect((err as AccessDeniedError).access.unreadable).toBe('KnowledgeBase/Sealed/brief.pdf');
    expect((err as AccessDeniedError).message).toContain('You don\'t have read access to "KnowledgeBase/Sealed/brief.pdf"');
  });

  it('a coordination hold skips both gates: it grants no write and reads nothing', async () => {
    const { gate, assertMayChange } = gateThat({ allowed: false, unreadable: '' });
    const { svc, acquire, accessControl } = makeService({ gate });

    const result = await svc.acquireLock(WS, PROTECTED, `${KB}/synced-groups.yaml`, USER, { coordination: true });
    expect(result.acquired).toBe(true);
    expect(assertMayChange).not.toHaveBeenCalled();
    expect(accessControl.canWrite).not.toHaveBeenCalled();
    expect(acquire).toHaveBeenCalledOnce();
  });

  it('is asked with the canonical spelling of the path — the identity the lock is keyed by', async () => {
    const { gate, assertMayChange } = gateThat({ allowed: true, via: 'readable' });
    const { svc } = makeService({ gate });

    await svc.acquireLock(WS, DRAFT, `./${KB}//KnowledgeBase/Open/a.md`, USER);
    expect(assertMayChange).toHaveBeenCalledWith(WS, USER.email, `${KB}/KnowledgeBase/Open/a.md`, 'file');
  });
});

/**
 * An `access.md` is written by Hexis from the access rules. Every write,
 * edit, upload, archive entry, copy, move and delete by a person or an agent
 * takes the file's lock first, so the lock is where all of them are refused.
 */
describe('acquireLock refuses an access.md', () => {
  const SENTENCE = 'access.md is written by Hexis from the access settings and is not edited; change access in the Share dialog.';

  it.each([
    { where: 'at the repository root, on a protected branch', branch: PROTECTED, path: `${KB}/access.md` },
    { where: 'in a folder, on a protected branch', branch: PROTECTED, path: `${KB}/KnowledgeBase/Team/access.md` },
    { where: 'at the repository root, on a draft', branch: DRAFT, path: `${KB}/access.md` },
    { where: 'in a folder, on a draft', branch: DRAFT, path: `${KB}/KnowledgeBase/Team/access.md` },
    { where: 'in another spelling of its path', branch: DRAFT, path: `./${KB}//KnowledgeBase/Team/access.md` },
  ])('$where: one sentence, whoever asks, before either gate and with no lock', async ({ branch, path }) => {
    // Somebody who may write and read everything: an Admin is refused like anyone.
    const { gate, assertMayChange } = gateThat({ allowed: true, via: 'readable' });
    const { svc, acquire, accessControl } = makeService({ gate, writable: true });

    const err = await svc.acquireLock(WS, branch, path, USER).then(() => null, (e: unknown) => e);

    const canonical = path.replace(/^\.\//, '').replace('//', '/');
    expect(err).toMatchObject({
      message: SENTENCE,
      status: 409,
      payload: { kind: 'access-file-not-edited', path: canonical },
    });
    expect(accessControl.canWrite).not.toHaveBeenCalled();
    expect(assertMayChange).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });

  it('lets one go with its whole folder: the lock of a folder\'s delete or move passes, through both gates', async () => {
    const { gate, assertMayChange } = gateThat({ allowed: true, via: 'readable' });
    const { svc, acquire, accessControl } = makeService({ gate, writable: true });

    const result = await svc.acquireLock(WS, PROTECTED, `${KB}/KnowledgeBase/Team/access.md`, USER, { withFolder: true });

    expect(result.acquired).toBe(true);
    expect(accessControl.canWrite).toHaveBeenCalledWith(WS, USER.email, 'KnowledgeBase/Team/access.md');
    expect(assertMayChange).toHaveBeenCalledWith(WS, USER.email, `${KB}/KnowledgeBase/Team/access.md`, 'file');
    expect(acquire).toHaveBeenCalledOnce();
  });

  it('going with its folder is no way past the gates: a folder the caller may not write keeps its access.md', async () => {
    const { gate } = gateThat({ allowed: true, via: 'readable' });
    const { svc, acquire } = makeService({ gate, writable: false });

    await expect(
      svc.acquireLock(WS, PROTECTED, `${KB}/KnowledgeBase/Team/access.md`, USER, { withFolder: true }),
    ).rejects.toMatchObject({ status: 403 });
    expect(acquire).not.toHaveBeenCalled();
  });

  it('a coordination hold on one is still given: it writes nothing', async () => {
    const { svc, acquire } = makeService({});
    const result = await svc.acquireLock(WS, DRAFT, `${KB}/access.md`, USER, { coordination: true });
    expect(result.acquired).toBe(true);
    expect(acquire).toHaveBeenCalledOnce();
  });

  it('a file whose name only looks like it is content: Access.md, access.md.bak, my-access.md, a folder named access.md', async () => {
    const { svc, acquire } = makeService({});
    for (const name of ['Access.md', 'access.md.bak', 'my-access.md', 'access.md/note.md']) {
      expect((await svc.acquireLock(WS, DRAFT, `${KB}/KnowledgeBase/${name}`, USER)).acquired, name).toBe(true);
    }
    expect(acquire).toHaveBeenCalledTimes(4);
  });
});
