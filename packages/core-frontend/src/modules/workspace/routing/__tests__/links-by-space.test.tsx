import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { renderHook } from '@testing-library/react';
import { GitContext, type GitContextValue } from '../../../git/state/git.context';
import { WorkspaceContext } from '../../state/workspace.context';
import { makeWorkspaceFixture } from '../../__tests__/testFixtures';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';
import { useFileNav } from '../kb-routes';
import { configureSpaceAddresses } from '../../../spaces';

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

  // Was pin F1. Accepted (lead): `<kb folder>/<Space>/…` with NO leading slash is an
  // ordinary relative link, resolved against the linking page's folder (82cddc33d);
  // the root form is the one with the slash.
  it('the bare form knowledge-base/<Space>/… is a relative link from the page', () => {
    expect(nav('main').current.linkTarget('knowledge-base/Team Handbook/guide/access.md', PAGE)).toMatchObject({
      href: '/knowledge/KnowledgeBase/Team/knowledge-base/Team%20Handbook/guide/access.md',
    });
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

describe('a rooted link WITHOUT the kb folder in front names a space the same way', () => {
  it('another repository’s space, from the default branch and from a draft', () => {
    expect(nav('main').current.linkTarget('/Team Handbook/guide/access.md', PAGE)).toEqual({ href: HB_DEFAULT, newTab: true });
    expect(nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT).current.linkTarget('/Team Handbook/guide/access.md', PAGE)).toEqual({
      href: HB_DEFAULT,
      newTab: true,
    });
  });

  it('a space of the same repository, on the default branch and on the reader’s draft', () => {
    expect(nav('main').current.linkTarget('/Sales Team/deal.md', PAGE)).toEqual({ href: '/knowledge/Sales%20Team/deal.md', newTab: true });
    const r = nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    expect(r.current.linkTarget('/Sales Team/deal.md#terms', PAGE)).toEqual({
      href: `/knowledge/Sales%20Team/deal.md${DRAFT}#terms`,
      newTab: true,
    });
    r.current.openLink('/Sales Team/deal.md', PAGE, { newTab: true });
    expect(openMock).toHaveBeenCalledWith(`/knowledge/Sales%20Team/deal.md${DRAFT}`, '_blank');
  });

  it('the two forms lead to the same address', () => {
    const r = nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    expect(r.current.linkTarget('/Sales Team/deal.md', PAGE)).toEqual(r.current.linkTarget('/knowledge-base/Sales Team/deal.md', PAGE));
    expect(r.current.linkTarget('/Team Handbook/guide/access.md', PAGE)).toEqual(r.current.linkTarget('/knowledge-base/Team Handbook/guide/access.md', PAGE));
  });
});

/**
 * `AppRegistry.outsideSpaces`: a distribution has pages for nodes in no space
 * (`Nodes/<kind>/<id>`). The shell hands its `addressOf` to the addresses
 * (`configureSpaceAddresses({ outside })`), which `linkedFileUrl` asks for a
 * rooted link that names no space.
 */
describe('a rooted link to a node in no space', () => {
  const ticketPage = (path: string) => (path.startsWith('Nodes/') ? `/tickets/${path.split('/').at(-1)}` : null);
  const addressOf = vi.fn(ticketPage);
  beforeEach(() => {
    addressOf.mockReset().mockImplementation(ticketPage);
    configureSpaceAddresses({ outside: addressOf });
  });
  afterEach(() => configureSpaceAddresses({ outside: undefined }));

  it.each([['/Nodes/ticket/login-slow'], ['/knowledge-base/Nodes/ticket/login-slow']])(
    '%s leads to the page the distribution names, asked without the kb folder',
    (href) => {
      expect(nav('main').current.linkTarget(href, PAGE)).toEqual({ href: '/tickets/login-slow', newTab: true });
      expect(addressOf).toHaveBeenCalledWith('Nodes/ticket/login-slow');
    },
  );

  it('keeps its fragment, from a draft too, and openLink opens it in a new tab', () => {
    const r = nav('alice/draft', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    expect(r.current.linkTarget('/Nodes/ticket/login-slow#steps', PAGE)).toEqual({ href: '/tickets/login-slow#steps', newTab: true });
    r.current.openLink('/knowledge-base/Nodes/ticket/login-slow', PAGE, { newTab: true });
    expect(openMock).toHaveBeenCalledWith('/tickets/login-slow', '_blank');
  });

  it('a space wins over it: a path that names a space is never asked of the distribution', () => {
    addressOf.mockImplementation(() => '/tickets/anything');
    expect(nav('main').current.linkTarget('/Sales Team/deal.md', PAGE)).toEqual({ href: '/knowledge/Sales%20Team/deal.md', newTab: true });
    expect(nav('main').current.linkTarget('/knowledge-base/Sales Team/deal.md', PAGE)).toEqual({ href: '/knowledge/Sales%20Team/deal.md', newTab: true });
    expect(addressOf).not.toHaveBeenCalled();
  });

  it('a path the distribution does not know, in no space, has no target', () => {
    expect(nav('main').current.linkTarget('/Nowhere/x.md', PAGE)).toBeNull();
    expect(addressOf).toHaveBeenCalledWith('Nowhere/x.md');
  });

  it('a relative link is not asked of it: it stays in the reader’s repository', () => {
    expect(nav('main').current.linkTarget('Nodes/ticket/login-slow', PAGE)).toEqual({
      href: '/knowledge/KnowledgeBase/Team/Nodes/ticket/login-slow',
      newTab: true,
    });
    expect(addressOf).not.toHaveBeenCalled();
  });

  it('without a distribution that has such pages, the link has no target', () => {
    configureSpaceAddresses({ outside: undefined });
    expect(nav('main').current.linkTarget('/Nodes/ticket/login-slow', PAGE)).toBeNull();
  });
});
