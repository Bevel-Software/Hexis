import { describe, it, expect, vi } from 'vitest';
import type { AuthUser, IVersionControlService } from '@bevel-software/platform-shared';
import type { IDiffService } from '../diff.interface.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { VersionControlDomainError, VersionControlValidationError } from '../../../shared/domain-errors.js';
import { PathHeldError, type LockingFilesystem, type LockingFilesystemContext } from '../../kb-fs/index.js';
import { rejectPathsLocked } from '../diff.routes.js';

/**
 * A revert is the person's saves on the draft, through the draft's
 * lock-aware writer (`draftWriter`): the plan the review reads goes to that
 * writer as ONE batch, and a refusal of it is one clean 4xx sentence. The
 * locks, the atomic write and the commit are the writer's (its own tests);
 * here, only what rejectPathsLocked does with the plan and the answer.
 */

const USER: AuthUser = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };
const BRANCH = 'alice/revert-test';
const WORKSPACE_ID = workspaceIdForBranch(BRANCH);
const versionControl = {} as IVersionControlService;

function harness(opts: { writeFiles?: () => Promise<void>; noWriter?: boolean } = {}) {
  const revertPlan = vi.fn(async (_ws: string, paths: string[]) => ({
    writes: paths.filter((p) => p.endsWith('a.md')).map((p) => ({ path: p, content: Buffer.from('baseline\n') })),
    deletes: paths.filter((p) => p.endsWith('added.md')),
  }));
  const diff = { revertPlan } as unknown as IDiffService;
  const writeFiles = vi.fn(opts.writeFiles ?? (async () => {}));
  const draftWriter = vi.fn<(workspaceId: string, lock: LockingFilesystemContext) => Promise<LockingFilesystem | null>>(async () =>
    opts.noWriter ? null : ({ writeFiles } as unknown as LockingFilesystem),
  );
  return { diff, revertPlan, writeFiles, draftWriter };
}

const reject = (h: ReturnType<typeof harness>, paths: string[]) =>
  rejectPathsLocked(versionControl, h.diff, WORKSPACE_ID, USER, 'knowledge-base', paths, h.draftWriter);

describe('rejectPathsLocked', () => {
  it('hands the whole plan to the draft\'s writer as one batch: the baselines written, the added file removed', async () => {
    const h = harness();
    await reject(h, ['knowledge-base/a.md', 'knowledge-base/added.md']);

    expect(h.draftWriter).toHaveBeenCalledTimes(1);
    expect(h.draftWriter.mock.calls[0]![1]).toMatchObject({ workspaceId: WORKSPACE_ID, user: USER, kbDirName: 'knowledge-base' });
    expect(h.writeFiles).toHaveBeenCalledTimes(1);
    expect(h.writeFiles).toHaveBeenCalledWith(
      [{ path: 'knowledge-base/a.md', content: Buffer.from('baseline\n') }],
      'Revert agent changes (2 files)',
      ['knowledge-base/added.md'],
    );
  });

  it('is a no-op for an empty path list', async () => {
    const h = harness();
    await expect(reject(h, [])).resolves.toBeUndefined();
    expect(h.revertPlan).not.toHaveBeenCalled();
    expect(h.draftWriter).not.toHaveBeenCalled();
  });

  it('is refused where there is no draft writer: nothing was put back, and it says so', async () => {
    const h = harness({ noWriter: true });
    await expect(reject(h, ['knowledge-base/a.md'])).rejects.toThrow('No changes were made.');
    expect(h.writeFiles).not.toHaveBeenCalled();
  });

  it('names the holder of a contended lock whole, a name with a dot in it included', async () => {
    const h = harness({
      writeFiles: async () => {
        throw new PathHeldError('knowledge-base/added.md', 'J. Smith');
      },
    });
    await expect(reject(h, ['knowledge-base/a.md', 'knowledge-base/added.md'])).rejects.toThrow(
      'Couldn\'t revert: "knowledge-base/added.md" is being edited by J. Smith. No changes were committed — try again when the files are free.',
    );
  });

  it('surfaces any other refusal of the batch as one VersionControlValidationError', async () => {
    const h = harness({
      writeFiles: async () => {
        throw new VersionControlDomainError('The branch is protected.', 403);
      },
    });
    const refused = reject(h, ['knowledge-base/a.md']);
    await expect(refused).rejects.toBeInstanceOf(VersionControlValidationError);
    await expect(refused).rejects.toThrow('Couldn\'t revert: The branch is protected. No changes were committed');
  });

  it('a failure that is no refusal says only that nothing was reverted, and keeps its reason as the cause', async () => {
    const failure = new Error('Failed query: insert into "nodes"\nparams: jane.doe@example.com');
    const h = harness({ writeFiles: async () => Promise.reject(failure) });
    const failed = await reject(h, ['knowledge-base/a.md']).then(() => null, (e: unknown) => e as Error);
    expect(failed).not.toBeInstanceOf(VersionControlDomainError);
    expect(failed?.message).toBe("Couldn't revert the changes. No changes were committed.");
    expect(failed?.cause).toBe(failure);
  });
});
