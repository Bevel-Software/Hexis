import { primaryBranch } from '../../../__tests__/branch-refs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { DEFAULT_BRANCH, type FileTreeEntry } from '@bevel-software/platform-shared';
import { WorkspaceContext, type WorkspaceContextValue } from '../../workspace';
import { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import { nodeRoutes } from '../../../__tests__/node-ids';
import { FullScreenCover } from '../../workspace/components/FullScreenView';
import { AdminContext } from '../../admin';
import type { LibraryData } from '../hooks/useLibraryData';

/**
 * The address of a file in a space of Skills & Tools
 * (`/skills-and-tools/<Space>/<path>`), rendered INSIDE the library surface:
 * page resolution is by catalog, and the catalog answering "not yet" holds
 * the slot instead of surrendering the surface. The item pages themselves
 * are mocked to markers; their behaviour lives in their own test files.
 *
 * The spaces are the ones the suite's setup says: `Skills` and `Plugins`,
 * each the folder of that name, read on the default branch.
 */

// The server, for the route that says which file an id is.
const apiMock = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/api')>()),
  authFetch: apiMock.authFetch,
}));
/** Says which ids the server has, per branch. */
function serve(nodes: Record<string, Record<string, string>>) {
  const routes = nodeRoutes(nodes);
  apiMock.authFetch.mockImplementation(routes.authFetch);
  return routes;
}

const dataMock = vi.hoisted(() => ({ useLibraryData: vi.fn() }));
vi.mock('../hooks/useLibraryData', () => ({ useLibraryData: dataMock.useLibraryData }));

vi.mock('../services/teams.api', () => ({ listTeams: vi.fn().mockResolvedValue([]) }));
// The sidebar's change-request dock pulls in git wiring these routes do not exercise.
vi.mock('../../git/components/PullRequestsForMe', () => ({ PullRequestsForMe: () => null }));
vi.mock('../services/plugins.api', () => ({
  listPlugins: vi.fn().mockResolvedValue([]),
  listJoinRequests: vi.fn().mockResolvedValue([]),
}));

vi.mock('../components/skill-page/SkillPage', () => ({
  SkillPage: ({ name, activeFile }: { name?: string; activeFile?: string }) => (
    <div aria-label="skill-page">{`${name}::${activeFile}`}</div>
  ),
}));
vi.mock('../components/tool-page/ToolPage', () => ({
  ToolPage: ({ slug }: { slug?: string }) => <div aria-label="tool-page">{slug}</div>,
}));
// The Knowledge file route, rendered by the item route for a loose file:
// its own behaviour lives with the workspace tests.
vi.mock('../../workspace/components/FileRoute', async () => {
  const { useContext } = await import('react');
  const { HostGrowsWithContentContext } = await import('../../workspace');
  return {
    FileRoute: () => <div aria-label="file-view" data-host-grows={String(useContext(HostGrowsWithContentContext))} />,
  };
});

import { LibraryRoutes } from '../routes/LibraryRoutes';
import { isLibraryLocation } from '../routes/library-paths';
import { listPlugins, type PluginSummary } from '../services/plugins.api';
import { withAuth } from './auth-harness';

/** A listed plugin whose folder is `Plugins/Sales` and whose identity is `sales`. */
const SALES: PluginSummary = {
  name: 'sales',
  displayName: 'Sales',
  folders: ['Plugins/Sales'],
  canRead: true,
  canWrite: false,
  isOwner: false,
  linksAreManaged: true,
  skillCount: 1,
  toolCount: 0,
  brokenLinks: 0,
  owners: { roles: [], users: [] },
  writers: { roles: [], users: [] },
  readers: { restricted: true, roles: [], users: [] },
  hasRequested: false,
  requestId: null,
};

/**
 * Listed plugins, each the folder of its name under `Plugins/`. The page
 * knows a plugin's folder from the list alone: the first folder below a
 * space is no plugin by its place.
 */
const listed = (...names: string[]): PluginSummary[] =>
  names.map((name) => ({ ...SALES, name, displayName: name, folders: [`Plugins/${name}`] }));

const CATALOG: LibraryData = {
  loading: false,
  error: null,
  skills: [
    { name: 'create-sales-deck', description: '', path: 'Plugins/Sales/create-sales-deck' },
  ],
  pendingSkills: [],
  pendingTools: [],
  tools: [
    {
      slug: 'notion',
      name: 'notion',
      path: 'Plugins/Support/notion.tool',
      type: 'mcp',
      setup: null,
      canWrite: false,
      variables: [],
    },
  ],
  ownedSkills: new Set<string>(),
  writableSkills: new Set<string>(),
  ownedTools: new Set<string>(),
  allowedToolsBySkill: new Map(),
  crs: [],
  myCrNumbers: new Set<number>(),
  reload: vi.fn(),
};

const KB = 'knowledge-base';

/** The workspace tree of the first repository holding the given files (paths from its root). */
function treeOf(...files: string[]): FileTreeEntry {
  const root: FileTreeEntry = { name: '.', relativePath: '.', type: 'directory', children: [] };
  for (const path of files) {
    const parts = [KB, ...path.split('/')];
    let node = root;
    parts.forEach((name, i) => {
      const relativePath = parts.slice(0, i + 1).join('/');
      const isFile = i === parts.length - 1;
      let child = node.children!.find((c) => c.name === name);
      if (!child) {
        child = isFile ? { name, relativePath, type: 'file' } : { name, relativePath, type: 'directory', children: [] };
        node.children!.push(child);
      }
      node = child;
    });
  }
  return root;
}

