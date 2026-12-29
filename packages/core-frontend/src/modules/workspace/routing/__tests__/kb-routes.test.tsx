import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { GitContext, type GitContextValue } from '../../../git/state/git.context';
import { WorkspaceContext } from '../../state/workspace.context';
import { makeWorkspaceFixture } from '../../__tests__/testFixtures';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';
import { nodeRoutes } from '../../../../__tests__/node-ids';
import {
  kbFileUrl,
  kbNodeUrl,
  kbNodeUrlOfFile,
  useAddressedFile,
  useCanonicalFileUrl,
  useFileNav,
  useNodeIdNav,
  resolveKbHref,
} from '../kb-routes';

// The server, for the two routes that say which file an id is.
const apiMock = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  authFetch: apiMock.authFetch,
}));
/** Says which ids the server has, per branch. */
function serve(nodes: Record<string, Record<string, string>>) {
  const routes = nodeRoutes(nodes);
  apiMock.authFetch.mockImplementation(routes.authFetch);
  return routes;
}

// Capture what openFile navigates to, and stand in for the address it reads
// the space and the branch out of.
const navigateMock = vi.hoisted(() => vi.fn());
const routerMock = vi.hoisted(() => ({ pathname: '/', search: '' }));
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useLocation: () => ({ pathname: routerMock.pathname, search: routerMock.search, hash: '', state: null, key: 'k' }),
}));

/** A space that is the whole of another repository, beside the three every deployment starts with. */
const HANDBOOK = spaceFixture({
  id: 'sp-handbook',
  name: 'Team Handbook',
  source: 'hexis',
  repositoryKey: 'team-handbook',
  defaultBranch: '~team-handbook~main',
  folder: '',
});

// `window.open` answering with a tab, as a browser does when it opens one.
// A link inside a file opens its target there and never navigates this tab.
let openMock: MockInstance<typeof window.open>;
let openedTab: { opener: unknown };
beforeEach(() => {
  navigateMock.mockClear();
  routerMock.search = '';
  serve({});
  openedTab = { opener: window };
  openMock = vi.spyOn(window, 'open').mockImplementation(() => openedTab as unknown as Window);
  // The first spaces are read on `main` here, so a file on `main` has an
  // address with no draft and one on `alice/draft` says its draft.
  configureSpaces([...firstSpaces('main'), HANDBOOK]);
});
afterEach(() => openMock.mockRestore());

function expectNewTab(url: string) {
  expect(openMock).toHaveBeenCalledWith(url, '_blank');
  expect(navigateMock).not.toHaveBeenCalled();
}

function gitOnBranch(branch: string): GitContextValue {
  return {
    status: { branch, hasUpstream: true, unmergedFromUpstream: false },
    branches: [],
    availability: 'ready',
    lastError: null,
    refreshStatus: async () => null,
    refreshBranches: async () => {},
    refreshRemote: async () => {},
    createBranch: async () => {},
    deleteBranch: async () => {},
    pull: async () => {},
    fetchForkBase: async () => null,
    fetchFileHistory: async () => [],
    fetchFileDiff: async () => '',
    fetchFileAtChange: async () => ({ baseline: null, current: null }),
    fetchFileComparison: async () => '',
  };
}

/**
 * `branch` is what git status reports; `pathname` and `search` are the address
 * the app is on. They agree except mid-switch, which is what the switch tests
 * below exercise. Default: an address that names no space, so the status is
 * the only branch there is.
 */
function renderNav(
  branch: string,
  kbDirName: string | null = 'knowledge-base',
  pathname = '/',
  search = '',
) {
  routerMock.pathname = pathname;
  routerMock.search = search;
  return renderHook(() => useFileNav(), {
    wrapper: ({ children }) => (
      <GitContext.Provider value={gitOnBranch(branch)}>
        <WorkspaceContext.Provider value={makeWorkspaceFixture({ kbDirName })}>
          {children}
        </WorkspaceContext.Provider>
      </GitContext.Provider>
    ),
  });
}

const DRAFT = '?draft=alice%2Fdraft';

describe('the address of a file', () => {
  it('names the space the file is in, and the branch only in a draft', () => {
    expect(kbFileUrl('main', 'knowledge-base/KnowledgeBase/How to get started.md')).toBe(
      '/knowledge/KnowledgeBase/How%20to%20get%20started.md',
    );
    expect(kbFileUrl('alice/draft', 'knowledge-base/KnowledgeBase/Plan.md')).toBe(`/knowledge/KnowledgeBase/Plan.md${DRAFT}`);
    expect(kbFileUrl('main', 'knowledge-base/Plugins/sales/mcp.json')).toBe('/skills-and-tools/Plugins/sales/mcp.json');
    expect(kbFileUrl('~team-handbook~main', 'knowledge-base/access.md')).toBe('/knowledge/Team%20Handbook/access.md');
    expect(kbFileUrl('~team-handbook~alice/draft', 'knowledge-base/access.md')).toBe(
      `/knowledge/Team%20Handbook/access.md${DRAFT}`,
    );
  });

  it('is none for a file in no space', () => {
    expect(kbFileUrl('main', 'knowledge-base/roles.yaml')).toBeNull();
    expect(kbFileUrl('main', 'knowledge-base/Data/Tickets/1.md')).toBeNull();
  });

  it('opens a node by its id as the one segment after a space of the same repository', () => {
    expect(kbNodeUrl('main', 'service-terms')).toBe('/knowledge/KnowledgeBase/service-terms');
    expect(kbNodeUrl('~team-handbook~main', 'welcome')).toBe('/knowledge/Team%20Handbook/welcome');
  });

  it('names a file that has an id by it, in the file\'s own space', () => {
    expect(kbNodeUrlOfFile('main', 'knowledge-base/Plugins/sales/terms.md', 'service-terms')).toBe(
      '/skills-and-tools/Plugins/service-terms',
    );
    expect(kbNodeUrlOfFile('alice/draft', 'knowledge-base/KnowledgeBase/Team/Plan.md', 'plan')).toBe(
      `/knowledge/KnowledgeBase/plan${DRAFT}`,
    );
    // A file in no space has no address, by its id either.
    expect(kbNodeUrlOfFile('main', 'knowledge-base/Data/Tickets/1.md', 'ticket-1')).toBeNull();
  });
});

