import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { renderHook } from '@testing-library/react';
import { GitContext, type GitContextValue } from '../../../git/state/git.context';
import { WorkspaceContext } from '../../state/workspace.context';
import { makeWorkspaceFixture } from '../../__tests__/testFixtures';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';
import { useFileNav } from '../kb-routes';

/**
 * D31: a link written from the root (`/<kb folder>/…` or `<kb folder>/…`)
 * whose first part names a space opens in that space, on its repository's
 * default branch, or on the reader's draft when that draft is of the same
 * repository. Exercised through `useFileNav` (linkTarget and openLink).
 */

const navigateMock = vi.hoisted(() => vi.fn());
const routerMock = vi.hoisted(() => ({ pathname: '/', search: '' }));
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useLocation: () => ({ pathname: routerMock.pathname, search: routerMock.search, hash: '', state: null, key: 'k' }),
}));

const HANDBOOK = spaceFixture({
  id: 'sp-handbook', name: 'Team Handbook', repositoryKey: 'team-handbook', defaultBranch: '~team-handbook~main', folder: '',
});
/** A folder space of the first repository whose name differs from its folder. */
const SALES = spaceFixture({ id: 'sp-sales', name: 'Sales Team', folder: 'sales', defaultBranch: 'main' });

let openMock: MockInstance<typeof window.open>;
beforeEach(() => {
  navigateMock.mockClear();
  openMock = vi.spyOn(window, 'open').mockImplementation(() => ({ opener: window }) as unknown as Window);
  configureSpaces([...firstSpaces('main'), HANDBOOK, SALES]);
});
afterEach(() => openMock.mockRestore());

function gitOnBranch(branch: string): GitContextValue {
  return {
    status: { branch, hasUpstream: true, unmergedFromUpstream: false },
    branches: [], availability: 'ready', lastError: null,
    refreshStatus: async () => null, refreshBranches: async () => {}, createBranch: async () => {}, deleteBranch: async () => {},
    pull: async () => {}, fetchForkBase: async () => null, fetchFileHistory: async () => [], fetchFileDiff: async () => '',
    fetchFileAtChange: async () => ({ baseline: null, current: null }), fetchFileComparison: async () => '',
  };
}

function nav(branch: string, pathname = '/', search = '') {
  routerMock.pathname = pathname;
  routerMock.search = search;
  return renderHook(() => useFileNav(), {
    wrapper: ({ children }) => (
      <GitContext.Provider value={gitOnBranch(branch)}>
        <WorkspaceContext.Provider value={makeWorkspaceFixture({ kbDirName: 'knowledge-base' })}>{children}</WorkspaceContext.Provider>
      </GitContext.Provider>
    ),
  }).result;
}

const DRAFT = '?draft=alice%2Fdraft';
const PAGE = 'knowledge-base/KnowledgeBase/Team/Foo.md';
const HB_DEFAULT = '/knowledge/Team%20Handbook/guide/access.md';

describe('a rooted link naming a space of ANOTHER repository', () => {
  it.each([
    ['/knowledge-base/Team Handbook/guide/access.md'],
    ['/knowledge-base/Team%20Handbook/guide/access.md'],
  ])('%s opens on that space’s default branch, from the default branch and from a draft', (href) => {
    expect(nav('main').current.linkTarget(href, PAGE)).toEqual({ href: HB_DEFAULT, newTab: true });
    expect(nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT).current.linkTarget(href, PAGE)).toEqual({
      href: HB_DEFAULT,
      newTab: true,
    });
  });

  // PIN (F1): `resolveKbHref` marks `<kb folder>/…` with no leading slash as rooted,
  // but still resolves its path against the linking file's folder; from a
  // nested page the first part below the kb folder is then the PAGE's space,
  // and the link opens `/knowledge/KnowledgeBase/Team/knowledge-base/Team%20Handbook/…`.
  it.fails('PIN: the bare form knowledge-base/<Space>/… opens that space', () => {
    expect(nav('main').current.linkTarget('knowledge-base/Team Handbook/guide/access.md', PAGE)).toEqual({ href: HB_DEFAULT, newTab: true });
  });

  it('keeps the anchor, and openLink in a new tab goes to the same address', () => {
    const r = nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    expect(r.current.linkTarget('/knowledge-base/Team Handbook/guide/access.md#who', PAGE)).toEqual({
      href: `${HB_DEFAULT}#who`,
      newTab: true,
    });
    r.current.openLink('/knowledge-base/Team Handbook/guide/access.md', PAGE, { newTab: true });
    expect(openMock).toHaveBeenCalledWith(HB_DEFAULT, '_blank');
  });

  it('works for a space of another app (Skills) too', () => {
    const r = nav('~team-handbook~main', '/knowledge/Team%20Handbook/guide/access.md');
    expect(r.current.linkTarget('/knowledge-base/Skills/newsletter/SKILL.md', 'knowledge-base/guide/access.md')).toEqual({
      href: '/skills-and-tools/Skills/newsletter/SKILL.md',
      newTab: true,
    });
  });
});

