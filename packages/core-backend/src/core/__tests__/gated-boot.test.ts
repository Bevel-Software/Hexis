import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startCore, type BootableCore } from '../lifecycle.js';
import { MemoryKeyedLock, MemorySharedState } from '../../state-memory/index.js';
import { ClassifiedFailure, gitFailure } from '../../shared/git-failure.js';
import {
  KbRemoteUnreachableError,
  bootMaySurvive,
} from '../../modules/workspace/startup/kb-startup-runner.js';

/**
 * A boot over a knowledge-base repository the host will not serve.
 *
 * On 2026-09-28 a deployment's repository was deleted and replaced. The new
 * address saved and its connection test passed, but a working copy still
 * fetching through the OLD address answered "repository not found" inside a
 * startup step — which was not the one failure a boot survived, so the
 * container stopped, restarted, and stopped again, taking the setup screen
 * that would have fixed it with it.
 *
 * The rule now: whatever the host ANSWERED about the repository or the
 * credentials lets the boot come up GATED. Only a failure that says the
 * knowledge base itself would be written wrong still stops it.
 */

/** An empty workspaces root, so the beside-the-checkout note finds nothing to say. */
let workspacesRoot: string;

beforeEach(async () => {
  workspacesRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gated-boot-'));
});

afterEach(async () => {
  await fsp.rm(workspacesRoot, { recursive: true, force: true });
});

/** A core whose startup phase fails in a way the test picks. */
function bootable(runAll: () => Promise<void>) {
  const retries = { started: 0, jobsStarted: 0 };
  const core: BootableCore = {
    config: { workspacesRoot },
    kbDirName: 'knowledge-base',
    kbStartupRunner: {
      runAll,
      retryUntilMaintained: () => {
        retries.started += 1;
        return { stop() {} };
      },
    } as BootableCore['kbStartupRunner'],
    pluginJoinRequestJobs: { startSweeping() {} } as BootableCore['pluginJoinRequestJobs'],
    // The declared jobs: the sweeps and the start-up tidy among them.
    state: {
      jobs: {
        start() {
          retries.jobsStarted += 1;
        },
      },
    },
    startupRetry: null,
  };
  return { core, retries };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('startCore over a repository the host will not serve', () => {
  it('comes up gated on "repository not found" raised inside the phase — no restart loop', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { core, retries } = bootable(async () => {
      throw new ClassifiedFailure(
        'KB startup step "groups-to-plugins" failed: git fetch failed: repository not found',
        gitFailure('not-found'),
      );
    });

    // Resolves: the server boots. The setup routes keep it gated on the
    // runner's standing failure, and the admin can sign in and fix it.
    await expect(startCore(core)).resolves.toBeUndefined();
    // And it keeps asking on its own: a repository that is created, or a token
    // that is granted access to it, needs no settings change on this side.
    expect(retries.started).toBe(1);
    expect(core.startupRetry).not.toBeNull();
    // The jobs (the tmp sweep reads the workspaces root alone) still start on a gated boot.
    expect(retries.jobsStarted).toBe(1);
  });

  it('comes up gated when the host rejected the credentials', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { core } = bootable(async () => {
      throw new ClassifiedFailure('git push failed: Authentication failed', gitFailure('credentials-rejected'));
    });
    await expect(startCore(core)).resolves.toBeUndefined();
    // The same gated contract as the sibling above: the boot hands the retry
    // handle to the runner rather than leaving the deployment to a restart.
    // (Handle CREATION is what this pins — the stub counts
    // `retryUntilMaintained` calls, which cannot tell a handle being made from
    // a retry loop actually running; that semantics is
    // `kb-startup-runner.degraded.test.ts`'s.)
    expect(core.startupRetry).not.toBeNull();
  });

  it('still STOPS the boot when the failure is about what a step would write', async () => {
    const { core, retries } = bootable(async () => {
      throw new ClassifiedFailure(
        'KB startup step "template-files" failed: the template is missing roles.yaml',
        { kind: 'step-failed', cause: 'The startup step "template-files" failed.' },
      );
    });

    // Booting over this would scaffold something wrong into every branch.
    await expect(startCore(core)).rejects.toThrow(/template-files/);
    expect(retries.started).toBe(0);
    // And nothing was started on its way out.
    expect(retries.jobsStarted).toBe(0);
  });
});

