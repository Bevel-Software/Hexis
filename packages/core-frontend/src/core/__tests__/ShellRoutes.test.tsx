import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, createRoutesFromChildren, useLocation, useNavigationType, type RouteObject } from 'react-router-dom';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { ShellRoutes } from '../CoreAppShell';
import { registrySettingsPages } from '../../modules/settings';
import { FullScreenCover } from '../../modules/workspace/components/FullScreenView';
import { AppRegistryContext, makeRegistry, type AdminMenuItem, type AppDef } from '../registry';
import { nodeRoutes } from '../../__tests__/node-ids';
import { PERSONAL_SPACE_ROUTE } from '../../modules/spaces';
import { configureSpaces, firstSpaces, spaceFixture } from '../../__tests__/space-addresses';

// The server, for the route that says which file an id is.
const apiMock = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  authFetch: apiMock.authFetch,
}));
/** Says which ids the server has, per branch. */
function serve(nodes: Record<string, Record<string, string>>) {
  const routes = nodeRoutes(nodes);
  apiMock.authFetch.mockImplementation(routes.authFetch);
  return routes;
}

// The /secrets standalone page fetches on mount — stub its data layer so the
// route can render without a network. (The other standalone pages are not
// visited by these tests. Any future test that visits /account, /tools,
// /user-accounts or /roles-and-members needs that page's data layer mocked
// here too — they all now share the SettingsLayout route, but each still
// fetches its own.)
vi.mock('../../modules/secrets-vault/services/secrets.api', () => ({
  listSecrets: vi.fn(async () => []),
  createOAuthSecret: vi.fn(async () => {}),
  deleteSecret: vi.fn(async () => {}),
  startOAuth: vi.fn(async () => ''),
}));
vi.mock('../../modules/secrets-vault/services/tool-secrets.api', () => ({
  listToolSecrets: vi.fn(async () => []),
  setAdminVar: vi.fn(async () => {}),
  setUserVar: vi.fn(async () => {}),
  setOAuthClientSecret: vi.fn(async () => {}),
  deleteAdminVar: vi.fn(async () => {}),
  deleteUserVar: vi.fn(async () => {}),
}));
// The change-request address opens the request by number; the fetch is
// stubbed so the route can render without a network, and the view is the
// stand-in below — the route table is what is under test.
vi.mock('../../modules/git/services/pr.api', () => ({
  getPullRequest: vi.fn(async (num: number) => ({ number: num, title: `Request `, author: { login: 'bot' } })),
  listPullRequestsForMe: vi.fn(async () => []),
  listMyPullRequests: vi.fn(async () => []),
}));
vi.mock('../../modules/change-requests/components/ChangeRequestDialog', () => ({
  ChangeRequestDialog: ({ cr }: { cr: { number: number } }) => <div data-testid="cr-dialog">{cr.number}</div>,
}));

/** Exposes the router's current pathname so redirects can be asserted. */
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="pathname">{location.pathname}</div>;
}