describe('useCanonicalFileUrl: the link "copy link" gives', () => {
  function renderCanonical(branch: string, path: string) {
    return renderHook(() => useCanonicalFileUrl(path), {
      wrapper: ({ children }) => <GitContext.Provider value={gitOnBranch(branch)}>{children}</GitContext.Provider>,
    }).result;
  }

  it('is the id address once the file\'s id is known, and the path address until then', async () => {
    serve({ main: { 'copy-plan': 'knowledge-base/KnowledgeBase/Team/CopyPlan.md' } });
    const result = renderCanonical('main', 'knowledge-base/KnowledgeBase/Team/CopyPlan.md');
    expect(result.current).toBe(`${window.location.origin}/knowledge/KnowledgeBase/Team/CopyPlan.md`);
    await waitFor(() => expect(result.current).toBe(`${window.location.origin}/knowledge/KnowledgeBase/copy-plan`));
  });

  it('says the draft on the id address while in one', async () => {
    serve({ 'alice/draft': { 'copy-draft': 'knowledge-base/KnowledgeBase/Team/CopyDraft.md' } });
    const result = renderCanonical('alice/draft', 'knowledge-base/KnowledgeBase/Team/CopyDraft.md');
    await waitFor(() =>
      expect(result.current).toBe(`${window.location.origin}/knowledge/KnowledgeBase/copy-draft${DRAFT}`),
    );
  });

  it('stays the file\'s path address in its space for a file with no id', async () => {
    const { asked } = serve({});
    const first = renderCanonical('main', 'knowledge-base/KnowledgeBase/Team/NoId.md');
    const other = renderCanonical('~team-handbook~main', 'knowledge-base/access.md');
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(first.current).toBe(`${window.location.origin}/knowledge/KnowledgeBase/Team/NoId.md`);
    expect(other.current).toBe(`${window.location.origin}/knowledge/Team%20Handbook/access.md`);
  });

  it('says the draft while in one', () => {
    expect(renderCanonical('alice/draft', 'knowledge-base/KnowledgeBase/Team/Plan.md').current).toBe(
      `${window.location.origin}/knowledge/KnowledgeBase/Team/Plan.md${DRAFT}`,
    );
  });

  it('is none for a file in no space', () => {
    expect(renderCanonical('main', 'knowledge-base/roles.yaml').current).toBeNull();
  });
});

describe('useFileNav.openFile', () => {
  it('preserves a heading anchor on a path instead of encoding the #', () => {
    const { result } = renderNav('alice/draft');
    result.current.openFile('knowledge-base/KnowledgeBase/Node.md#goal');
    // The `#goal` survives as a real URL fragment, after the draft; only the path segments are encoded.
    expect(navigateMock).toHaveBeenCalledWith(`/knowledge/KnowledgeBase/Node.md${DRAFT}#goal`);
  });

  it('preserves a heading anchor on a file\'s own address, which keeps its own space and branch', () => {
    const { result } = renderNav('alice/draft');
    result.current.openFile('/knowledge/KnowledgeBase/GTM/NodeTypes/Bundle.md#status');
    // The address named the default branch: the draft this tab is in is not put on it.
    expect(navigateMock).toHaveBeenCalledWith('/knowledge/KnowledgeBase/GTM/NodeTypes/Bundle.md#status');
  });

  it('builds a file\'s own address again, so its encoding is the one the app writes', () => {
    const { result } = renderNav('alice/draft');
    result.current.openFile('/knowledge/team handbook/How to.md?draft=bob%2Ffix');
    expect(navigateMock).toHaveBeenCalledWith('/knowledge/Team%20Handbook/How%20to.md?draft=bob%2Ffix');
  });

  // The model sometimes mangles a citation by inserting a junk segment before
  // the KB dir (a blend of the branch + dir names). Self-heal by dropping
  // everything before the `<kbDirName>/` segment so the link still resolves.
  it('strips a hallucinated junk segment before the kbDirName', () => {
    const { result } = renderNav('main');
    result.current.openFile(
      'bevel-process-of-truth/knowledge-base/KnowledgeBase/Product/Knowledge/Bundles/functional/bdl-cpb-service-terms.md#id',
    );
    expect(navigateMock).toHaveBeenCalledWith(
      '/knowledge/KnowledgeBase/Product/Knowledge/Bundles/functional/bdl-cpb-service-terms.md#id',
    );
  });

  it('treats # in a filename as part of the path when told it IS a path', () => {
    const { result } = renderNav('alice/draft');
    // `openFile` parses link-shaped input, so `#` means "anchor" there.
    // `openWorkspacePath` is for real tree paths, where `#` is a character in
    // a filename and must be encoded, not split off.
    result.current.openWorkspacePath('knowledge-base/KnowledgeBase/Q#A.md');
    expect(navigateMock).toHaveBeenCalledWith(`/knowledge/KnowledgeBase/Q%23A.md${DRAFT}`);
  });

  it('asks the viewer for the editor through router state, never through the URL', () => {
    const { result } = renderNav('alice/draft');
    result.current.openWorkspacePath('knowledge-base/KnowledgeBase/Untitled.md', { edit: true });
    expect(navigateMock).toHaveBeenCalledWith(
      `/knowledge/KnowledgeBase/Untitled.md${DRAFT}`,
      { state: { startEditing: true, startEditingPath: 'knowledge-base/KnowledgeBase/Untitled.md' } },
    );
  });

  // A page's "Open in the platform", asked for from inside the page: a new
  // tab, which carries no router state, so the ask rides in the address.
  it('opens a page on its FILE PAGE in a new tab, by an address that asks for it', () => {
    const { result } = renderNav('main');
    result.current.openFilePage('knowledge-base/Skills/qa-bridge/view.html');
    expectNewTab('/skills-and-tools/Skills/qa-bridge/view.html?as=file');
  });

  it('asks for the file page beside the draft, in one query', () => {
    const { result } = renderNav('alice/draft');
    result.current.openFilePage('knowledge-base/Skills/qa-bridge/view.html');
    expectNewTab('/skills-and-tools/Skills/qa-bridge/view.html?draft=alice%2Fdraft&as=file');
  });

  it('opens a tree path verbatim even when a folder inside it is named like the kbDirName', () => {
    const { result } = renderNav('main');
    // A folder inside the space that happens to be named like the KB dir. The
    // junk-segment repair drops everything before that segment, rewriting this
    // to `knowledge-base/notes.md`: a different file, and one in no space.
    // A path that came from the tree is already correct and needs no repair.
    result.current.openWorkspacePath('knowledge-base/KnowledgeBase/knowledge-base/notes.md');
    expect(navigateMock).toHaveBeenCalledWith('/knowledge/KnowledgeBase/knowledge-base/notes.md');
  });

  it('goes nowhere for a file that is in no space: it has no address', () => {
    const { result } = renderNav('main');
    result.current.openFile('knowledge-base/roles.yaml');
    result.current.openWorkspacePath('knowledge-base/Data/Tickets/1.md');
    // `knowledge-base-backup` is NOT the repo dir: a segment-exact match, so nothing under it is in a space.
    result.current.openFile('knowledge-base-backup/KnowledgeBase/x.md');
    expect(navigateMock).not.toHaveBeenCalled();
    expect(openMock).not.toHaveBeenCalled();
  });
});

