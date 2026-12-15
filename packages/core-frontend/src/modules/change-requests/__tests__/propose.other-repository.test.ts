import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A proposal on a file of a space in repository B, where the first space is
 * in repository A: the suggestions branch is B's, made from B's default
 * branch on B's default workspace, and the change request goes into B's
 * default branch. Nothing names A.
 */

const gitApi = vi.hoisted(() => ({ createBranch: vi.fn(), deleteBranch: vi.fn() }));
vi.mock('../../git/services/git.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../git/services/git.api')>()),
  createBranch: gitApi.createBranch,
  deleteBranch: gitApi.deleteBranch,
}));
const wsApi = vi.hoisted(() => ({
  getOrCreateWorkspace: vi.fn(async (branch: string) => ({ workspace: { id: encodeURIComponent(branch), kbDirName: 'knowledge-base' } })),
  writeFile: vi.fn(async () => {}),
}));
vi.mock('../../workspace/services/workspace.api', () => wsApi);
const openApi = vi.hoisted(() => ({ openChangeRequest: vi.fn() }));
vi.mock('../../pr/services/pr-open.api', () => openApi);
const listMine = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock('../services/change-requests.api', () => ({ listMyChangeRequests: listMine }));

import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import { defaultBranchNear } from '../../spaces';
import { proposeKnowledgeChange } from '../services/propose.api';

const A_MAIN = '~alpha~main';
const B_MAIN = '~beta~trunk';
const B_SUGGESTIONS = '~beta~suggestions/rae-u9-1234-/knowledge';

beforeEach(() => {
  configureSpaces([
    spaceFixture({ id: 'a', name: 'KnowledgeBase', repositoryKey: 'alpha', defaultBranch: A_MAIN }),
    spaceFixture({ id: 'b', name: 'Handbook', repositoryKey: 'beta', defaultBranch: B_MAIN }),
  ]);
  gitApi.createBranch.mockReset().mockResolvedValue(undefined);
  gitApi.deleteBranch.mockReset().mockResolvedValue(undefined);
  wsApi.getOrCreateWorkspace.mockClear();
  wsApi.writeFile.mockClear();
  openApi.openChangeRequest.mockReset().mockResolvedValue({ number: 8, branch: B_SUGGESTIONS, state: 'open', touchedNodePaths: [] });
  listMine.mockReset().mockResolvedValue([]);
});
afterEach(() => configureSpaces(firstSpaces()));

describe("proposing on a file of repository B, with A's space first", () => {
  it("makes the suggestions branch in B, from B's default, and proposes it into B's default", async () => {
    const result = await proposeKnowledgeChange({
      repoRelativePath: 'Handbook/onboarding.md',
      // What the file viewer passes for a file read on B's default branch.
      homeBranch: defaultBranchNear(B_MAIN),
      content: '# hi',
      userEmail: 'rae@example.com',
      userId: 'u9-1234-abcd',
      userName: 'Rae',
    });

    expect(result.branch).toBe(B_SUGGESTIONS);
    expect(gitApi.createBranch).toHaveBeenCalledTimes(1);
    expect(gitApi.createBranch).toHaveBeenCalledWith(encodeURIComponent(B_MAIN), B_SUGGESTIONS, B_MAIN);
    expect(wsApi.getOrCreateWorkspace).toHaveBeenCalledWith(B_SUGGESTIONS);
    expect(wsApi.writeFile).toHaveBeenCalledWith(encodeURIComponent(B_SUGGESTIONS), 'knowledge-base/Handbook/onboarding.md', '# hi');
    expect(openApi.openChangeRequest).toHaveBeenCalledWith(expect.objectContaining({ sourceBranch: B_SUGGESTIONS, targetBranch: B_MAIN }));
    const everything = JSON.stringify([gitApi.createBranch.mock.calls, wsApi.getOrCreateWorkspace.mock.calls, openApi.openChangeRequest.mock.calls]);
    expect(everything).not.toContain('alpha');
  });

  it("resets a leftover suggestions branch on B's default workspace too", async () => {
    gitApi.createBranch.mockRejectedValueOnce(new Error('a branch named x already exists')).mockResolvedValueOnce(undefined);
    await proposeKnowledgeChange({
      repoRelativePath: 'Handbook/onboarding.md',
      homeBranch: defaultBranchNear('~beta~ali/draft'),
      content: '# hi',
      userEmail: 'rae@example.com',
      userId: 'u9-1234-abcd',
      userName: 'Rae',
    });
    expect(gitApi.deleteBranch).toHaveBeenCalledWith(encodeURIComponent(B_MAIN), B_SUGGESTIONS);
    expect(gitApi.createBranch).toHaveBeenLastCalledWith(encodeURIComponent(B_MAIN), B_SUGGESTIONS, B_MAIN);
  });
});