describe('a rooted link naming a space of the SAME repository', () => {
  it('keeps the draft the reader is on', () => {
    const r = nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    expect(r.current.linkTarget('/knowledge-base/Sales Team/deal.md', PAGE)).toEqual({
      href: `/knowledge/Sales%20Team/deal.md${DRAFT}`,
      newTab: true,
    });
    r.current.openLink('/knowledge-base/Sales Team/deal.md', PAGE, { newTab: true });
    expect(openMock).toHaveBeenCalledWith(`/knowledge/Sales%20Team/deal.md${DRAFT}`, '_blank');
  });

  it('opens on the default branch when read there', () => {
    expect(nav('main').current.linkTarget('/knowledge-base/Sales Team/deal.md', PAGE)).toEqual({
      href: '/knowledge/Sales%20Team/deal.md',
      newTab: true,
    });
  });

  it('a draft of another repository does not carry over', () => {
    const r = nav('~team-handbook~alice/draft', '/knowledge/Team%20Handbook/guide/access.md', DRAFT);
    expect(r.current.linkTarget('/knowledge-base/Sales Team/deal.md', 'knowledge-base/guide/access.md')).toEqual({
      href: '/knowledge/Sales%20Team/deal.md',
      newTab: true,
    });
  });
});

describe('the old behaviour where the first part names no space', () => {
  it('a repository-form root link to a folder space opens the file in that space, on the draft', () => {
    expect(nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT).current.linkTarget('/knowledge-base/sales/deal.md', PAGE)).toEqual({
      href: `/knowledge/Sales%20Team/deal.md${DRAFT}`,
      newTab: true,
    });
  });

  it('a repository-form root link inside a whole-repository space stays in that repository', () => {
    const r = nav('~team-handbook~alice/draft', '/knowledge/Team%20Handbook/guide/access.md', DRAFT);
    expect(r.current.linkTarget('/knowledge-base/guide/other.md', 'knowledge-base/guide/access.md')).toEqual({
      href: `/knowledge/Team%20Handbook/guide/other.md${DRAFT}`,
      newTab: true,
    });
  });

  it('a rooted path into no space at all has no target', () => {
    expect(nav('main').current.linkTarget('/knowledge-base/Nowhere/x.md', PAGE)).toBeNull();
  });
});

describe('not taken as a space link', () => {
  it('a relative link whose resolved path starts with a space name stays in the reader’s repository', () => {
    // In the handbook (whole repository) a folder named `KnowledgeBase`; `KnowledgeBase` is also a space of the first repository.
    const r = nav('~team-handbook~main', '/knowledge/Team%20Handbook/guide.md');
    expect(r.current.linkTarget('KnowledgeBase/x.md', 'knowledge-base/guide.md')).toEqual({
      href: '/knowledge/Team%20Handbook/KnowledgeBase/x.md',
      newTab: true,
    });
    expect(r.current.linkTarget('./Sales Team/deal.md', 'knowledge-base/guide.md')).toEqual({
      href: '/knowledge/Team%20Handbook/Sales%20Team/deal.md',
      newTab: true,
    });
  });

  it('a relative link that climbs to a space name from the first repository is not sent to that space', () => {
    // `../Team Handbook/x.md` from KnowledgeBase/ resolves to `knowledge-base/Team Handbook/x.md` in the first repository.
    expect(nav('main').current.linkTarget('../../Team Handbook/x.md', PAGE)).toBeNull();
  });

  it('an app address link is untouched', () => {
    const r = nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    expect(r.current.linkTarget('/knowledge/Team%20Handbook/guide/access.md', PAGE)).toEqual({ href: HB_DEFAULT, newTab: true });
    expect(r.current.linkTarget(`/knowledge/Sales%20Team/deal.md${DRAFT}`, PAGE)).toEqual({
      href: `/knowledge/Sales%20Team/deal.md${DRAFT}`,
      newTab: true,
    });
  });
});