function wrap(children: ReactNode, fileTree: FileTreeEntry | null = null) {
  const adminValue = {
    isAdmin: false,
    unreadCount: 0,
    lastSeen: null,
    markSeen: vi.fn(),
    refresh: vi.fn(),
  };
  // The shared fixture, not an ad-hoc literal: a cast-shaped stub goes on
  // compiling when the context gains a field and fails at render instead.
  const workspaceValue: WorkspaceContextValue = makeWorkspaceFixture({
    workspaceId: encodeURIComponent(primaryBranch("ws")),
    kbDirName: KB,
    fileTree,
  });
  return (
    <AdminContext.Provider value={adminValue}>
      <WorkspaceContext.Provider value={workspaceValue}>
        {withAuth(children)}
      </WorkspaceContext.Provider>
    </AdminContext.Provider>
  );
}

function LocationProbe() {
  const location = useLocation();
  const rawFile = (location.state as { rawFile?: boolean } | null)?.rawFile === true;
  return (
    <>
      <div aria-label="pathname">{location.pathname}</div>
      <div aria-label="hash">{location.hash}</div>
      <div aria-label="raw-file">{String(rawFile)}</div>
    </>
  );
}

function renderAt(url: string, fileTree: FileTreeEntry | null = null) {
  // The mount the shell gives this surface.
  return render(
    <MemoryRouter initialEntries={[url]}>
      <FullScreenCover>
        {wrap(
          <Routes>
            <Route path="/skills-and-tools/*" element={<LibraryRoutes />} />
          </Routes>,
          fileTree,
        )}
      </FullScreenCover>
      <LocationProbe />
    </MemoryRouter>,
  );
}

/**
 * The address of a file of the first repository, from its path there. Its
 * top folder (`Plugins`, `Skills`) is the space of that name, and the rest
 * is the path inside it. Another branch than the default is a draft.
 */
const itemUrl = (repoRel: string, branch = DEFAULT_BRANCH) =>
  `/skills-and-tools/${repoRel.split('/').map(encodeURIComponent).join('/')}${
    branch === DEFAULT_BRANCH ? '' : `?draft=${encodeURIComponent(branch)}`
  }`;

beforeEach(() => {
  serve({});
  dataMock.useLibraryData.mockReturnValue(CATALOG);
  vi.mocked(listPlugins).mockResolvedValue([]);
});

