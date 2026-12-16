import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_BRANCH, type ChangeRequest } from '@bevel-software/platform-shared';
import { describe, expect, it, vi } from 'vitest';
import { visibleProposedFiles, type ProposalSources } from '../pending-proposals.js';
import { hashEmail } from '../email-identity.js';

const email = 'author@example.test';
function request(number: number, paths: string[], overrides: Partial<ChangeRequest> = {}): ChangeRequest {
  return {
    number, title: `Proposal ${number}`, authorId: hashEmail(email),
    author: { login: 'author' }, branch: `proposal-${number}`, base: DEFAULT_BRANCH,
    state: 'open', createdAt: '2026-08-06T09:00:00.000Z', touchedNodePaths: paths,
    review: { approvals: 0, changesRequested: 0, pendingLogins: [] }, url: `/requests/${number}`,
    ...overrides,
  };
}

function fixture(suffix: string) {
  // Each request has multiple paths. Listed order differs from path order.
  const crs = Array.from({ length: 10 }, (_, i) => request(i + 1,
    [2, 0, 1].map((j) => `Proposed/${i * 3 + j}${suffix}`),
    i % 2 ? { authorId: hashEmail('other@example.test') } : {},
  ));
  crs.push(request(50, [`closed${suffix}`], { state: 'closed' }));
  crs.push(request(51, [`other-base${suffix}`], { base: 'another-branch' }));
  crs.push(request(52, ['unrelated.txt']));
  let active = 0;
  let peak = 0;
  const readFileAtRef = vi.fn(async (_ws: string, ref: string, path: string) => {
    active++;
    peak = Math.max(peak, active);
    try {
      // Later files can finish before earlier files.
      const index = Number(path.split('/')[1]!.split('.')[0]);
      await delay(4 - (index % 4));
      if (index === 11) return null;
      if (index === 17) throw new Error('unreadable');
      return `${ref}:${path}`;
    } finally { active--; }
  });
  const canWriteBatch = vi.fn(async (_ws: string, _email: string, paths: string[]) =>
    new Map(paths.filter((p) => !p.includes('/10.')).map((p) => [p, true])),
  );
  const sources: ProposalSources = {
    kb: { defaultBranch: DEFAULT_BRANCH, defaultWorkspaceId: () => 'main' },
    versionControl: { listChangeRequests: vi.fn(async () => crs) },
    accessControl: { canWriteBatch },
    workspaceService: { ensureRemotesFetched: vi.fn(async () => {}), readFileAtRef },
  };
  return { sources, crs, peak: () => peak, readFileAtRef, canWriteBatch };
}

describe('visibleProposedFiles', () => {
  it.each(['.md', '.tool'])('keeps the previous entries and candidate order for %s proposals', async (suffix) => {
    const { sources, crs, readFileAtRef } = fixture(suffix);
    const expected = crs.slice(0, 10).flatMap((cr) => cr.touchedNodePaths.flatMap((path) => {
      const index = Number(path.split('/')[1]!.split('.')[0]);
      const isAuthor = cr.authorId === hashEmail(email);
      return index === 11 || index === 17 || (!isAuthor && index === 10) ? [] : [{
        cr, path, content: `origin/${cr.branch}:${path}`, isAuthor,
      }];
    }));
    expect(await visibleProposedFiles(sources, ' AUTHOR@EXAMPLE.TEST ', (p) => p.endsWith(suffix))).toEqual(expected);
    expect(readFileAtRef).toHaveBeenCalledTimes(29);
    expect(sources.workspaceService.ensureRemotesFetched).toHaveBeenCalledExactlyOnceWith('main');
    expect(sources.accessControl.canWriteBatch).toHaveBeenCalledExactlyOnceWith('main', email,
      crs.slice(0, 10).flatMap((cr) => cr.touchedNodePaths));
  });

  it.each(['.md', '.tool'])('runs at most four reads together for %s proposals', async (suffix) => {
    const { sources, peak } = fixture(suffix);
    await visibleProposedFiles(sources, email, (p) => p.endsWith(suffix));
    expect(peak()).toBe(4);
  });

  it('starts the next read while a slow read is still in flight', async () => {
    const { sources, crs, readFileAtRef } = fixture('.md');
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    readFileAtRef.mockImplementation(async (_ws: string, ref: string, path: string) => {
      // The first candidate hangs; a stalled group would leave the other three
      // slots idle instead of feeding them the next candidates.
      if (path === 'Proposed/2.md' && ref === 'origin/proposal-1') await slow;
      return `${ref}:${path}`;
    });
    const pending = visibleProposedFiles(sources, email, (p) => p.endsWith('.md'));
    await delay(20);
    // All 30 candidates were offered to the pool; the one denied by the access
    // batch never reads, so the other 29 reads have all started meanwhile.
    expect(readFileAtRef).toHaveBeenCalledTimes(29);
    release();
    const expected = crs.slice(0, 10).flatMap((cr) => cr.touchedNodePaths.flatMap((path) => {
      const isAuthor = cr.authorId === hashEmail(email);
      const index = Number(path.split('/')[1]!.split('.')[0]);
      return !isAuthor && index === 10 ? [] : [{ cr, path, content: `origin/${cr.branch}:${path}`, isAuthor }];
    }));
    expect(await pending).toEqual(expected);
  });

  it('keeps author proposals when access and fetch fail, and drops reviewers', async () => {
    const { sources, crs, canWriteBatch, readFileAtRef } = fixture('.md');
    canWriteBatch.mockRejectedValue(new Error('access unavailable'));
    vi.mocked(sources.workspaceService.ensureRemotesFetched).mockRejectedValue(new Error('fetch unavailable'));
    const result = await visibleProposedFiles(sources, email, (p) => p.endsWith('.md'));
    expect(result).toEqual(crs.slice(0, 10).filter((cr) => cr.authorId === hashEmail(email)).flatMap((cr) =>
      cr.touchedNodePaths.map((path) => ({ cr, path, content: `origin/${cr.branch}:${path}`, isAuthor: true })),
    ));
    expect(readFileAtRef).toHaveBeenCalledTimes(15);
  });

  it('does no reads when there are no visible candidates', async () => {
    const { sources, readFileAtRef, canWriteBatch } = fixture('.tool');
    canWriteBatch.mockResolvedValue(new Map());
    expect(await visibleProposedFiles(sources, 'bystander@example.test', () => true)).toEqual([]);
    expect(readFileAtRef).not.toHaveBeenCalled();
  });

  it('does no work for an empty identity or no matching paths', async () => {
    const { sources, readFileAtRef } = fixture('.tool');
    expect(await visibleProposedFiles(sources, '', () => true)).toEqual([]);
    expect(sources.versionControl.listChangeRequests).not.toHaveBeenCalled();
    expect(await visibleProposedFiles(sources, email, () => false)).toEqual([]);
    expect(sources.workspaceService.ensureRemotesFetched).not.toHaveBeenCalled();
    expect(readFileAtRef).not.toHaveBeenCalled();
  });

  it('keeps the empty result when listing change requests fails', async () => {
    const { sources, readFileAtRef } = fixture('.md');
    vi.mocked(sources.versionControl.listChangeRequests).mockRejectedValue(new Error('unavailable'));
    expect(await visibleProposedFiles(sources, email, () => true)).toEqual([]);
    expect(readFileAtRef).not.toHaveBeenCalled();
  });
});