describe('useFileNav: no file open', () => {
  it('is the root of the space this tab is in, on its branch', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Team/Plan.md', DRAFT);
    result.current.closeFile();
    expect(navigateMock).toHaveBeenLastCalledWith(`/knowledge/KnowledgeBase${DRAFT}`);
    result.current.openWorkspacePath('', { replace: true });
    expect(navigateMock).toHaveBeenLastCalledWith(`/knowledge/KnowledgeBase${DRAFT}`, { replace: true });
  });

  it('is the Knowledge home when the address names no space', () => {
    const { result } = renderNav('main', 'knowledge-base', '/knowledge');
    result.current.closeFile();
    expect(navigateMock).toHaveBeenCalledWith('/knowledge');
  });
});

/**
 * The one grammar for a link or image destination. Link handlers and image
 * resolvers both go through it, so a case here is a case for every surface.
 */
describe('resolveKbHref', () => {
  const opts = { basePath: 'knowledge-base/KnowledgeBase/Sub/Foo.md', kbDirName: 'knowledge-base' };

  it('classifies an http(s) URL as external', () => {
    expect(resolveKbHref('https://example.com/a.png', opts)).toEqual({ kind: 'external' });
    expect(resolveKbHref('http://example.com/x.md', opts)).toEqual({ kind: 'external' });
  });

  it('classifies a protocol-relative URL as external', () => {
    expect(resolveKbHref('//cdn.example.com/a.png', opts)).toEqual({ kind: 'external' });
  });

  it('reads a file\'s own address into its branch, its workspace path and its anchor', () => {
    expect(resolveKbHref('/knowledge/KnowledgeBase/GTM/Bundle.md#status', opts)).toEqual({
      kind: 'workspace',
      branch: 'main',
      path: 'knowledge-base/KnowledgeBase/GTM/Bundle.md',
      hash: '#status',
    });
    expect(resolveKbHref('/skills-and-tools/Plugins/sales/mcp.json', opts)).toMatchObject({
      branch: 'main',
      path: 'knowledge-base/Plugins/sales/mcp.json',
    });
  });

  it('reads the draft an address names, and a space kept in another repository', () => {
    expect(resolveKbHref('/knowledge/KnowledgeBase/x.md?draft=alice%2Fdraft', opts)).toEqual({
      kind: 'workspace',
      branch: 'alice/draft',
      path: 'knowledge-base/KnowledgeBase/x.md',
      hash: '',
    });
    expect(resolveKbHref('/knowledge/Team%20Handbook/access.md?draft=alice%2Fdraft#who', opts)).toEqual({
      kind: 'workspace',
      branch: '~team-handbook~alice/draft',
      path: 'knowledge-base/access.md',
      hash: '#who',
    });
  });

  it('reads the root of a space as its folder', () => {
    expect(resolveKbHref('/knowledge/KnowledgeBase', opts)).toMatchObject({ branch: 'main', path: 'knowledge-base/KnowledgeBase' });
    expect(resolveKbHref('/knowledge/Team%20Handbook', opts)).toMatchObject({ branch: '~team-handbook~main', path: 'knowledge-base' });
  });

  it('repairs a junk segment before the kbDirName in a path a model wrote', () => {
    expect(resolveKbHref('/bevel-process-of-truth/knowledge-base/x.md', opts)).toEqual({
      kind: 'workspace',
      branch: null,
      path: 'knowledge-base/x.md',
      hash: '',
      rooted: true,
    });
  });

  it('resolves a relative destination against the base file, keeping the anchor', () => {
    expect(resolveKbHref('../NodeTypes/Process.md#goal', opts)).toEqual({
      kind: 'workspace',
      branch: null,
      path: 'knowledge-base/KnowledgeBase/NodeTypes/Process.md',
      hash: '#goal',
      rooted: false,
    });
    expect(resolveKbHref('./assets/shot.png', opts)).toEqual({
      kind: 'workspace',
      branch: null,
      path: 'knowledge-base/KnowledgeBase/Sub/assets/shot.png',
      hash: '',
      rooted: false,
    });
  });

  it('anchors a root-relative destination at the workspace root', () => {
    expect(resolveKbHref('/knowledge-base/assets/x.png', opts)).toMatchObject({
      kind: 'workspace',
      path: 'knowledge-base/assets/x.png',
    });
  });

  it('decodes percent-escapes, and leaves a malformed one as written', () => {
    expect(resolveKbHref('Some%20File.md', opts)).toMatchObject({
      path: 'knowledge-base/KnowledgeBase/Sub/Some File.md',
    });
    expect(resolveKbHref('100%.md', opts)).toMatchObject({
      path: 'knowledge-base/KnowledgeBase/Sub/100%.md',
    });
  });

  // Any scheme is external, not only the web ones: an app's own (`sms:`,
  // `geo:`, `x-devonthink-item:`) names no workspace file either. A bare
  // colon-name would read as a scheme too, but both sanitizers drop an href
  // with a scheme they do not know before the pipeline sees it; a path with a
  // segment before the colon is still a path.
  it('classifies any scheme as external, and keeps a colon inside a path segment', () => {
    for (const href of ['sms:555', 'geo:0,0', 'about:config', 'x-devonthink-item://abc']) {
      expect(resolveKbHref(href, opts)).toEqual({ kind: 'external' });
    }
    expect(resolveKbHref('./Notes: today.md', opts)).toMatchObject({
      kind: 'workspace',
      path: 'knowledge-base/KnowledgeBase/Sub/Notes: today.md',
    });
  });

  it('returns null for an empty destination', () => {
    expect(resolveKbHref('', opts)).toBeNull();
  });

  // Without a same-document row the empty location falls through to
  // `resolveRelativePath`, which drops the file segment off the base path: a
  // reader clicking a section link lands on the folder listing instead of
  // scrolling down the page they are on.
  it('resolves a bare anchor to the file it sits in, not to its parent folder', () => {
    expect(resolveKbHref('#overview', opts)).toEqual({
      kind: 'workspace',
      branch: null,
      path: 'knowledge-base/KnowledgeBase/Sub/Foo.md',
      hash: '#overview',
    });
  });

  // The junk-segment repair exists for a LINK a model may have mangled. An
  // image src is a path an author wrote, and the repair rewrites any path
  // whose later segment happens to equal the KB dir — so on a correctly
  // authored `./assets/knowledge-base/shot.png` it truncates a real path into
  // a 404 and the reader gets a placeholder where a picture belongs.
  it('leaves a path alone when the repair is off, even one with a kbDirName segment in it', () => {
    // A skill's own file, holding a picture in a folder the author happened to
    // name after the KB dir.
    const inSkill = { basePath: 'Skills/deploy/SKILL.md', kbDirName: 'knowledge-base' };
    const href = './assets/knowledge-base/shot.png';
    expect(resolveKbHref(href, { ...inSkill, repairMangledPath: false })).toEqual({
      kind: 'workspace',
      branch: null,
      path: 'Skills/deploy/assets/knowledge-base/shot.png',
      hash: '',
      rooted: false,
    });
    // The SAME destination with the repair on: everything before the later
    // `knowledge-base` segment is dropped and the picture 404s. Right for a
    // citation link a model mangled, wrong for a path its author wrote.
    expect(resolveKbHref(href, inSkill)).toEqual({
      kind: 'workspace',
      branch: null,
      path: 'knowledge-base/shot.png',
      hash: '',
      rooted: false,
    });
  });

  it('leaves a root-relative path alone when the repair is off', () => {
    const href = '/assets/knowledge-base/shot.png';
    expect(resolveKbHref(href, { ...opts, repairMangledPath: false })).toEqual({
      kind: 'workspace',
      branch: null,
      path: 'assets/knowledge-base/shot.png',
      hash: '',
      rooted: true,
    });
  });
});