// Stub app surfaces — the route table is what's under test, not the panes.
const apps: AppDef[] = [
  {
    id: 'knowledge',
    label: 'Knowledge',
    path: '/knowledge',
    order: 10,
    element: <div data-testid="knowledge-surface" />,
  },
  {
    id: 'skills-tools',
    label: 'Skills & Tools',
    path: '/skills-and-tools',
    order: 20,
    element: <div data-testid="skills-surface" />,
  },
];

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ShellRoutes apps={apps} />
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe('ShellRoutes', () => {
  it('redirects / to /knowledge and renders the Knowledge surface', () => {
    renderAt('/');
    expect(screen.getByTestId('pathname')).toHaveTextContent(/^\/knowledge$/);
    expect(screen.getByTestId('knowledge-surface')).toBeInTheDocument();
  });

  it('sends an unknown URL into the catch-all → /knowledge', () => {
    renderAt('/no-such-page/at-all');
    expect(screen.getByTestId('pathname')).toHaveTextContent(/^\/knowledge$/);
    expect(screen.getByTestId('knowledge-surface')).toBeInTheDocument();
  });

  it('keeps a file of a Knowledge space inside the Knowledge surface', () => {
    renderAt('/knowledge/KnowledgeBase/SomeFile.md');
    expect(screen.getByTestId('pathname')).toHaveTextContent('/knowledge/KnowledgeBase/SomeFile.md');
    expect(screen.getByTestId('knowledge-surface')).toBeInTheDocument();
  });

  it('keeps a file of a Skills & Tools space inside the Skills & Tools surface', () => {
    renderAt('/skills-and-tools/Plugins/sales/mcp.json');
    expect(screen.getByTestId('pathname')).toHaveTextContent('/skills-and-tools/Plugins/sales/mcp.json');
    expect(screen.getByTestId('skills-surface')).toBeInTheDocument();
  });

  it('renders the Skills & Tools surface at /skills-and-tools', () => {
    renderAt('/skills-and-tools');
    expect(screen.getByTestId('pathname')).toHaveTextContent(/^\/skills-and-tools$/);
    expect(screen.getByTestId('skills-surface')).toBeInTheDocument();
  });

  it('keeps a tool deep link inside the Skills & Tools surface', () => {
    // The app owns everything under `/skills-and-tools/*`, so its nested
    // routes (the tool page, the plugin pages) must not fall into the shell's
    // catch-all on a cold load or a refresh.
    renderAt('/skills-and-tools/tools/heyreach');
    expect(screen.getByTestId('pathname')).toHaveTextContent(
      /^\/skills-and-tools\/tools\/heyreach$/,
    );
    expect(screen.getByTestId('skills-surface')).toBeInTheDocument();
  });

  it('renders the standalone Secrets page at /secrets without redirecting', async () => {
    renderAt('/secrets');
    expect(screen.getByTestId('pathname')).toHaveTextContent(/^\/secrets$/);
    expect(await screen.findByRole('heading', { name: 'Secrets' })).toBeInTheDocument();
    expect(screen.queryByTestId('knowledge-surface')).not.toBeInTheDocument();
  });

  // The pathless SettingsLayout wraps the settings routes only. Both cases
  // below deliberately need NO providers: the layout reads AdminContext
  // directly rather than through useAdmin(), which would throw here.
  it('keeps the settings nav on screen at /secrets', async () => {
    renderAt('/secrets');
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByRole('link', { name: 'Secrets' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  // Guards the one-sidebar invariant where it is actually enforced — the route
  // table. Settings and the app surfaces are exclusive siblings, so they can
  // never both mount a frame carrying the same DOM id.
  it('does not wrap an app surface in the settings layout', () => {
    renderAt('/knowledge/KnowledgeBase');
    expect(screen.queryByRole('navigation', { name: 'Settings' })).toBeNull();
    expect(screen.getByTestId('knowledge-surface')).toBeInTheDocument();
  });
});

describe('ShellRoutes — the change-request address', () => {
  // The link the backend builds for every change request. It used to fall
  // into the catch-all and land on Knowledge with nothing open.
  it('opens the request at /change-requests/<number> instead of redirecting', async () => {
    renderAt('/change-requests/276');
    expect(screen.getByTestId('pathname')).toHaveTextContent(/^\/change-requests\/276$/);
    expect(await screen.findByTestId('cr-dialog')).toHaveTextContent('276');
    expect(screen.queryByTestId('knowledge-surface')).not.toBeInTheDocument();
  });
});

/** The whole address, and how the router got there. */
function AddressProbe() {
  const { pathname, search, hash } = useLocation();
  return (
    <>
      <div data-testid="address">{pathname + search + hash}</div>
      <div data-testid="navigation">{useNavigationType()}</div>
    </>
  );
}

function renderConnect(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <FullScreenCover>
        <ShellRoutes apps={apps} />
      </FullScreenCover>
      <AddressProbe />
    </MemoryRouter>,
  );
}

/**
 * The one address from before spaces that is still read. Every deployment's
 * first spaces are named after the top folders they stand for (the suite's
 * setup says those three), so the old address of a file names its space.
 */
describe('ShellRoutes: a file link from before spaces', () => {
  it.each([
    [
      '/workspace/main/knowledge-base/KnowledgeBase/How%20to%20get%20started.md',
      '/knowledge/KnowledgeBase/How%20to%20get%20started.md',
      'knowledge-surface',
    ],
    // The query and the fragment come along.
    [
      '/workspace/main/knowledge-base/KnowledgeBase/Team/Plan.md?fullscreen=1#goals',
      '/knowledge/KnowledgeBase/Team/Plan.md?fullscreen=1#goals',
      'knowledge-surface',
    ],
    [
      '/workspace/target-company-state/knowledge-base/Plugins/sales/mcp.json?server=crm#authorized=1',
      '/skills-and-tools/Plugins/sales/mcp.json?server=crm#authorized=1',
      'skills-surface',
    ],
    // The space is found whatever the case, and the branch the link named is left behind.
    ['/workspace/ali%2Ffix/knowledge-base/skills/deploy/SKILL.md', '/skills-and-tools/Skills/deploy/SKILL.md', 'skills-surface'],
  ])('sends %s to %s', (from, to, surface) => {
    renderConnect(from);
    expect(screen.getByTestId('address').textContent).toBe(to);
    expect(screen.getByTestId(surface)).toBeInTheDocument();
    // Back must not land on an address that only bounces forward again.
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
  });

  it.each([
    '/workspace',
    '/workspace/main',
    // Files that are in no space.
    '/workspace/main/knowledge-base/roles.yaml',
    '/workspace/main/knowledge-base/Data/Tickets/1.md',
    '/workspace/no/such/thing/at-all.md?x=1#y',
  ])('sends %s, which is no file of a space, to the home page', (from) => {
    renderConnect(from);
    expect(screen.getByTestId('address').textContent).toBe('/knowledge');
    expect(screen.getByTestId('knowledge-surface')).toBeInTheDocument();
  });
});

/**
 * b34846519: a link in an embedded page names its file from the root of the
 * branch's repository. When the first part names no space, the space that
 * holds the path there opens.
 */
describe('ShellRoutes: a link from an embedded page (b34846519)', () => {
  beforeEach(() => {
    configureSpaces([
      ...firstSpaces(),
      spaceFixture({ id: 'sp-th', name: 'Team Handbook', repositoryKey: 'team-handbook', defaultBranch: '~team-handbook~main', folder: '' }),
      spaceFixture({ id: 'sp-sales', name: 'Sales Team', folder: 'Teams/Sales' }),
    ]);
  });

  it.each([
    ['/workspace/~team-handbook~main/knowledge-base/Guides/a.md?fullscreen=1#goals', '/knowledge/Team%20Handbook/Guides/a.md?fullscreen=1#goals'],
    [`/workspace/${DEFAULT_BRANCH}/knowledge-base/Teams/Sales/Q1.md?x=1#y`, '/knowledge/Sales%20Team/Q1.md?x=1#y'],
    [`/workspace/${DEFAULT_BRANCH}/knowledge-base/plugins/sales/mcp.json`, '/skills-and-tools/Plugins/sales/mcp.json'],
  ])('sends %s to %s', (from, to) => {
    renderConnect(from);
    expect(screen.getByTestId('address').textContent).toBe(to);
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
  });

  it.each([
    '/workspace/~nowhere~main/knowledge-base/Guides/a.md',
    `/workspace/${DEFAULT_BRANCH}/knowledge-base/Teams/Ops/x.md`,
  ])('sends %s, in no space, to the home page', (from) => {
    renderConnect(from);
    expect(screen.getByTestId('address').textContent).toBe('/knowledge');
  });
});

/**
 * The links people copied before spaces named a page by its id:
 * `/workspace/<branch>/<id>`. The id is asked on the default branch, whatever
 * branch the link named, and the link leaves for the page's id address.
 */
describe('ShellRoutes: a link by id from before spaces', () => {
  it('goes to the id address of the page in its space, on the default branch, query and fragment kept', async () => {
    const { asked } = serve({ [DEFAULT_BRANCH]: { 'service-terms': 'knowledge-base/KnowledgeBase/Legal/Terms.md' } });
    renderConnect('/workspace/ali%2Ffix/service-terms?fullscreen=1#scope');
    await waitFor(() =>
      expect(screen.getByTestId('address').textContent).toBe('/knowledge/KnowledgeBase/service-terms?fullscreen=1#scope'),
    );
    expect(screen.getByTestId('knowledge-surface')).toBeInTheDocument();
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    expect(asked).toEqual([`${DEFAULT_BRANCH} resolve-id service-terms`]);
  });

  // The links sent to people who read one page and nothing else of the app.
  it.each([
    ['covers the window while the id of a full-screen link is asked', '?fullscreen=1', true],
    ['draws nothing over the page for any other link', '', false],
  ])('%s', async (_what, query, covered) => {
    // The server never says which page the id is. Counted from here, so an
    // earlier test's question cannot stand in for this one's.
    apiMock.authFetch.mockReset();
    apiMock.authFetch.mockImplementation(() => new Promise(() => {}));
    const id = `never-answered${covered ? '-full' : ''}`;
    renderConnect(`/workspace/main/${id}${query}`);
    await waitFor(() =>
      expect(apiMock.authFetch.mock.calls.some(([url]) => String(url).includes(`resolve-id/${id}`))).toBe(true),
    );
    const cover = document.querySelector('[data-full-screen-loading]');
    if (covered) expect(cover).toHaveTextContent(/^Loading…$/);
    else expect(cover).toBeNull();
  });

  it('goes to the space the page is in, in Skills & Tools too', async () => {
    serve({ [DEFAULT_BRANCH]: { 'crm-notes': 'knowledge-base/Plugins/sales/notes.md' } });
    renderConnect('/workspace/main/crm-notes');
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('/skills-and-tools/Plugins/crm-notes'));
    expect(screen.getByTestId('skills-surface')).toBeInTheDocument();
  });

  it.each([
    // Each its own id: the app remembers an answer for a while.
    ['an id nobody has', 'nobody-has', {}],
    ['a page that is in no space', 'old-ticket', { [DEFAULT_BRANCH]: { 'old-ticket': 'knowledge-base/Data/Tickets/1.md' } }],
  ])('goes to the home page for %s', async (_what, id, nodes) => {
    serve(nodes);
    renderConnect(`/workspace/main/${id}?x=1#y`);
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('/knowledge'));
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
  });
});

describe('ShellRoutes — /connect', () => {

  // The server keeps handing out `/connect` — MCP consent (`?oauth=`), tool
  // sign-in returns (`#authorized`, `#error=`) — and each of those depends on
  // what rides along, so the redirect must carry the query AND the fragment.
  it.each([
    ['/connect', '/skills-and-tools/connect'],
    ['/connect?oauth=abc&x=1#authorized=1', '/skills-and-tools/connect?oauth=abc&x=1#authorized=1'],
    ['/connect#error=Nope.', '/skills-and-tools/connect#error=Nope.'],
    ['/connect?from=agent', '/skills-and-tools/connect?from=agent'],
  ])('sends %s to %s inside Skills & Tools', (from, to) => {
    renderConnect(from);
    expect(screen.getByTestId('address').textContent).toBe(to);
    expect(screen.getByTestId('skills-surface')).toBeInTheDocument();
  });

  // Back must not land on an address that only bounces forward again.
  it('replaces the history entry rather than pushing one', () => {
    renderConnect('/connect?oauth=abc');
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
  });
});

// An app's own settings page (`AdminMenuItem.page`) is mounted under the
// settings layout: at its own address, with the settings nav beside it.
describe('ShellRoutes with a settings page the registry brings', () => {
  it('renders the page at its path, inside the settings nav, and lists it there', () => {
    const row: AdminMenuItem = { id: 'executors', label: 'Executors', path: '/executors', page: <div data-testid="executors-page" /> };
    render(
      <AppRegistryContext.Provider value={makeRegistry({ adminMenuItems: [row] })}>
        <MemoryRouter initialEntries={['/executors']}>
          <ShellRoutes apps={apps} settingsPages={[{ path: '/executors', element: row.page! }]} />
        </MemoryRouter>
      </AppRegistryContext.Provider>,
    );
    expect(screen.getByTestId('executors-page')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByRole('link', { name: 'Executors' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Secrets' })).toBeInTheDocument();
  });

  // The rule is read off the shell's own route table, so a route added to
  // `ShellRoutes` that a registry page could still take over fails here.
  it('lets no registry page take an address a route of the shell answers', () => {
    const table = createRoutesFromChildren(ShellRoutes({ apps }).props.children);
    const patterns = (routes: RouteObject[]): string[] =>
      routes.flatMap((route) => [...(route.path ? [route.path] : []), ...patterns(route.children ?? [])]);
    // The catch-all answers what nothing else does: it owns no address.
    const owned = patterns(table).filter((pattern) => pattern !== '*');
    expect(owned).toEqual(
      expect.arrayContaining(['/knowledge/*', '/workspace/*', '/secrets', '/connect', '/', '/auth/*', '/change-requests/:number']),
    );

    for (const pattern of owned) {
      // An address the pattern answers: a value for each parameter, a segment for a splat.
      const address = pattern.replace(/:\w+/g, '1').replace(/\*$/, 'x');
      const registry = makeRegistry({
        apps,
        adminMenuItems: [{ id: 'page', label: 'Page', path: address, page: <div /> }],
      });
      expect(registrySettingsPages(registry), `a page at ${address} (${pattern})`).toEqual([]);
    }
  });

  it('lets no registry page take the address of the personal space', () => {
    const table = createRoutesFromChildren(ShellRoutes({ apps }).props.children);
    const patterns = (routes: RouteObject[]): string[] =>
      routes.flatMap((route) => [...(route.path ? [route.path] : []), ...patterns(route.children ?? [])]);
    expect(patterns(table)).toContain(PERSONAL_SPACE_ROUTE);
    for (const address of ['/personal/knowledge', '/personal/skills']) {
      const registry = makeRegistry({ apps, adminMenuItems: [{ id: 'page', label: 'Page', path: address, page: <div /> }] });
      expect(registrySettingsPages(registry), address).toEqual([]);
    }
  });
});