describe('startCore with several server-workers', () => {
  /** Two workers of ONE start of a deployment: their own graphs, over the lock and the store they share. */
  function twoWorkers(runAll: (worker: string) => Promise<void>, bootId: string | null = 'boot-1') {
    const locks = new MemoryKeyedLock();
    const shared = new MemorySharedState();
    const worker = (name: string): BootableCore => {
      const { core } = bootable(() => runAll(name));
      return {
        ...core,
        config: { workspacesRoot, ...(bootId === null ? {} : { bootId }) },
        state: { jobs: { start() {} }, locks, shared },
      };
    };
    return { a: worker('a'), b: worker('b'), restarted: () => worker('a-again') };
  }

  it('runs the startup phase once for the start: the first worker runs it, the others wait and skip it', async () => {
    const ran: string[] = [];
    let inside = 0;
    let most = 0;
    const { a, b, restarted } = twoWorkers(async (worker) => {
      inside += 1;
      most = Math.max(most, inside);
      await new Promise((r) => setTimeout(r, 30));
      ran.push(worker);
      inside -= 1;
    });
    await Promise.all([startCore(a), startCore(b)]);
    expect(ran).toHaveLength(1);
    expect(most).toBe(1);
    // A worker the supervisor starts again later belongs to the same start: nothing to do.
    await startCore(restarted());
    expect(ran).toHaveLength(1);
  });

  it('a new start of the deployment runs it again', async () => {
    const ran: string[] = [];
    const locks = new MemoryKeyedLock();
    const shared = new MemorySharedState();
    for (const bootId of ['boot-1', 'boot-2']) {
      const { core } = bootable(async () => void ran.push(bootId));
      await startCore({ ...core, config: { workspacesRoot, bootId }, state: { jobs: { start() {} }, locks, shared } });
    }
    expect(ran).toEqual(['boot-1', 'boot-2']);
  });

  it('a phase that failed leaves no record: the next worker runs it and is gated the same way', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ran: string[] = [];
    const { a, b } = twoWorkers(async (worker) => {
      ran.push(worker);
      throw new ClassifiedFailure('git fetch failed: repository not found', gitFailure('not-found'));
    });
    await startCore(a);
    await startCore(b);
    expect(ran).toEqual(['a', 'b']);
    expect(a.startupRetry).not.toBeNull();
    expect(b.startupRetry).not.toBeNull();
  });

  it('without a boot id (a deployment of one worker) the phase runs at every start, as it always did', async () => {
    const ran: string[] = [];
    const { a, b } = twoWorkers(async (worker) => void ran.push(worker), null);
    await startCore(a);
    await startCore(b);
    expect(ran).toEqual(['a', 'b']);
  });
});

describe('bootMaySurvive', () => {
  it('says yes to the remote being out of reach, whatever raised it', () => {
    expect(bootMaySurvive(new KbRemoteUnreachableError('could not be reached'))).toBe(true);
    expect(bootMaySurvive(new ClassifiedFailure('x', gitFailure('unreachable')))).toBe(true);
  });

  it('says yes to what the host answered about the repository or the credentials', () => {
    for (const kind of ['not-found', 'credentials-rejected', 'write-refused'] as const) {
      expect({ kind, survives: bootMaySurvive(new ClassifiedFailure('x', gitFailure(kind))) }).toEqual({
        kind,
        survives: true,
      });
    }
  });

  it('says no to everything else — those say the knowledge base would be written wrong', () => {
    expect(bootMaySurvive(new ClassifiedFailure('x', gitFailure('push-refused-by-policy')))).toBe(false);
    expect(bootMaySurvive(new ClassifiedFailure('x', gitFailure('unknown')))).toBe(false);
    expect(bootMaySurvive(new Error('a step threw'))).toBe(false);
  });
});
