import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

/**
 * New page across a branch switch: a create that was started on one branch
 * and is still waiting when the person switches stops rather than write to
 * the workspace it started on, and a page it had already made is not opened
 * over the branch they moved to.
 */

const { state, createFile, openWorkspacePath, recheck, targetAskedFor } = vi.hoisted(() => ({
  state: {
    workspaceBranch: 'alice/draft' as string | null,
    urlBranch: 'alice/draft' as string | null,
    /** The space the address names: its app and the folder of its repository it shows. */
    urlSpace: { app: 'knowledge', folder: 'KnowledgeBase' } as { app: 'knowledge' | 'skills'; folder: string },
    /** The spaces the provider says. */
    spaces: [] as unknown[],
    target: { folder: 'kb/KnowledgeBase' as string | null, settled: true, current: true },
  },
  /** The knowledge root each render asked the write target for. */
  targetAskedFor: [] as (string | null)[],
  createFile: vi.fn<(path: string, content: string, opts?: { ifAbsent?: boolean }) => Promise<void>>(),
  openWorkspacePath: vi.fn(),
  recheck: vi.fn<() => Promise<string | null>>(),
}));

// The branch and space the address names: the place in a space it reads as, or none.
vi.mock('../../../spaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../spaces')>()),
  useSpaceLocation: () => (state.urlBranch === null ? null : { branch: state.urlBranch, space: state.urlSpace }),
  useSpaces: () => ({ spaces: state.spaces, personal: [], mayManage: false, loading: false, known: true, refresh: async () => {}, put: () => {} }),
}));
vi.mock('../../routing/kb-routes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../routing/kb-routes')>()),
  useFileNav: () => ({ openWorkspacePath }),
}));
vi.mock('../../state/workspace.context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../state/workspace.context')>()),
  useWorkspace: () => ({ kbDirName: 'kb', createFile, workspaceBranch: state.workspaceBranch }),
}));
vi.mock('../useMergedWorkspaceTree', () => ({
  useMergedWorkspaceTree: () => ({ tree: null, suggestionOnlyPaths: new Map(), withheld: 0 }),
}));
vi.mock('../useKnowledgeWriteTarget', () => ({
  useKnowledgeWriteTarget: (knowledgeRoot: string | null) => {
    targetAskedFor.push(knowledgeRoot);
    return {
      ...state.target,
      recheck,
      // As the hook answers it: the last answer when current, else a recheck.
      resolve: () => (state.target.current ? Promise.resolve(state.target.folder) : recheck()),
      withdraw: vi.fn(),
    };
  },
}));

import { useCreatePage } from '../useCreatePage';
import { spaceFixture } from '../../../../__tests__/space-addresses';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** The person switches to another branch: the workspace on screen and the URL follow. */
function switchBranch(rerender: () => void) {
  state.workspaceBranch = 'bob/draft';
  state.urlBranch = 'bob/draft';
  act(() => rerender());
}

beforeEach(() => {
  state.workspaceBranch = 'alice/draft';
  state.urlBranch = 'alice/draft';
  state.urlSpace = { app: 'knowledge', folder: 'KnowledgeBase' };
  state.spaces = [];
  targetAskedFor.length = 0;
  state.target = { folder: 'kb/KnowledgeBase', settled: true, current: true };
  createFile.mockReset().mockResolvedValue(undefined);
  openWorkspacePath.mockReset();
  recheck.mockReset();
});