describe('WorkspaceItemRoute', () => {
  it("a skill file's URL renders the skill page on that file's tab, inside the library nav", async () => {
    renderAt(itemUrl('Plugins/Sales/create-sales-deck/reference/LESSONS.md'));
    expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
      'create-sales-deck::reference/LESSONS.md',
    );
    // The ONE library sidebar is on screen with it — same surface, not a copy.
    expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument();
  });

  it('a bare skill-folder URL opens SKILL.md', async () => {
    renderAt(itemUrl('Plugins/Sales/create-sales-deck'));
    expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
      'create-sales-deck::SKILL.md',
    );
  });

  it("a `.tool` manual's URL renders the tool page", async () => {
    renderAt(itemUrl('Plugins/Support/notion.tool'));
    expect(await screen.findByLabelText('tool-page')).toHaveTextContent('notion');
  });

  it('resolves a skill from the URL alone — a just-created skill needs no catalog', async () => {
    // The regression this exists for: right after "create empty skill" the
    // catalog reload hasn't landed. Resolution is structural (the folder name
    // IS the skill id), so the page opens instantly anyway.
    dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
    renderAt(itemUrl('Plugins/Sales/brand-new-skill/SKILL.md'));
    expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
      'brand-new-skill::SKILL.md',
    );
    // …inside the library surface, never the Knowledge view.
    expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument();
  });

  // Both waits end in a file that can fill the window, which a link may ask for.
  it.each([
    ['the file an id is', 'Plugins/never-said', '?fullscreen=1', true],
    ['the file an id is, on any other link', 'Plugins/never-said-either', '', false],
    ['what the catalog knows of a path', 'Plugins/Ops/notes.md', '?fullscreen=1', true],
    ['what the catalog knows of a path, on any other link', 'Plugins/Ops/notes.md', '', false],
  ])('waiting on %s, the window is covered only for a full-screen link', async (_what, path, query, covered) => {
    apiMock.authFetch.mockImplementation(() => new Promise(() => {}));
    dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
    renderAt(`${itemUrl(path)}${query}`);
    expect(await screen.findByRole('button', { name: /^Everything/ })).toBeInTheDocument();
    expect(document.querySelector('[data-full-screen-loading]') !== null).toBe(covered);
    expect(screen.queryByLabelText('file-view')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
  });

  it("a `.tool` URL falls back to the filename slug when the catalog hasn't loaded", async () => {
    dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
    renderAt(itemUrl('Plugins/Support/notion.tool'));
    expect(await screen.findByLabelText('tool-page')).toHaveTextContent('notion');
  });

  it("a skill's HTML page opens as the file it is with `rawFile` — the skill page's Open in the platform", async () => {
    const url = itemUrl('Skills/qa-bridge/view.html');
    renderAt(url);
    expect(await screen.findByLabelText('skill-page')).toHaveTextContent('qa-bridge::view.html');
    cleanup();
    render(
      <MemoryRouter initialEntries={[{ pathname: url, state: { rawFile: true } }]}>
        {wrap(
          <Routes>
            <Route path="/skills-and-tools/*" element={<LibraryRoutes />} />
          </Routes>,
          null,
        )}
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
    expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    // This frame scrolls as one page, and the file's viewer is told so: an
    // HTML page takes a height of its own instead of a pane's.
    expect(screen.getByLabelText('file-view').getAttribute('data-host-grows')).toBe('true');
  });

  it("a skill's HTML page opens as the file it is at `?as=file` — the embed's Open in the platform, a new tab with no router state", async () => {
    renderAt(`${itemUrl('Skills/qa-bridge/view.html')}?as=file`);
    await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
    expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
  });

  it('router state `rawFile` renders the file itself at a URL that would otherwise be a page — still inside the library', async () => {
    // The tool page's "Edit the tool file" and the plugin page's manifest
    // button ask for the raw editor by state; the app on screen does not
    // change.
    render(
      <MemoryRouter initialEntries={[{ pathname: itemUrl('Plugins/Support/notion.tool'), state: { rawFile: true } }]}>
        {wrap(
          <Routes>
            <Route path="/skills-and-tools/*" element={<LibraryRoutes />} />
          </Routes>,
          null,
        )}
        <LocationProbe />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
    expect(screen.queryByLabelText('tool-page')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument();
  });

  it("a plugin's own file — its access.md — opens as the plain file it is, INSIDE the library frame, not the plugin page", async () => {
    // The page keys on the plugin's IDENTITY, which the folder name need not
    // be (a personal space, a folder spelled unlike its manifest), so the old
    // bounce landed on "doesn't exist" for a file plainly there. The file
    // route renders here: same URL, no navigation, no router state, and the
    // library's own nav still around it — which app a file opens in follows
    // the folder it is in.
    renderAt(itemUrl('Plugins/Sales/access.md'));
    await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
    expect(screen.getByLabelText('pathname')).toHaveTextContent(itemUrl('Plugins/Sales/access.md'));
    expect(screen.getByLabelText('raw-file')).toHaveTextContent('false');
    expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument();
    expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
  });

  describe("a file inside a listed plugin", () => {
    it("the manifest opens as the file, with a note naming the plugin and a link to its page", async () => {
      vi.mocked(listPlugins).mockResolvedValue([SALES]);
      renderAt(itemUrl('Plugins/Sales/plugin.json'));
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      // The file, at its own URL — no jump to the page.
      expect(screen.getByLabelText('pathname')).toHaveTextContent(itemUrl('Plugins/Sales/plugin.json'));
      // The note names the plugin as people know it and links by its identity.
      expect(await screen.findByText('Sales')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open plugin' })).toHaveAttribute('href', '/skills-and-tools/plugins/sales');
    });

    it("the bundle dialect's manifest and the plugin's access.md carry the same note", async () => {
      vi.mocked(listPlugins).mockResolvedValue([{ ...SALES, linksAreManaged: false }]);
      renderAt(itemUrl('Plugins/Sales/plugin.bundle.json'));
      expect(await screen.findByRole('link', { name: 'Open plugin' })).toHaveAttribute('href', '/skills-and-tools/plugins/sales');
      cleanup();
      vi.mocked(listPlugins).mockResolvedValue([SALES]);
      renderAt(itemUrl('Plugins/Sales/access.md'));
      expect(await screen.findByRole('link', { name: 'Open plugin' })).toHaveAttribute('href', '/skills-and-tools/plugins/sales');
    });

    it('shows the file at once but the note only from a settled plugin list', async () => {
      // A stale list could name the wrong plugin for a frame; the file waits
      // for nothing, the note does.
      let answer: (plugins: PluginSummary[]) => void = () => {};
      vi.mocked(listPlugins).mockReturnValue(new Promise<PluginSummary[]>((r) => (answer = r)));
      renderAt(itemUrl('Plugins/Sales/plugin.json'));
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.queryByRole('link', { name: 'Open plugin' })).not.toBeInTheDocument();
      answer([SALES]);
      expect(await screen.findByRole('link', { name: 'Open plugin' })).toHaveAttribute('href', '/skills-and-tools/plugins/sales');
    });

    it('a file in a folder no listed plugin holds gets no note — the file alone', async () => {
      // The tree says the folder holds no SKILL.md: the file is no skill's.
      renderAt(itemUrl('Plugins/Nope/plugin.json'), treeOf('Plugins/Nope/plugin.json'));
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.queryByRole('link', { name: 'Open plugin' })).not.toBeInTheDocument();
    });

    it("a manifest bundled inside a SKILL stays that skill's file", async () => {
      vi.mocked(listPlugins).mockResolvedValue([SALES]);
      renderAt(itemUrl('Plugins/Sales/create-sales-deck/plugin.json'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('create-sales-deck::plugin.json');
    });

    it('a sibling folder sharing a prefix with the plugin does not claim the file', async () => {
      vi.mocked(listPlugins).mockResolvedValue([SALES]);
      renderAt(itemUrl('Plugins/Sales-Team/plugin.json'), treeOf('Plugins/Sales-Team/plugin.json'));
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.queryByRole('link', { name: 'Open plugin' })).not.toBeInTheDocument();
    });

    it('router state `rawFile` opens the manifest as a file with the same note — the page’s Manifest button', async () => {
      vi.mocked(listPlugins).mockResolvedValue([SALES]);
      render(
        <MemoryRouter initialEntries={[{ pathname: itemUrl('Plugins/Sales/plugin.json'), state: { rawFile: true } }]}>
          {wrap(
            <Routes>
              <Route path="/skills-and-tools/*" element={<LibraryRoutes />} />
            </Routes>,
            null,
          )}
          <LocationProbe />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.getByLabelText('pathname')).toHaveTextContent(itemUrl('Plugins/Sales/plugin.json'));
      expect(await screen.findByRole('link', { name: 'Open plugin' })).toBeInTheDocument();
    });
  });

  it("a personal space's access.md opens the same way — it has no listed plugin page at all", async () => {
    // Unlisted: the tree is what says its folder holds no skill.
    renderAt(itemUrl('Plugins/personal-u1/access.md'), treeOf('Plugins/personal-u1/access.md'));
    await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
    expect(screen.getByLabelText('pathname')).toHaveTextContent(itemUrl('Plugins/personal-u1/access.md'));
  });

  /**
   * A plugin may carry CATEGORY folders: `skills.service` walks until it finds
   * a `SKILL.md` and treats that folder as the skill, so `Plugins/Engineering/
   * coding/create-ticket/SKILL.md` is a skill named `create-ticket`.
   *
   * Reading the first segment below the plugin asked for the category —
   * "coding", which no skill answers to — so every nested skill listed
   * perfectly and then reported "doesn't exist, or you don't have access to
   * it" on click. Every fixture here used to be flat, which is exactly why
   * that shipped.
   */
  describe('a skill nested under a category folder', () => {
    const NESTED: LibraryData = {
      ...CATALOG,
      skills: [
        { name: 'create-ticket', description: '', path: 'Plugins/Engineering/coding/create-ticket' },
        {
          name: 'architecture-review',
          description: '',
          path: 'Plugins/Engineering/review/architecture-review',
        },
      ],
    };

    beforeEach(() => {
      dataMock.useLibraryData.mockReturnValue(NESTED);
      vi.mocked(listPlugins).mockResolvedValue(listed('Engineering'));
    });

    it('resolves its SKILL.md to the folder holding it, not the category', async () => {
      renderAt(itemUrl('Plugins/Engineering/coding/create-ticket/SKILL.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'create-ticket::SKILL.md',
      );
    });

    it('resolves a bundled file below a category folder', async () => {
      renderAt(itemUrl('Plugins/Engineering/review/architecture-review/check-vocab.mjs'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'architecture-review::check-vocab.mjs',
      );
    });

    it('resolves a bare nested skill folder to SKILL.md', async () => {
      renderAt(itemUrl('Plugins/Engineering/coding/create-ticket'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'create-ticket::SKILL.md',
      );
    });

    it('resolves a nested SKILL.md with no catalog at all', async () => {
      // The SKILL.md rule reads the URL alone, so the just-created case above
      // keeps working at depth: the folder holding SKILL.md IS the skill.
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
      renderAt(itemUrl('Plugins/Engineering/coding/brand-new-skill/SKILL.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'brand-new-skill::SKILL.md',
      );
    });

    it('resolves a `.tool` filed under a category folder, by its catalog slug', async () => {
      // `walkFiles` finds manuals at ANY depth, so this is a real listed tool;
      // matching only the plugin's top level listed it and 404'd the click. The
      // slug is the manual's declared `id`, which need not match the filename —
      // so a fixture whose slug equals its filename would prove nothing.
      dataMock.useLibraryData.mockReturnValue({
        ...NESTED,
        tools: [
          {
            slug: 'internal_deploy',
            name: 'internal_deploy',
            path: 'Plugins/Engineering/coding/deploy.tool',
            type: 'mcp' as const,
            setup: null,
            canWrite: false,
            variables: [],
          },
        ],
      });
      renderAt(itemUrl('Plugins/Engineering/coding/deploy.tool'));
      expect(await screen.findByLabelText('tool-page')).toHaveTextContent('internal_deploy');
    });

    it("opens a category folder's own access.md as a plain file", async () => {
      // The same answer a stray file at the plugin's top level gets. Before, it
      // fell through to a SkillPage named after the category.
      renderAt(itemUrl('Plugins/Engineering/coding/access.md'));
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.getByLabelText('pathname')).toHaveTextContent(itemUrl('Plugins/Engineering/coding/access.md'));
      expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    });

    it('waits for the catalog rather than guessing a category is the skill', async () => {
      // A bare nested folder is ambiguous without the catalog. Guessing sent
      // SkillPage after a skill named "coding" and flashed a not-found error;
      // the catalog is what settles it, so hold the slot until it lands.
      dataMock.useLibraryData.mockReturnValue({ ...NESTED, loading: true, skills: [], tools: [] });
      renderAt(itemUrl('Plugins/Engineering/coding/create-ticket'));
      expect(await screen.findByRole('button', { name: /^Everything/ })).toBeInTheDocument();
      expect(screen.queryByLabelText('skill-page')).toBeNull();
    });

    it('sends a bare CATEGORY folder to its plugin, not to a skill page', async () => {
      // A category is not a skill, and `coding` names none. What tells it apart
      // from a just-created skill the catalog hasn't caught up with is that the
      // catalog knows skills UNDER it.
      renderAt(itemUrl('Plugins/Engineering/coding'));
      await waitFor(() =>
        expect(screen.getByLabelText('pathname')).toHaveTextContent(
          '/skills-and-tools/plugins/Engineering',
        ),
      );
      expect(screen.queryByLabelText('skill-page')).toBeNull();
    });

    it('still opens a folder the catalog has no skills under — a stale new skill', async () => {
      renderAt(itemUrl('Plugins/Engineering/coding/brand-new-skill'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'brand-new-skill::SKILL.md',
      );
    });

    it('opens a bundled file of a skill the catalog has not caught up with', async () => {
      // STALE, not failed: the catalog loaded fine, it just predates the skill.
      // Concluding "nothing owns this file, so it is not a page" bounced the
      // reader to the plugin — the very symptom this change exists to remove,
      // reached through a different unsettled state. Absence proves nothing;
      // only positive evidence (a known category above it) redirects.
      renderAt(itemUrl('Plugins/Engineering/coding/brand-new-skill/notes.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'brand-new-skill::notes.md',
      );
    });

    it('still routes a known category by its CACHED skills after a failed refresh', async () => {
      // `useLibraryData` keeps the previous entries when a refresh fails, and
      // what the catalog KNOWS stays true — a category is still a category.
      dataMock.useLibraryData.mockReturnValue({
        ...NESTED,
        error: "Couldn't refresh the catalog.",
      });
      renderAt(itemUrl('Plugins/Engineering/coding'));
      await waitFor(() =>
        expect(screen.getByLabelText('pathname')).toHaveTextContent(
          '/skills-and-tools/plugins/Engineering',
        ),
      );
    });

    it('does not let a prefix-sharing sibling claim a bundled file', async () => {
      // Ownership compares whole segments: `create-ticket-v2` shares a string
      // prefix with `create-ticket` and must not swallow its files.
      dataMock.useLibraryData.mockReturnValue({
        ...NESTED,
        skills: [
          ...NESTED.skills,
          {
            name: 'create-ticket-v2',
            description: '',
            path: 'Plugins/Engineering/coding/create-ticket-v2',
          },
        ],
      });
      renderAt(itemUrl('Plugins/Engineering/coding/create-ticket-v2/notes.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'create-ticket-v2::notes.md',
      );
    });
  });

  /**
   * MCP servers declared in a plugin's `mcp.json` — one FILE, several tools, so
   * the file URL alone cannot name a page: `?server=<slug>` disambiguates (a
   * query param, never the hash — the `#…` fragment is the OAuth callback's
   * outcome channel). Before the branch existed, `mcp.json` fell through to the
   * direct-file rule and every mcp-declared tool card bounced to its plugin.
   */
  describe('a server declared in a plugin mcp.json', () => {
    const mcpTool = (slug: string, path: string) => ({
      slug,
      name: slug,
      path,
      type: 'mcp' as const,
      setup: null,
      canWrite: false,
      variables: [],
    });
    const MCP: LibraryData = {
      ...CATALOG,
      tools: [
        // Two servers sharing one declaring file — the ambiguous case.
        mcpTool('granola', 'Plugins/Everyone/mcp.json'),
        mcpTool('linear', 'Plugins/Everyone/mcp.json'),
        // A file declaring exactly one server — resolvable without the param.
        mcpTool('local_toolbox', 'Plugins/LocalLab/mcp.json'),
      ],
    };

    beforeEach(() => {
      dataMock.useLibraryData.mockReturnValue(MCP);
      vi.mocked(listPlugins).mockResolvedValue(listed('Everyone', 'LocalLab'));
    });

    it('renders the tool page the `?server=` param names', async () => {
      renderAt(`${itemUrl('Plugins/Everyone/mcp.json')}?server=granola`);
      expect(await screen.findByLabelText('tool-page')).toHaveTextContent('granola');
    });

    it('renders the named tool page before the catalog has loaded — the param needs no catalog', async () => {
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
      renderAt(`${itemUrl('Plugins/Everyone/mcp.json')}?server=granola`);
      expect(await screen.findByLabelText('tool-page')).toHaveTextContent('granola');
    });

    it('resolves a bare mcp.json URL when the catalog knows exactly one server for it', async () => {
      renderAt(itemUrl('Plugins/LocalLab/mcp.json'));
      expect(await screen.findByLabelText('tool-page')).toHaveTextContent('local_toolbox');
    });

    it('sends a bare mcp.json URL with SEVERAL servers to the plugin page — ambiguous, no page', async () => {
      renderAt(itemUrl('Plugins/Everyone/mcp.json'));
      await waitFor(() =>
        expect(screen.getByLabelText('pathname')).toHaveTextContent(
          '/skills-and-tools/plugins/Everyone',
        ),
      );
      expect(screen.queryByLabelText('tool-page')).toBeNull();
    });

    it('waits for the catalog on a bare mcp.json URL rather than guessing', async () => {
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
      renderAt(itemUrl('Plugins/LocalLab/mcp.json'));
      expect(await screen.findByRole('button', { name: /^Everything/ })).toBeInTheDocument();
      expect(screen.queryByLabelText('tool-page')).toBeNull();
      // …and it has not been bounced away either: the URL is still the file's.
      expect(screen.getByLabelText('pathname')).toHaveTextContent('/Plugins/LocalLab/mcp.json');
    });

    /**
     * Only the plugin's DIRECT child is the declaring file — the backend reads
     * exactly `Plugins/<plugin>/mcp.json`. An `mcp.json` bundled INSIDE a
     * skill (an example, a template) is that skill's file, and rendering it as
     * a tool page would 404 a perfectly real skill asset.
     */
    it("keeps a skill-bundled mcp.json as that skill's file, not a tool page", async () => {
      renderAt(itemUrl('Plugins/Sales/create-sales-deck/mcp.json'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'create-sales-deck::mcp.json',
      );
      expect(screen.queryByLabelText('tool-page')).toBeNull();
    });

    it('a `?server=` param cannot turn a nested mcp.json into a tool page either', async () => {
      renderAt(`${itemUrl('Plugins/Sales/create-sales-deck/examples/mcp.json')}?server=granola`);
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
        'create-sales-deck::examples/mcp.json',
      );
      expect(screen.queryByLabelText('tool-page')).toBeNull();
    });
  });

  /**
   * A skill's id is its frontmatter `id`/`name`, and only FALLS BACK to the
   * folder name — so the URL cannot be trusted to spell it. The catalog can.
   */
  it('resolves a skill whose declared id differs from its folder name', async () => {
    dataMock.useLibraryData.mockReturnValue({
      ...CATALOG,
      skills: [{ name: 'deck-builder', description: '', path: 'Plugins/Sales/create-sales-deck' }],
    });
    renderAt(itemUrl('Plugins/Sales/create-sales-deck/SKILL.md'));
    expect(await screen.findByLabelText('skill-page')).toHaveTextContent('deck-builder::SKILL.md');
  });

  it("keeps a SKILL.md bundled INSIDE a skill as that skill's file", async () => {
    // `skills.service` stops at the first `SKILL.md` and treats that folder as
    // the skill, so a nested one is a bundled asset — never a skill called
    // `examples`.
    renderAt(itemUrl('Plugins/Sales/create-sales-deck/examples/SKILL.md'));
    expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
      'create-sales-deck::examples/SKILL.md',
    );
  });

  /**
   * A failed catalog is "we couldn't ask", not "no such item" — the same
   * distinction PluginPage draws. Reading it as proof that nothing owns the
   * file would bounce every bundled-file deep link to the plugin page during a
   * transient outage, losing the URL; the skill detail comes from a different
   * endpoint and can still answer.
   */
  it('keeps a bundled-file deep link on the skill page when the catalog failed', async () => {
    dataMock.useLibraryData.mockReturnValue({
      ...CATALOG,
      loading: false,
      error: "Couldn't load the catalog.",
      skills: [],
      tools: [],
    });
    // The file's own folder is the best available reading without a catalog
    // (an asset nested deeper simply cannot be attributed) — the point is that
    // the reader stays on a skill page instead of being bounced to the plugin.
    renderAt(itemUrl('Plugins/Sales/create-sales-deck/notes.md'));
    expect(await screen.findByLabelText('skill-page')).toHaveTextContent(
      'create-sales-deck::notes.md',
    );
  });

  /**
   * The shared-skills root: skills and the scope folders that own them, no
   * plugin around them. The same evidence rules as under `Plugins/`, with
   * the two plugin destinations replaced — a scope has no page, and a file
   * filed directly in a scope opens as the plain file it is.
   */
  describe('a skill under the shared Skills/ root', () => {
    const SHARED: LibraryData = {
      ...CATALOG,
      skills: [
        ...CATALOG.skills,
        { name: 'discovery-call', description: '', path: 'Skills/Sales/discovery-call' },
      ],
    };

    beforeEach(() => {
      dataMock.useLibraryData.mockReturnValue(SHARED);
    });

    it("renders a shared skill file on that file's tab, inside the library nav", async () => {
      renderAt(itemUrl('Skills/Sales/discovery-call/checklist.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('discovery-call::checklist.md');
      expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument();
    });

    it('opens a bare shared skill folder on SKILL.md', async () => {
      renderAt(itemUrl('Skills/Sales/discovery-call'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('discovery-call::SKILL.md');
    });

    it('resolves a just-created shared skill from its SKILL.md alone', async () => {
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
      renderAt(itemUrl('Skills/Sales/brand-new/SKILL.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('brand-new::SKILL.md');
    });

    it('sends a SCOPE folder home — the sidebar tree is where scopes are browsed', async () => {
      renderAt(itemUrl('Skills/Sales'));
      await waitFor(() =>
        expect(screen.getByLabelText('pathname')).toHaveTextContent(/^\/skills-and-tools$/),
      );
    });

    it("opens a scope's own file as a plain file, inside the library frame", async () => {
      renderAt(itemUrl('Skills/Sales/access.md'));
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      // Same URL — the file route renders in place, no navigation.
      expect(screen.getByLabelText('pathname')).toHaveTextContent(itemUrl('Skills/Sales/access.md'));
      expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument();
      expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    });

    it("carries a scope file's #fragment into the raw view — a heading deep link still lands", async () => {
      renderAt(`${itemUrl('Skills/Sales/README.md')}#goal`);
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.getByLabelText('hash')).toHaveTextContent('#goal');
    });

    it("opens a scope's loose file as a plain file when the TREE shows no SKILL.md there — before the catalog answers", async () => {
      // A scope with nothing the caller may read beneath it: the catalog has
      // no evidence, but the workspace tree has the folder and no SKILL.md in
      // it, and a folder without one is no skill.
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
      const d = (rel: string, children: FileTreeEntry[]): FileTreeEntry => ({
        name: rel.split('/').pop() ?? rel,
        relativePath: rel,
        type: 'directory',
        children,
      });
      const tree = d('.', [
        d(KB, [d(`${KB}/Skills`, [d(`${KB}/Skills/Sales`, [{ name: 'notes.md', relativePath: `${KB}/Skills/Sales/notes.md`, type: 'file' }])])]),
      ]);
      renderAt(itemUrl('Skills/Sales/notes.md'), tree);
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    });

    it("does not read a SKILL.md URL into a folder the tree shows has none as a skill", async () => {
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
      const d = (rel: string, children: FileTreeEntry[]): FileTreeEntry => ({
        name: rel.split('/').pop() ?? rel,
        relativePath: rel,
        type: 'directory',
        children,
      });
      const tree = d('.', [
        d(KB, [d(`${KB}/Skills`, [d(`${KB}/Skills/Sales`, [{ name: 'notes.md', relativePath: `${KB}/Skills/Sales/notes.md`, type: 'file' }])])]),
      ]);
      renderAt(itemUrl('Skills/Sales/SKILL.md'), tree);
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    });

    it('waits for the catalog rather than guessing a scope is a skill', async () => {
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
      renderAt(itemUrl('Skills/Sales'));
      await waitFor(() => expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument());
      expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
      expect(screen.getByLabelText('pathname')).toHaveTextContent(itemUrl('Skills/Sales'));
    });
  });

  /**
   * Someone deletes the skill on screen (a merge into the default branch).
   * The catalog and the tree then drop it, and its folder, left holding a
   * `.gitkeep`, reads as a container whose page is the plugin's. The skill's
   * page stays, so it can show "This file was deleted"; landing on the plugin
   * page instead ("This plugin doesn't exist yet") was the staging finding.
   */
  describe('a skill deleted while its page is up', () => {
    const SKILL_DIR = `${KB}/Plugins/Sales/create-sales-deck`;
    const d = (rel: string, children: FileTreeEntry[]): FileTreeEntry => ({
      name: rel.split('/').pop() ?? rel,
      relativePath: rel,
      type: 'directory',
      children,
    });
    const f = (rel: string): FileTreeEntry => ({ name: rel.split('/').pop() ?? rel, relativePath: rel, type: 'file' });
    const treeWith = (file: string) =>
      d('.', [d(KB, [d(`${KB}/Plugins`, [d(`${KB}/Plugins/Sales`, [d(SKILL_DIR, [f(`${SKILL_DIR}/${file}`)])])])])]);
    const GONE: LibraryData = { ...CATALOG, skills: [] };

    // Navigates from an event handler, as a link would: a hook result copied
    // out of render is a side effect the react-hooks lint rejects.
    function NavigateProbe() {
      const navigate = useNavigate();
      return (
        <input
          aria-label="navigate-to"
          onChange={(e) => {
            void navigate(e.target.value);
          }}
        />
      );
    }
    const go = (to: string) => fireEvent.change(screen.getByLabelText('navigate-to'), { target: { value: to } });

    function mount(url: string, tree: FileTreeEntry) {
      const ui = (t: FileTreeEntry) => (
        <MemoryRouter initialEntries={[url]}>
          {wrap(
            <Routes>
              <Route path="/skills-and-tools/*" element={<LibraryRoutes />} />
            </Routes>,
            t,
          )}
          <LocationProbe />
          <NavigateProbe />
        </MemoryRouter>
      );
      const view = render(ui(tree));
      return (next: FileTreeEntry) => view.rerender(ui(next));
    }

    it('keeps the skill page at its address once the catalog and the tree drop it', async () => {
      const url = itemUrl('Plugins/Sales/create-sales-deck');
      const update = mount(url, treeWith('SKILL.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('create-sales-deck::SKILL.md');

      dataMock.useLibraryData.mockReturnValue(GONE);
      update(treeWith('.gitkeep'));

      expect(screen.getByLabelText('skill-page')).toHaveTextContent('create-sales-deck::SKILL.md');
      expect(screen.getByLabelText('pathname')).toHaveTextContent(url);
    });

    it('a fresh visit to that address resolves as it always did: the skill is not kept across mounts', async () => {
      dataMock.useLibraryData.mockReturnValue(GONE);
      mount(itemUrl('Plugins/Sales/create-sales-deck'), treeWith('.gitkeep'));
      await waitFor(() => expect(screen.getByLabelText('pathname')).not.toHaveTextContent('create-sales-deck'));
      expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    });

    it('leaving the address drops the kept skill: coming back after it was deleted is a fresh visit', async () => {
      const url = itemUrl('Plugins/Sales/create-sales-deck');
      const update = mount(url, treeWith('SKILL.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('create-sales-deck::SKILL.md');

      // Away to another page this same route renders, then the skill goes.
      go(itemUrl('Plugins/Support/notion.tool'));
      expect(await screen.findByLabelText('tool-page')).toBeInTheDocument();
      dataMock.useLibraryData.mockReturnValue(GONE);
      update(treeWith('.gitkeep'));

      go(url);
      await waitFor(() => expect(screen.getByLabelText('pathname')).not.toHaveTextContent('create-sales-deck'));
      expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    });

    it('keeps the confirmed id when the whole folder of a skill whose id is not its folder name goes', async () => {
      // The skill declares `deck-builder`; its folder is `create-sales-deck`.
      dataMock.useLibraryData.mockReturnValue({
        ...CATALOG,
        skills: [{ name: 'deck-builder', description: '', path: 'Plugins/Sales/create-sales-deck' }],
      });
      const url = itemUrl('Plugins/Sales/create-sales-deck/SKILL.md');
      const update = mount(url, treeWith('SKILL.md'));
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('deck-builder::SKILL.md');

      // Folder and all gone: the address now reads as a guess named after the
      // folder, and the confirmed id must win over it.
      dataMock.useLibraryData.mockReturnValue(GONE);
      update(d('.', [d(KB, [d(`${KB}/Plugins`, [d(`${KB}/Plugins/Sales`, [])])])]));

      expect(screen.getByLabelText('skill-page')).toHaveTextContent('deck-builder::SKILL.md');
      expect(screen.getByLabelText('pathname')).toHaveTextContent(url);
    });

    it('never keeps a provisional guess the catalog then corrects', async () => {
      // No catalog yet: the folder name is a guess. Once the catalog answers
      // with no such skill and the tree shows no SKILL.md, the guess goes.
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, loading: true, skills: [], tools: [] });
      const update = mount(itemUrl('Plugins/Sales/create-sales-deck/SKILL.md'), null as unknown as FileTreeEntry);
      expect(await screen.findByLabelText('skill-page')).toBeInTheDocument();

      dataMock.useLibraryData.mockReturnValue(GONE);
      update(treeWith('.gitkeep'));

      await waitFor(() => expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument());
    });
  });

  /**
   * The skill and tool pages speak the default branch of the repository the
   * deployment was set up with. Anywhere else a file is the file it is, in
   * this frame, at its own address.
   */
  it('a draft never renders an item page: the file itself, in the library frame', async () => {
    const url = itemUrl('Plugins/Sales/create-sales-deck/SKILL.md', 'razvan/some-draft');
    renderAt(url);
    await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
    expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    expect(screen.getByLabelText('pathname')).toHaveTextContent('/skills-and-tools/Plugins/Sales/create-sales-deck/SKILL.md');
    expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument();
  });

  it('a plugin folder alone is its plugin page', async () => {
    vi.mocked(listPlugins).mockResolvedValue([SALES]);
    renderAt(itemUrl('Plugins/Sales'));
    // By the plugin's identity, not its folder's name.
    await waitFor(() => expect(screen.getByLabelText('pathname')).toHaveTextContent('/skills-and-tools/plugins/sales'));
  });

  /**
   * One segment after the space, spelled like an id, is asked as an id
   * first. The page is chosen from the file the id names, and from the
   * folder the segment also spells only when nobody has that id.
   */
  describe('an id after the space', () => {
    it('renders the page of the file the id names, and the address stays the id', async () => {
      serve({ [DEFAULT_BRANCH]: { 'deck-lessons': `${KB}/Plugins/Sales/create-sales-deck/reference/LESSONS.md` } });
      renderAt('/skills-and-tools/Plugins/deck-lessons');
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('create-sales-deck::reference/LESSONS.md');
      expect(screen.getByLabelText('pathname')).toHaveTextContent('/skills-and-tools/Plugins/deck-lessons');
    });

    it('is the plugin folder it also spells when nobody has that id', async () => {
      const { asked } = serve({});
      vi.mocked(listPlugins).mockResolvedValue(listed('support'));
      renderAt('/skills-and-tools/Plugins/support');
      await waitFor(() => expect(screen.getByLabelText('pathname')).toHaveTextContent('/skills-and-tools/plugins/support'));
      expect(asked).toEqual([`${DEFAULT_BRANCH} resolve-id support`]);
    });

    it('is put on the space its file is in when the address names another', async () => {
      serve({ [DEFAULT_BRANCH]: { 'style-guide': `${KB}/Skills/writing/STYLE.md` } });
      renderAt('/skills-and-tools/Plugins/style-guide#tone');
      await waitFor(() => expect(screen.getByLabelText('pathname')).toHaveTextContent('/skills-and-tools/Skills/style-guide'));
      expect(screen.getByLabelText('hash')).toHaveTextContent('#tone');
    });
  });

  describe('a space kept in a repository of its own', () => {
    const FIELD = spaceFixture({
      id: 'sp-field',
      app: 'skills',
      name: 'Field Skills',
      source: 'hexis',
      repositoryKey: 'field-skills',
      defaultBranch: '~field-skills~main',
      folder: '',
    });
    beforeEach(() => {
      configureSpaces([...firstSpaces(), FIELD]);
    });

    it('opens a released skill file of it as the skill page, named by the catalogue', async () => {
      dataMock.useLibraryData.mockReturnValue({
        ...CATALOG,
        skills: [{ name: 'site-check', description: '', path: 'Field Skills/onsite/site-visit' }],
      });
      renderAt('/skills-and-tools/Field%20Skills/onsite/site-visit/notes.md');
      // The catalogue's id, not the folder's name.
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('site-check::notes.md');
      expect(screen.getByRole('button', { name: /^Everything/ })).toBeInTheDocument();
    });

    it('opens a tool of it as the tool page', async () => {
      dataMock.useLibraryData.mockReturnValue({
        ...CATALOG,
        tools: [{ ...CATALOG.tools[0]!, slug: 'crm-id', name: 'crm', path: 'Field Skills/crm/crm.tool' }],
      });
      renderAt('/skills-and-tools/Field%20Skills/crm/crm.tool');
      expect(await screen.findByLabelText('tool-page')).toHaveTextContent('crm-id');
    });

    it('is no plugin of the first repository, for a folder named like one', async () => {
      vi.mocked(listPlugins).mockResolvedValue([SALES]);
      renderAt('/skills-and-tools/Field%20Skills/Plugins/Sales/create-sales-deck/SKILL.md');
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('create-sales-deck::SKILL.md');
      expect(screen.queryByRole('link', { name: 'Open plugin' })).not.toBeInTheDocument();
    });

    it('opens a file of it on a draft as the file it is', async () => {
      renderAt('/skills-and-tools/Field%20Skills/onsite/site-visit/SKILL.md?draft=~field-skills~ali%2Fwip');
      await waitFor(() => expect(screen.getByLabelText('file-view')).toBeInTheDocument());
      expect(screen.queryByLabelText('skill-page')).not.toBeInTheDocument();
    });

    it('is not judged by a folder of the same path in the first repository', async () => {
      dataMock.useLibraryData.mockReturnValue({ ...CATALOG, skills: [] });
      // The first repository's checkout has `Plugins/Sales/create-sales-deck/` with no SKILL.md in it;
      // the second repository's folder of that path is a skill the catalogue has not caught up with.
      renderAt(
        '/skills-and-tools/Field%20Skills/Plugins/Sales/create-sales-deck/SKILL.md',
        treeOf('Plugins/Sales/create-sales-deck/notes.md'),
      );
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('create-sales-deck::SKILL.md');
    });
  });

  describe('a space named unlike its folder', () => {
    const TEAM = spaceFixture({ id: 'sp-team', app: 'skills', name: 'Team Skills', folder: 'Skills' });
    beforeEach(() => {
      configureSpaces([...firstSpaces().filter((space) => space.name !== 'Skills'), TEAM]);
    });

    it('opens its skill by the catalogue path that starts with the space name', async () => {
      dataMock.useLibraryData.mockReturnValue({
        ...CATALOG,
        skills: [{ name: 'deploy-id', description: '', path: 'Team Skills/ops/deploy' }],
      });
      renderAt('/skills-and-tools/Team%20Skills/ops/deploy/SKILL.md');
      expect(await screen.findByLabelText('skill-page')).toHaveTextContent('deploy-id::SKILL.md');
    });

    it('sends a folder of a listed plugin of it to the plugin page', async () => {
      vi.mocked(listPlugins).mockResolvedValue([{ ...SALES, name: 'ops', folders: ['Team Skills/ops'] }]);
      renderAt('/skills-and-tools/Team%20Skills/ops');
      await waitFor(() => expect(screen.getByLabelText('pathname')).toHaveTextContent('/skills-and-tools/plugins/ops'));
    });
  });

  it('an address that names no space of Skills & Tools goes to its home', async () => {
    renderAt('/skills-and-tools/Gone/some/file.md');
    await waitFor(() => expect(screen.getByLabelText('pathname')).toHaveTextContent(/^\/skills-and-tools$/));
    cleanup();
    // A space of the other app is no space here.
    renderAt('/skills-and-tools/KnowledgeBase/Home.md');
    await waitFor(() => expect(screen.getByLabelText('pathname')).toHaveTextContent(/^\/skills-and-tools$/));
  });
});

describe('isLibraryLocation — the surface rule', () => {
  it.each([
    ['/skills-and-tools', true],
    ['/skills-and-tools/plugins/Sales', true],
    [itemUrl('Plugins/Sales/create-sales-deck/SKILL.md'), true],
    [itemUrl('Plugins/Support/notion.tool'), true],
    // A space of Skills & Tools, and a folder of it, whatever is in them.
    ['/skills-and-tools/Plugins', true],
    ['/skills-and-tools/Field%20Skills/onsite/site-visit/SKILL.md', true],
    // A space of Knowledge is the Knowledge app's, whatever the file.
    ['/knowledge/KnowledgeBase/Handbook/Tone%20of%20voice.md', false],
    ['/knowledge', false],
    // A name that only starts like the app's.
    ['/skills-and-tools-archive/x', false],
    ['/secrets', false],
  ])('%s → %s', (pathname, expected) => {
    expect(isLibraryLocation(pathname)).toBe(expected);
  });
});