describe('useFileNav.openLink', () => {
  it('opens a relative link inside the space, on the current branch, resolved against the file it sits in', () => {
    const { result } = renderNav('alice/draft');
    result.current.openLink('Some%20File.md#goal', 'knowledge-base/KnowledgeBase/Team/Foo.md');
    expectNewTab(`/knowledge/KnowledgeBase/Team/Some%20File.md${DRAFT}#goal`);
  });

  it('opens a relative link that climbs out of the space in the space that holds what it reaches', () => {
    const { result } = renderNav('main');
    result.current.openLink('../../Skills/deploy/SKILL.md', 'knowledge-base/KnowledgeBase/Team/Foo.md');
    expectNewTab('/skills-and-tools/Skills/deploy/SKILL.md');
  });

  it('opens nothing for a link that reaches a file in no space, and gives it no target', () => {
    const { result } = renderNav('main');
    const base = 'knowledge-base/KnowledgeBase/Foo.md';
    expect(result.current.linkTarget('../roles.yaml', base)).toBeNull();
    result.current.openLink('../roles.yaml', base);
    result.current.openLink('../roles.yaml', base, { newTab: true });
    expect(openMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  // The branch rule: a link keeps the branch its address names.
  it('keeps the space and the branch of a file\'s own address', () => {
    const { result } = renderNav('alice/draft');
    result.current.openLink('/knowledge/KnowledgeBase/x.md', 'knowledge-base/KnowledgeBase/Foo.md');
    expectNewTab('/knowledge/KnowledgeBase/x.md');
    openMock.mockClear();
    result.current.openLink('/knowledge/Team%20Handbook/access.md?draft=bob%2Ffix#who', 'knowledge-base/KnowledgeBase/Foo.md');
    expectNewTab('/knowledge/Team%20Handbook/access.md?draft=bob%2Ffix#who');
  });

  // A new tab the reader asked for (a modified or middle click a host had to
  // relay): every in-app destination opens in one at its plain address, a
  // section of this file included, and `onSection` does not scroll this tab.
  it('opens every in-app destination in a new tab when the reader asked for one', () => {
    const { result } = renderNav('alice/draft');
    const onSection = vi.fn();
    result.current.openLink('#goal', 'knowledge-base/KnowledgeBase/Foo.md', { newTab: true, onSection });
    expectNewTab(`/knowledge/KnowledgeBase/Foo.md${DRAFT}#goal`);
    openMock.mockClear();
    result.current.openLink('Other.md', 'knowledge-base/KnowledgeBase/Foo.md', { newTab: true, homeBranch: 'main', onSection });
    expectNewTab('/knowledge/KnowledgeBase/Other.md');
    expect(onSection).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  // Every caller reaches `openLink` by CANCELLING the browser's navigation
  // first — the HTML sandbox `preventDefault`s each anchor and posts the href
  // up, the frontmatter panel does the same. So "leave it to the browser" is
  // not deference here, it is a dead click.
  it('opens an external link in a new tab rather than dropping it', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { result } = renderNav('alice/draft');
    result.current.openLink('https://example.com/x.md', 'knowledge-base/KnowledgeBase/Foo.md');
    expect(open).toHaveBeenCalledWith('https://example.com/x.md', '_blank', 'noopener,noreferrer');
    expect(navigateMock).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('opens a mailto: link, which is external and openable', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { result } = renderNav('alice/draft');
    result.current.openLink('mailto:a@b.com', 'knowledge-base/KnowledgeBase/Foo.md');
    expect(open).toHaveBeenCalledWith('mailto:a@b.com', '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });

  // `window.open('javascript:…')` runs the script in a document that inherits
  // THIS page's origin. Agent HTML can call `bevel.navigate(anyString)`
  // directly, so the bridge is reachable with a string no sanitizer saw — the
  // allowlist is what keeps the sandbox a sandbox.
  it('refuses to open a javascript: destination, so the HTML sandbox stays sealed', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { result } = renderNav('alice/draft');
    result.current.openLink('javascript:alert(1)', 'knowledge-base/KnowledgeBase/Foo.md');
    expect(open).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('refuses a data: destination too', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { result } = renderNav('alice/draft');
    result.current.openLink('data:text/html,<script>x</script>', 'knowledge-base/KnowledgeBase/Foo.md');
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  // What a reader clicking a link WRITTEN IN AN HTML PAGE reaches: the
  // sanitizer now keeps those hrefs, the nav bridge cancels the click the
  // sandbox would not let the iframe make, and the address lands here.
  it('opens a page linked by a relative path, resolved against the linking page', () => {
    const { result } = renderNav('alice/draft');
    result.current.openLink('Board.html', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expectNewTab(`/knowledge/KnowledgeBase/Dashboards/Board.html${DRAFT}`);
  });

  it('opens a page up a folder and keeps its fragment', () => {
    const { result } = renderNav('alice/draft');
    result.current.openLink('../Reports/Q3.html#totals', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expectNewTab(`/knowledge/KnowledgeBase/Reports/Q3.html${DRAFT}#totals`);
  });

  // A link to a page nobody wrote is still a navigation: the route goes to
  // that path and `FileRoute` answers with its own "File not found" screen,
  // exactly as it does for a mistyped URL. Resolution does not second-guess
  // whether the file is there.
  it('navigates to a page that does not exist, leaving not-found to the route', () => {
    const { result } = renderNav('alice/draft');
    result.current.openLink('Missing.html', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expectNewTab(`/knowledge/KnowledgeBase/Dashboards/Missing.html${DRAFT}`);
  });

  // Generated markup writes an href on its own line, and `sanitizeAgentHtml`
  // keeps it by reading past the padding. The resolver has to read past the
  // same padding or the kept link lands on a filename with spaces in it.
  it('resolves a page link written on its own line, padding and all', () => {
    const { result } = renderNav('alice/draft');
    result.current.openLink('\n      Board.html\n    ', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expectNewTab(`/knowledge/KnowledgeBase/Dashboards/Board.html${DRAFT}`);
  });

  it('resolves a padded address as an address, not a relative path', () => {
    const { result } = renderNav('alice/draft');
    result.current.openLink(
      '  /knowledge/KnowledgeBase/Reports/Q3.html?draft=bob%2Fmain#totals  ',
      'knowledge-base/KnowledgeBase/Dashboards/a.html',
    );
    expectNewTab('/knowledge/KnowledgeBase/Reports/Q3.html?draft=bob%2Fmain#totals');
  });

  it('keeps a padded same-document anchor on the file it sits in', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Dashboards/a.html', DRAFT);
    result.current.openLink('  #goal  ', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expect(navigateMock).toHaveBeenCalledWith(`/knowledge/KnowledgeBase/Dashboards/a.html${DRAFT}#goal`);
    expect(openMock).not.toHaveBeenCalled();
  });

  // `window.open` would strip the padding itself, but the address handed over
  // is the one the allowlist approved, so it goes over clean.
  it('opens a padded external link at the address it names', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { result } = renderNav('alice/draft');
    result.current.openLink('\n  https://example.com/docs\n', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expect(open).toHaveBeenCalledWith('https://example.com/docs', '_blank', 'noopener,noreferrer');
    expect(navigateMock).not.toHaveBeenCalled();
    open.mockRestore();
  });

  // A section link is a scroll, not a navigation to somewhere else.
  it('keeps a same-document anchor on the file it sits in', () => {
    const { result } = renderNav('main', 'knowledge-base', '/knowledge/KnowledgeBase/Team/Foo.md');
    result.current.openLink('#overview', 'knowledge-base/KnowledgeBase/Team/Foo.md');
    expect(navigateMock).toHaveBeenCalledWith('/knowledge/KnowledgeBase/Team/Foo.md#overview');
    expect(openMock).not.toHaveBeenCalled();
  });

  // The section link moves this tab by its fragment ONLY: the draft and full
  // screen (`?fullscreen=1`) stay on.
  it('scrolls a section link in place on this tab\'s own address, query kept', () => {
    const search = `${DRAFT}&fullscreen=1`;
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Team/Foo.md', search);
    result.current.openLink('Foo.md#overview', 'knowledge-base/KnowledgeBase/Team/Foo.md');
    expect(navigateMock).toHaveBeenCalledWith(`/knowledge/KnowledgeBase/Team/Foo.md${search}#overview`);
    expect(openMock).not.toHaveBeenCalled();
  });

  // The same file on ANOTHER branch is another file.
  it('opens the same path on another branch in a new tab', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    // The address written in the page names no draft: the default branch.
    result.current.openLink('/knowledge/KnowledgeBase/Team/Foo.md#overview', 'knowledge-base/KnowledgeBase/Team/Foo.md');
    expectNewTab('/knowledge/KnowledgeBase/Team/Foo.md#overview');
  });

  it('in full screen, opens another file at its plain address and leaves this tab alone', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Dashboards/a.html', `${DRAFT}&fullscreen=1`);
    result.current.openLink('../Team/Plan.md', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expectNewTab(`/knowledge/KnowledgeBase/Team/Plan.md${DRAFT}`);
  });

  // The new tab is the app's own page, opened without `noopener` only so a
  // refusal can be told from a success; the opener is cut the same moment.
  it('severs the new tab\'s opener', () => {
    const { result } = renderNav('alice/draft');
    result.current.openLink('Board.html', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expect(openedTab.opener).toBeNull();
  });

  it('reports a tab the browser refused to open, rather than swallowing the click', () => {
    openMock.mockImplementation(() => null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderNav('main');
    result.current.openLink('Board.html', 'knowledge-base/KnowledgeBase/Dashboards/a.html');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('/knowledge/KnowledgeBase/Dashboards/Board.html'));
    expect(navigateMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // What an anchor carries is what the click opens.
  it('answers linkTarget with the address and the tab openLink uses', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    expect(result.current.linkTarget('Other.md', 'knowledge-base/KnowledgeBase/Team/Foo.md')).toEqual({
      href: `/knowledge/KnowledgeBase/Team/Other.md${DRAFT}`,
      newTab: true,
    });
    expect(result.current.linkTarget('#a', 'knowledge-base/KnowledgeBase/Team/Foo.md')).toEqual({
      href: `/knowledge/KnowledgeBase/Team/Foo.md${DRAFT}#a`,
      newTab: false,
    });
    expect(result.current.linkTarget('https://example.com', 'knowledge-base/KnowledgeBase/Team/Foo.md')).toBeNull();
  });

  // The skill page reads its files from the default branch whatever is
  // checked out: told so, a relative link opens there, and a link to the
  // file itself is still a section of this tab.
  it('resolves a relative link on the home branch it is told the file was read from', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/skills-and-tools/plugins/sales');
    const base = 'knowledge-base/Skills/newsletter/SKILL.md';
    expect(result.current.linkTarget('ref.md', base, 'main')).toEqual({
      href: '/skills-and-tools/Skills/newsletter/ref.md',
      newTab: true,
    });
    expect(result.current.linkTarget('SKILL.md#steps', base, 'main')).toEqual({
      href: '/skills-and-tools/plugins/sales#steps',
      newTab: false,
    });
    result.current.openLink('ref.md', base, { homeBranch: 'main' });
    expectNewTab('/skills-and-tools/Skills/newsletter/ref.md');
  });

  // A host whose address does not scroll to a fragment (an HTML page's frame,
  // the skill page) takes a section link itself: handed the fragment, while
  // this tab stays where it is. Another file still opens a new tab.
  it('hands a section link to the host that scrolls it, and moves nothing', () => {
    const { result } = renderNav('main', 'knowledge-base', '/knowledge/KnowledgeBase/Dashboards/Roadmap.html');
    const base = 'knowledge-base/KnowledgeBase/Dashboards/Roadmap.html';
    const onSection = vi.fn();
    result.current.openLink('Roadmap.html#q3', base, { onSection });
    result.current.openLink('/knowledge/KnowledgeBase/Dashboards/Roadmap.html#q4', base, { onSection });
    expect(onSection.mock.calls).toEqual([['#q3'], ['#q4']]);
    expect(navigateMock).not.toHaveBeenCalled();
    result.current.openLink('Board.html#q3', base, { onSection });
    expect(onSection).toHaveBeenCalledTimes(2);
    expectNewTab('/knowledge/KnowledgeBase/Dashboards/Board.html#q3');
  });
});

/**
 * A tree click during a branch switch. `git.status.branch` reports the branch
 * being LEFT until the destination workspace bootstraps and answers, so a
 * click built from it landed the user back on the branch they were leaving —
 * the switch appearing to undo itself. The address is the authority for which
 * branch is on screen, so the click follows it.
 */
describe('useFileNav: which branch a click lands on', () => {
  it('opens on the branch the address is switching TO, not the one git status still reports', () => {
    // The address names no draft: the space's default branch. The status still says the draft.
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Old.md');
    result.current.openFile('knowledge-base/KnowledgeBase/New.md');
    expect(navigateMock).toHaveBeenCalledWith('/knowledge/KnowledgeBase/New.md');
  });

  it('follows the address into a draft the status has not reached yet', () => {
    const { result } = renderNav('main', 'knowledge-base', '/knowledge/KnowledgeBase/Old.md', DRAFT);
    result.current.openFile('knowledge-base/KnowledgeBase/New.md');
    expect(navigateMock).toHaveBeenCalledWith(`/knowledge/KnowledgeBase/New.md${DRAFT}`);
  });

  it('decodes the draft exactly once', () => {
    // `alice%2Fdraft` would prove nothing: decoding it twice gives the same
    // `alice/draft` as decoding it once. This name survives a second decode
    // visibly: once gives `alice%25`, which is written back as below; twice
    // gives `alice%`, which would be written back as `alice%25`.
    const { result } = renderNav('main', 'knowledge-base', '/knowledge/KnowledgeBase/Old.md', '?draft=alice%2525');
    result.current.openFile('knowledge-base/KnowledgeBase/New.md');
    expect(navigateMock).toHaveBeenCalledWith('/knowledge/KnowledgeBase/New.md?draft=alice%2525');
  });

  it('a relative link during the same switch also follows the address', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Old.md');
    result.current.openLink('./New.md', 'knowledge-base/KnowledgeBase/Old.md');
    expectNewTab('/knowledge/KnowledgeBase/New.md');
  });

  it('falls back to git status off a space, where the address names no branch', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/skills-and-tools/plugins/sales');
    result.current.openFile('knowledge-base/KnowledgeBase/New.md');
    expect(navigateMock).toHaveBeenCalledWith(`/knowledge/KnowledgeBase/New.md${DRAFT}`);
  });
});

/**
 * An id-link is a link inside a file too. The new tab gets the node's id
 * address and resolves it there (it answers not-found for an id the reader
 * cannot see), so the tab opens inside the click rather than after a round
 * trip, at the address a middle-click on the same anchor would open.
 */
describe('useNodeIdNav', () => {
  function renderNodeNav(pathname: string, search = '') {
    routerMock.pathname = pathname;
    routerMock.search = search;
    return renderHook(() => useNodeIdNav(), {
      wrapper: ({ children }) => (
        <GitContext.Provider value={gitOnBranch('alice/draft')}>
          <WorkspaceContext.Provider value={makeWorkspaceFixture({ kbDirName: 'knowledge-base' })}>
            {children}
          </WorkspaceContext.Provider>
        </GitContext.Provider>
      ),
    });
  }

  it('opens another node in a new tab at its id address on this space, heading kept', () => {
    const { result } = renderNodeNav('/knowledge/KnowledgeBase/Team/Foo.md', DRAFT);
    result.current.openNodeId('plan-node#goal');
    expectNewTab('/knowledge/KnowledgeBase/plan-node?draft=alice%2Fdraft#goal');
  });

  it('stands the id on the space the link was written in, in Skills & Tools too', () => {
    const { result } = renderNodeNav('/skills-and-tools/Plugins/sales/skills/pitch/SKILL.md');
    expect(result.current.nodeIdTarget('plan-node')).toEqual({ href: '/skills-and-tools/Plugins/plan-node', newTab: true });
  });

  it('in full screen, opens the plain id address and leaves this tab alone', () => {
    const { result } = renderNodeNav('/knowledge/KnowledgeBase/Team/Foo.md', '?fullscreen=1');
    result.current.openNodeId('plan-node');
    expectNewTab('/knowledge/KnowledgeBase/plan-node');
  });

  it('scrolls a link to the node whose id address this tab is at in place, with no id told', () => {
    const { result } = renderNodeNav('/knowledge/KnowledgeBase/foo-node', '?fullscreen=1');
    expect(result.current.nodeIdTarget('foo-node#goal')).toEqual({
      href: '/knowledge/KnowledgeBase/foo-node?fullscreen=1#goal',
      newTab: false,
    });
    expect(result.current.nodeIdTarget('plan-node')).toEqual({ href: '/knowledge/KnowledgeBase/plan-node', newTab: true });
  });

  // A tab still on the file's path address is told the node by its id.
  // A link to it stays in place; any other id is a new tab.
  it('scrolls a link to the node on screen in place, address and query kept, when told its id', () => {
    const path = '/knowledge/KnowledgeBase/Team/Foo.md';
    const { result } = renderNodeNav(path, '?fullscreen=1');
    expect(result.current.nodeIdTarget('foo-node#goal', 'foo-node')).toEqual({
      href: `${path}?fullscreen=1#goal`,
      newTab: false,
    });
    result.current.openNodeId('foo-node#goal', 'foo-node');
    expect(navigateMock).toHaveBeenCalledWith(`${path}?fullscreen=1#goal`);
    expect(openMock).not.toHaveBeenCalled();
    navigateMock.mockClear();
    result.current.openNodeId('plan-node', 'foo-node');
    expectNewTab('/knowledge/KnowledgeBase/plan-node');
  });

  // A host whose address has no heading scroll (the skill page) is handed
  // the fragment of a link to its own node and scrolls itself; the tab does
  // not move. A link to any other node still opens a new tab.
  it('hands a link to the node on screen to onSection, and moves nothing', () => {
    const { result } = renderNodeNav('/skills-and-tools/Skills/newsletter/SKILL.md');
    const onSection = vi.fn();
    result.current.openNodeId('newsletter#steps', 'newsletter', { onSection });
    expect(onSection).toHaveBeenCalledWith('#steps');
    expect(navigateMock).not.toHaveBeenCalled();
    expect(openMock).not.toHaveBeenCalled();
    result.current.openNodeId('plan-node#goal', 'newsletter', { onSection });
    expect(onSection).toHaveBeenCalledTimes(1);
    expectNewTab('/skills-and-tools/Skills/plan-node#goal');
  });

  // A host that read its file from another branch than this tab's (the skill
  // page reads the default branch while a draft is checked out) names it,
  // and the id resolves there, on the click and on the anchor alike. Off a
  // space, the id stands on the first space of that branch's repository.
  it('opens an id on the branch its file was read from when told one', () => {
    const { result } = renderNodeNav('/skills-and-tools/plugins/sales');
    expect(result.current.nodeIdTarget('plan-node#goal', null, 'main')).toEqual({
      href: '/knowledge/KnowledgeBase/plan-node#goal',
      newTab: true,
    });
    result.current.openNodeId('plan-node#goal', null, { homeBranch: 'main' });
    expectNewTab('/knowledge/KnowledgeBase/plan-node#goal');
  });

  it('gives an id no target when its repository has no space to stand on', () => {
    const { result } = renderNodeNav('/knowledge');
    expect(result.current.nodeIdTarget('plan-node', null, '~elsewhere~main')).toBeNull();
    result.current.openNodeId('plan-node', null, { homeBranch: '~elsewhere~main' });
    expect(openMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });
});

/**
 * One segment after the space, spelled like an id, is asked as an id first.
 * It is the file or folder it also spells only when nobody has that id.
 */
describe('useAddressedFile: the file an address names', () => {
  function renderAddressed(pathname: string, search = '', correct = true) {
    routerMock.pathname = pathname;
    routerMock.search = search;
    return renderHook(() => useAddressedFile({ correct })).result;
  }

  it('is the path the address spells when it is no id, and nothing is asked', () => {
    const { asked } = serve({});
    expect(renderAddressed('/knowledge/KnowledgeBase/Team/Plan.md').current).toEqual({
      path: 'knowledge-base/KnowledgeBase/Team/Plan.md',
      id: null,
      resolving: false,
    });
    expect(renderAddressed('/knowledge/KnowledgeBase/Readme.md').current.path).toBe('knowledge-base/KnowledgeBase/Readme.md');
    expect(renderAddressed('/knowledge/KnowledgeBase').current).toEqual({ path: '', id: null, resolving: false });
    expect(asked).toEqual([]);
  });

  it('is the file the server says an id is, and is not known while it is asked', async () => {
    serve({ main: { 'addr-plan': 'knowledge-base/KnowledgeBase/Team/AddrPlan.md' } });
    const result = renderAddressed('/knowledge/KnowledgeBase/addr-plan');
    expect(result.current).toEqual({ path: '', id: null, resolving: true });
    await waitFor(() =>
      expect(result.current).toEqual({ path: 'knowledge-base/KnowledgeBase/Team/AddrPlan.md', id: 'addr-plan', resolving: false }),
    );
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('asks the draft the address names', async () => {
    const { asked } = serve({ 'alice/draft': { 'addr-draft': 'knowledge-base/KnowledgeBase/Draft.md' } });
    const result = renderAddressed('/knowledge/KnowledgeBase/addr-draft', DRAFT);
    await waitFor(() => expect(result.current.path).toBe('knowledge-base/KnowledgeBase/Draft.md'));
    expect(asked).toEqual(['alice/draft resolve-id addr-draft']);
  });

  it('is the folder or file the segment also spells when nobody has that id', async () => {
    const { asked } = serve({});
    const result = renderAddressed('/knowledge/KnowledgeBase/guides');
    await waitFor(() =>
      expect(result.current).toEqual({ path: 'knowledge-base/KnowledgeBase/guides', id: null, resolving: false }),
    );
    // Every repository was asked before the path was taken.
    expect(asked).toEqual(['main resolve-id guides', '~team-handbook~main resolve-id guides']);
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('puts an id written under the wrong space on the space its file is in, keeping the query', async () => {
    serve({ main: { 'addr-terms': 'knowledge-base/Plugins/sales/terms.md' } });
    const result = renderAddressed('/knowledge/KnowledgeBase/addr-terms', '?fullscreen=1');
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith('/skills-and-tools/Plugins/addr-terms?fullscreen=1', {
        replace: true,
        state: null,
      }),
    );
    // Same repository: the file is there to be read while the address is put right.
    expect(result.current.path).toBe('knowledge-base/Plugins/sales/terms.md');
  });

  it('finds an id kept in another repository and leaves the draft behind, which is a branch of this one', async () => {
    serve({ '~team-handbook~main': { 'addr-welcome': 'knowledge-base/welcome.md' } });
    const result = renderAddressed('/knowledge/KnowledgeBase/addr-welcome', DRAFT);
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith('/knowledge/Team%20Handbook/addr-welcome', { replace: true, state: null }),
    );
    // Nothing of that repository can be read on this branch.
    expect(result.current).toEqual({ path: '', id: null, resolving: true });
  });

  it('only reads: a reader of the address that is no route moves nothing', async () => {
    serve({ main: { 'addr-read': 'knowledge-base/Plugins/sales/read.md' } });
    const result = renderAddressed('/knowledge/KnowledgeBase/addr-read', '', false);
    await waitFor(() => expect(result.current.path).toBe('knowledge-base/Plugins/sales/read.md'));
    expect(navigateMock).not.toHaveBeenCalled();
  });
});

/**
 * The app's own navigation is not a link inside a file: the tree, the tabs,
 * search and the library open in place, through `openFile` and
 * `openWorkspacePath`, in full screen or not.
 */
describe('useFileNav: the app\'s own navigation stays in this tab', () => {
  it('opens a tree path in place', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Old.md', `${DRAFT}&fullscreen=1`);
    result.current.openWorkspacePath('knowledge-base/KnowledgeBase/New.md');
    expect(navigateMock).toHaveBeenCalledWith(`/knowledge/KnowledgeBase/New.md${DRAFT}`);
    expect(openMock).not.toHaveBeenCalled();
  });

  it('opens a tab\'s file in place', () => {
    const { result } = renderNav('alice/draft', 'knowledge-base', '/knowledge/KnowledgeBase/Old.md', DRAFT);
    result.current.openFile('knowledge-base/KnowledgeBase/New.md');
    expect(navigateMock).toHaveBeenCalledWith(`/knowledge/KnowledgeBase/New.md${DRAFT}`);
    expect(openMock).not.toHaveBeenCalled();
  });
});