describe('useCreatePage across a branch switch', () => {
  it('stops after its first recheck when the branch changed meanwhile: nothing is written', async () => {
    // The last answer is from before a page change, so the create asks again first.
    state.target = { folder: 'kb/KnowledgeBase', settled: true, current: false };
    const answer = deferred<string | null>();
    recheck.mockReturnValue(answer.promise);
    const { result, rerender } = renderHook(() => useCreatePage());

    let created!: Promise<string | null>;
    act(() => {
      created = result.current.createPage();
    });
    switchBranch(rerender);
    answer.resolve('kb/KnowledgeBase');

    expect(await created).toBeNull();
    expect(createFile).not.toHaveBeenCalled();
    expect(openWorkspacePath).not.toHaveBeenCalled();
  });

  it('does not open a page it made after the person switched away', async () => {
    const write = deferred<void>();
    createFile.mockReturnValue(write.promise);
    const { result, rerender } = renderHook(() => useCreatePage());

    let created!: Promise<string | null>;
    act(() => {
      created = result.current.createPage();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(createFile).toHaveBeenCalledWith('kb/KnowledgeBase/Untitled.md', expect.any(String), { ifAbsent: true });
    switchBranch(rerender);
    write.resolve();

    // Made, and its path answered, but not opened over the branch on screen now.
    expect(await created).toBe('kb/KnowledgeBase/Untitled.md');
    expect(openWorkspacePath).not.toHaveBeenCalled();
  });

  it('writes where the target resolves for the page on screen, not the folder the last answer showed', async () => {
    // The last answer (Sales) is from before a page change; the target
    // resolves for the page on screen now (Support).
    state.target = { folder: 'kb/KnowledgeBase/Sales', settled: true, current: false };
    recheck.mockResolvedValueOnce('kb/KnowledgeBase/Support');
    const { result } = renderHook(() => useCreatePage());
    let created!: Promise<string | null>;
    act(() => {
      created = result.current.createPage();
    });
    expect(await created).toBe('kb/KnowledgeBase/Support/Untitled.md');
    expect(createFile).toHaveBeenCalledTimes(1);
    expect(createFile).toHaveBeenCalledWith('kb/KnowledgeBase/Support/Untitled.md', expect.any(String), { ifAbsent: true });
  });

  it('opens the page as before when nothing changed', async () => {
    const { result } = renderHook(() => useCreatePage());
    let created!: Promise<string | null>;
    act(() => {
      created = result.current.createPage();
    });
    expect(await created).toBe('kb/KnowledgeBase/Untitled.md');
    expect(openWorkspacePath).toHaveBeenCalledWith('kb/KnowledgeBase/Untitled.md', { edit: true });
  });
});

/**
 * Where New page writes (864690236): in the Knowledge space the address
 * names, at the folder of its repository the space shows. With no space in
 * the address, in the first repository's knowledge folder only while a
 * first-repository Knowledge space shows it; else nowhere.
 */
describe('useCreatePage: the Knowledge space a page is made in', () => {
  const root = () => renderHook(() => useCreatePage()).result.current.knowledgeRoot;

  it('is the folder of the Knowledge space the address names', () => {
    state.urlSpace = { app: 'knowledge', folder: 'Handbook' };
    expect(root()).toBe('kb/Handbook');
    expect(targetAskedFor.at(-1)).toBe('kb/Handbook');
  });

  it('is the checkout itself for a space that is its whole repository', () => {
    state.urlSpace = { app: 'knowledge', folder: '' };
    expect(root()).toBe('kb');
  });

  it('is nowhere on a Skills and Tools space', () => {
    state.urlSpace = { app: 'skills', folder: 'Skills' };
    expect(root()).toBeNull();
    expect(targetAskedFor.at(-1)).toBeNull();
  });

  describe('with no space in the address', () => {
    beforeEach(() => {
      state.urlBranch = null;
    });

    // No first repository is special any more (1965e8ef5): the page goes in the first Knowledge
    // space of the repository the workspace on screen is a branch of.
    it('is the first Knowledge space of the repository the workspace is on', () => {
      state.workspaceBranch = '~primary~alice/draft';
      state.spaces = [
        spaceFixture({ id: 'sp-sales', name: 'Sales', folder: '', source: 'hexis', repositoryKey: 'sales', defaultBranch: '~sales~main' }),
        spaceFixture({ id: 'sp-docs', name: 'Docs', folder: 'Docs', defaultBranch: '~primary~main' }),
        spaceFixture({ id: 'sp-kb', name: 'KnowledgeBase', folder: 'KnowledgeBase', defaultBranch: '~primary~main' }),
      ];
      expect(root()).toBe('kb/Docs');
      state.workspaceBranch = '~sales~bob/draft';
      expect(root()).toBe('kb');
    });

    it('is nowhere on a deployment with no space, and with only spaces of other repositories or folders', () => {
      expect(root()).toBeNull();
      state.spaces = [
        spaceFixture({ id: 'sp-sales', name: 'Sales', folder: '', source: 'hexis', repositoryKey: 'sales', defaultBranch: '~sales~main' }),
        spaceFixture({ id: 'sp-docs', name: 'Docs', folder: 'Docs' }),
        spaceFixture({ id: 'sp-skills', app: 'skills', name: 'KnowledgeBase', folder: 'KnowledgeBase' }),
      ];
      expect(root()).toBeNull();
      expect(targetAskedFor.at(-1)).toBeNull();
    });
  });
});
