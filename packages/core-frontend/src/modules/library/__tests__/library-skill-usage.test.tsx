import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { clearToken, setToken } from '../../../lib/api';
import { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
import { WorkspaceContext, type WorkspaceContextValue } from '../../workspace/state/workspace.context';
import { AdminContext, type AdminContextValue } from '../../admin/state/admin.context';
import { LibraryPage } from '../components/LibraryPage';
import { PersonalPluginPage } from '../components/PersonalPluginPage';
import { PluginPage } from '../components/PluginPage';
import { listTeams } from '../services/teams.api';
import { useLibraryData, type LibraryData } from '../hooks/useLibraryData';
import { listPlugins, type PluginSummary } from '../services/plugins.api';
import type { LibrarySkillSummary } from '../services/library.api';
import { LibraryProvider, useLibrary } from '../state/library-data';
import { LibraryToastProvider } from '../state/toast';

vi.mock('../hooks/useLibraryData', () => ({ useLibraryData: vi.fn() }));
vi.mock('../services/plugins.api', async (original) => ({
  ...(await original<typeof import('../services/plugins.api')>()),
  listPlugins: vi.fn(),
}));
vi.mock('../services/teams.api', () => ({ listTeams: vi.fn().mockResolvedValue([]) }));

const skills: LibrarySkillSummary[] = [
  { name: 'missing', description: '', path: 'Skills/missing' },
  {
    name: 'z-tied', description: '', path: 'Skills/Sales/z-tied',
    plugins: [{ name: 'alpha', linked: true, granted: true }],
  },
  {
    name: 'a-tied', description: '', path: 'Skills/Sales/a-tied', plugins: [
      { name: 'alpha', linked: true, granted: true },
      { name: 'beta', linked: true, granted: true },
    ],
  },
  {
    name: 'peak', description: '', path: 'Skills/FieldOps/peak',
    plugins: [{ name: 'beta', linked: true, granted: true }],
  },
  {
    name: 'match', description: '', path: 'Skills/FieldOps/match',
    plugins: [{ name: 'charlie', linked: true, granted: true }],
  },
];

const skillUsage = {
  days: 30,
  retentionDays: 90,
  skills: [
    { path: 'Skills/FieldOps/match', uses: 12, people: 1 },
    { path: 'Skills/FieldOps/peak', uses: 9, people: 3 },
    { path: 'Skills/Sales/a-tied', uses: 6, people: 4 },
    { path: 'Skills/Sales/z-tied', uses: 6, people: 5 },
    { path: 'Skills/missing', uses: 0, people: 0 },
  ],
  plugins: [
    { name: 'beta', uses: 15, people: 5 },
    { name: 'alpha', uses: 12, people: 8 },
    { name: 'charlie', uses: 12, people: 1 },
    { name: 'empty', uses: 0, people: 0 },
  ],
};

function plugin(name: string, canRead = true): PluginSummary {
  return {
    name,
    folders: [`Plugins/${name}`],
    canRead,
    canWrite: false,
    isOwner: false,
    skillCount: 0,
    toolCount: 0,
    owners: { roles: [], users: [] },
    writers: { roles: [], users: [] },
    readers: { restricted: true, roles: [], users: [] },
    isPrivate: false,
    hasRequested: false,
    requestNumber: null,
  } as PluginSummary;
}

const plugins = [plugin('charlie'), plugin('alpha'), plugin('beta'), plugin('empty'), plugin('locked', false)];
const extraPlugins = ['e-winner', 'f-runner', 'g-fourth'].map((name) => plugin(name));
const extraSkills = extraPlugins.map(({ name }) => ({ name, description: '', path: `Skills/${name}` }));
const extraCounts = [25, 16, 8];
const largeCatalog = {
  ...skillUsage,
  skills: [...skillUsage.skills, ...extraSkills.map(({ path }, i) => ({ path, uses: extraCounts[i], people: 1 }))],
  plugins: [...skillUsage.plugins, ...extraPlugins.map(({ name }, i) => ({ name, uses: extraCounts[i], people: 1 }))],
};

function tokenFor(userId: string) {
  return `header.${btoa(JSON.stringify({ userId }))}.signature`;
}

function Gallery() {
  const { reload } = useLibrary();
  return (
    <>
      <button onClick={reload}>Refresh</button>
      <LibraryPage filter={{ kind: 'all' }} />
    </>
  );
}

function deferredResponse() {
  let respond!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { respond = resolve; });
  return { response, respond };
}

async function renderLibrary(
  response: Response | Promise<Response>,
  fixtureSkills = skills,
  page: React.ReactNode = <Gallery />,
  fixturePlugins: PluginSummary[] | Promise<PluginSummary[]> = plugins,
  fixtureTools = [tool('weather', 'Weather')],
) {
  vi.mocked(useLibraryData).mockReturnValue({
    skills: fixtureSkills,
    tools: fixtureTools,
    pendingSkills: [],
    pendingTools: [],
    ownedSkills: new Set(fixtureSkills.map(({ name }) => name)),
    writableSkills: new Set(),
    ownedTools: new Set(),
    allowedToolsBySkill: new Map(),
    loading: false,
    error: null,
    crs: [],
    myCrNumbers: new Set(),
    reload: vi.fn(),
  } as unknown as LibraryData);
  vi.mocked(listPlugins).mockReturnValue(Promise.resolve(fixturePlugins));
  const fetchUsage = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(response));
  vi.stubGlobal('fetch', fetchUsage);
  setToken(tokenFor('alice'));
  await act(async () => {
    render(
      <MemoryRouter>
        <AdminContext.Provider value={admin}>
          <WorkspaceContext.Provider value={makeWorkspaceFixture() as WorkspaceContextValue}>
            <LibraryProvider>
              <LibraryToastProvider>
                {page}
              </LibraryToastProvider>
            </LibraryProvider>
          </WorkspaceContext.Provider>
        </AdminContext.Provider>
      </MemoryRouter>,
    );
  });
  return fetchUsage;
}

const admin = {
  isAdmin: false,
  unreadCount: 0,
  lastSeen: null,
  markSeen: vi.fn(),
  refresh: vi.fn(),
  rolesConfigCorrupted: false,
  rolesConfigErrors: [],
  runRolesRecovery: vi.fn(),
} as unknown as AdminContextValue;

function band(title: string) {
  return within(screen.getByRole('heading', { name: title }).closest('section')!);
}

function row(name: string) {
  return band('Plugins').getByRole('button', { name: new RegExp(`^${name} `) });
}

/**
 * The named plugin rows in DOM order. A row with a menu wraps in a group
 * labelled with the plugin's label; the Personal shortcut has no menu, so it
 * is asserted through `row('Personal plugin')` instead.
 */
function pluginOrder() {
  return band('Plugins').getAllByRole('group').map((group) => group.getAttribute('aria-label')!);
}

function skillOrder() {
  return band('Skills').getAllByRole('button').flatMap((button) => {
    const id = button.getAttribute('data-testid');
    return id?.startsWith('library-card-skill-') ? [id] : [];
  });
}

function toolOrder() {
  return band('Tools').getAllByRole('button').flatMap((button) => {
    const id = button.getAttribute('data-testid');
    return id?.startsWith('library-card-integration-') ? [id] : [];
  });
}

/** One `.tool` manual in the catalog, by its slug and display name. */
function tool(slug: string, name: string) {
  return { slug, name, path: `Tools/${slug}.tool`, type: 'inline' as const, setup: null, canWrite: false, variables: [] };
}

const usageTitle = /^Last \d+ days/;

function renderLargeLibrary(page: React.ReactNode = <Gallery />) {
  return renderLibrary(
    Response.json(largeCatalog), [...skills, ...extraSkills], page,
    [...plugins, ...extraPlugins].map((p) => ({ ...p, isOwner: p.canRead })),
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.mocked(listTeams).mockResolvedValue([]);
  clearToken();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Library skill usage', () => {
  it('uses the signed-in session and ranks skill cards by uses, keeping ties in catalog order', async () => {
    const fetchUsage = await renderLibrary(Response.json({ ...skillUsage, days: 28 }));
    expect(fetchUsage).toHaveBeenCalledTimes(1);
    expect(fetchUsage).toHaveBeenCalledWith('/api/skill-usage', expect.anything());
    expect(new Headers(fetchUsage.mock.calls[0][1]?.headers).get('authorization')).toBe(`Bearer ${tokenFor('alice')}`);
    expect(skillOrder()).toEqual(['match', 'peak', 'z-tied', 'a-tied', 'missing'].map((name) => `library-card-skill-${name}`));
    expect(screen.getByText(/numbers for the last 28 days/)).toBeVisible();
    const usage = within(screen.getByTestId('library-card-skill-peak')).getByTitle(usageTitle);
    expect(usage).toHaveAttribute(
      'title', 'Last 28 days\n3 people used it, 9 uses in total.\nLoads by one agent within 30 minutes count as one use per skill.',
    );
    expect(within(usage).getByText('3')).toBeVisible();
    expect(within(usage).getByText('9')).toBeVisible();
    expect(within(screen.getByTestId('library-card-skill-missing')).getByText('Not used yet')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Show all/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Audit retention/)).not.toBeInTheDocument();
  });

  it('shows one note when audit retention is shorter than the window without changing the labels', async () => {
    await renderLibrary(Response.json({ ...skillUsage, retentionDays: 14 }));
    expect(screen.getByText(/Audit retention is set to 14 days\. Counts may omit older uses/)).toBeVisible();
    expect(within(row('beta')).getByTitle(/Last 30 days\s+5 people used it, 15 uses in total/)).toBeVisible();
    expect(within(row('beta')).queryByText(/Audit retention/)).not.toBeInTheDocument();
    expect(within(screen.getByTestId('library-card-skill-peak')).getByTitle(/Last 30 days\s+3 people used it, 9 uses in total/)).toBeVisible();
  });

  it('ranks plugins by their aggregate uses, keeps ties in order, and omits usage from Personal and locked rows', async () => {
    await renderLibrary(Response.json(skillUsage));
    expect(pluginOrder()).toEqual(['beta', 'alpha', 'charlie', 'empty', 'locked']);
    // The Personal shortcut carries no plugin counts, so it ranks as a zero:
    // behind the counted rows, and in its catalog place among the zero-count
    // rows, between `empty` and `locked`.
    const personal = row('Personal plugin');
    expect(row('charlie').compareDocumentPosition(personal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(personal.compareDocumentPosition(row('empty')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const usage = within(row('alpha')).getByTitle(/8 people used it, 12 uses in total/);
    expect(within(usage).getByText('8')).toBeVisible();
    expect(within(usage).getByText('12')).toBeVisible();
    expect(within(row('empty')).getByText('Not used yet')).toBeVisible();
    expect(within(row('Personal plugin')).queryByTitle(usageTitle)).not.toBeInTheDocument();
    expect(within(row('locked')).queryByTitle(usageTitle)).not.toBeInTheDocument();
  });

  it.each(['Plugins', 'Skills'] as const)('expands %s from below and collapses from both ends', async (section) => {
    // Given
    const user = userEvent.setup();
    await renderLargeLibrary();
    const name = section.toLowerCase();
    const showAll = `Show all 8 ${name}`;
    const showFewer = `Show fewer ${name}`;
    const footer = band(section).getByRole('button', { name: showAll });
    const heading = band(section).getByRole('heading', { name: section });
    const list = document.getElementById(footer.getAttribute('aria-controls')!)!;
    const order = section === 'Plugins' ? pluginOrder : skillOrder;
    const otherOrder = section === 'Plugins' ? skillOrder : pluginOrder;

    expect(list.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(band(section).getByText('5 of 8')).toBeVisible();
    expect(footer).toHaveAttribute('aria-expanded', 'false');
    expect(order()).toHaveLength(5);
    footer.focus();

    // When
    await user.keyboard('{Enter}');

    // Then
    const [top, bottom] = band(section).getAllByRole('button', { name: showFewer });
    expect(heading.parentElement).toContainElement(top);
    expect(top).toHaveAttribute('aria-expanded', 'true');
    expect(top).toHaveAttribute('aria-controls', list.id);
    expect(bottom).toBe(footer);
    expect(bottom).toHaveFocus();
    expect(list).toContainElement(
      section === 'Plugins' ? row('locked') : screen.getByTestId('library-card-skill-a-tied'),
    );
    expect(order()).toHaveLength(8); // Expanded: every named plugin, plus Personal.
    if (section === 'Plugins') {
      expect(band(section).getByRole('button', { name: /^Personal plugin / })).toBeDefined();
    }
    expect(otherOrder()).toHaveLength(5);
    expect(localStorage.getItem(`bevel-library-show-all-${name}`)).toBeNull();

    await user.keyboard(' ');
    expect(footer).toHaveAccessibleName(showAll);
    expect(footer).toHaveFocus();
    expect(order()).toHaveLength(5);

    await user.keyboard('{Enter}');
    const [newTop] = band(section).getAllByRole('button', { name: showFewer });
    newTop.focus();
    await user.keyboard('{Enter}');
    expect(band(section).queryByRole('button', { name: showFewer })).not.toBeInTheDocument();
    expect(heading).toHaveFocus();
    expect(order()).toHaveLength(5);
  });

  it('shows the forced A–Z order in the sort toggle while a search is active', async () => {
    const user = userEvent.setup();
    await renderLargeLibrary();
    const sort = within(screen.getByRole('group', { name: 'Sort by' }));
    const mostUsed = sort.getByRole('button', { name: 'Most used' });
    const alphabetic = sort.getByRole('button', { name: 'A–Z' });
    expect(mostUsed).toHaveAttribute('aria-pressed', 'true');

    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'a');
    // A search forces A–Z, so the pressed state follows the effective sort.
    expect(alphabetic).toHaveAttribute('aria-pressed', 'true');
    expect(mostUsed).toHaveAttribute('aria-pressed', 'false');
    // And a click changes nothing while the search holds the order.
    await user.click(mostUsed);
    expect(alphabetic).toHaveAttribute('aria-pressed', 'true');
    expect(mostUsed).toHaveAttribute('aria-pressed', 'false');

    await user.clear(screen.getByRole('textbox', { name: 'Search' }));
    expect(mostUsed).toHaveAttribute('aria-pressed', 'true');
    expect(alphabetic).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows tools in A–Z order under a search, like the skills', async () => {
    const user = userEvent.setup();
    await renderLibrary(
      Response.json(skillUsage), skills, <Gallery />, plugins,
      [tool('weather', 'Weather'), tool('atlas', 'Atlas'), tool('archery', 'Archery')],
    );
    expect(toolOrder()).toEqual(
      ['weather', 'atlas', 'archery'].map((slug) => `library-card-integration-${slug}`),
    );
    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'a');
    expect(toolOrder()).toEqual(
      ['archery', 'atlas', 'weather'].map((slug) => `library-card-integration-${slug}`),
    );
  });

  it('keeps every row visible while the plugin index is still loading', async () => {
    await renderLibrary(
      Response.json({ error: 'Usage unavailable' }, { status: 503 }),
      [
        ...skills,
        ...extraSkills.map((skill, i) => ({
          ...skill,
          plugins: [{ name: ['delta', 'echo', 'foxtrot'][i], linked: true, granted: true }],
        })),
      ],
      <Gallery />,
      new Promise<PluginSummary[]>(() => {}),
    );
    // Six named rows are already in hand from the catalog while the index
    // loads, and a collapsed preview would hide one of them behind the note.
    expect(band('Plugins').getByText('Loading plugins…')).toBeVisible();
    for (const name of ['alpha', 'beta', 'charlie', 'delta', 'echo', 'foxtrot']) {
      expect(row(name)).toBeVisible();
    }
    expect(band('Plugins').queryByRole('button', { name: /Show all/ })).not.toBeInTheDocument();
  });

  it('keeps a search result out of the plugin preview', async () => {
    const user = userEvent.setup();
    await renderLargeLibrary();
    expect(band('Plugins').getByRole('button', { name: 'Show all 8 plugins' })).toBeVisible();
    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'e');
    // Six plugins match: a search result is not a top list, so nothing collapses.
    expect(pluginOrder()).toHaveLength(6);
    expect(band('Plugins').queryByRole('button', { name: /Show all/ })).not.toBeInTheDocument();
  });

  it('changes the order without changing which lists are expanded', async () => {
    // Given
    const user = userEvent.setup();
    await renderLargeLibrary();
    const sort = within(screen.getByRole('group', { name: 'Sort by' }));
    const mostUsed = sort.getByRole('button', { name: 'Most used' });
    const alphabetic = sort.getByRole('button', { name: 'A–Z' });
    expect(mostUsed).toHaveAttribute('aria-pressed', 'true');
    expect(pluginOrder()).toEqual(['e-winner', 'f-runner', 'beta', 'alpha', 'charlie']);
    expect(skillOrder()).toEqual(['e-winner', 'f-runner', 'match', 'peak', 'g-fourth'].map((name) => `library-card-skill-${name}`));

    // When
    await user.click(alphabetic);

    // Then
    expect(alphabetic).toHaveAttribute('aria-pressed', 'true');
    expect(mostUsed).toHaveAttribute('aria-pressed', 'false');
    expect(pluginOrder()).toEqual(['alpha', 'beta', 'charlie', 'e-winner', 'empty']);
    expect(skillOrder()).toEqual(['a-tied', 'e-winner', 'f-runner', 'g-fourth', 'match'].map((name) => `library-card-skill-${name}`));

    await user.click(band('Plugins').getByRole('button', { name: 'Show all 8 plugins' }));
    await user.click(band('Skills').getByRole('button', { name: 'Show all 8 skills' }));
    expect(pluginOrder()).toHaveLength(8);
    expect(skillOrder()).toHaveLength(8);
    await user.click(band('Skills').getAllByRole('button', { name: 'Show fewer skills' }).at(-1)!);
    expect(skillOrder()).toHaveLength(5);
    await user.click(mostUsed);
    expect(pluginOrder()).toHaveLength(8);
    expect(pluginOrder()[0]).toBe('e-winner');
    expect(skillOrder()).toHaveLength(5);
    expect(skillOrder()[0]).toBe('library-card-skill-e-winner');
  });

  it('starts collapsed on a fresh mount and ignores old saved choices', async () => {
    localStorage.setItem('bevel-library-show-all-plugins', 'true');
    localStorage.setItem('bevel-library-show-all-skills', 'true');
    await renderLargeLibrary();
    expect(pluginOrder()).toHaveLength(5);
    expect(skillOrder()).toHaveLength(5);
  });

  it('starts collapsed on Owned by me and when returning to Everything', async () => {
    function Back() {
      const navigate = useNavigate();
      return <button onClick={() => navigate(-1)}>Back</button>;
    }
    await renderLargeLibrary(
      <>
        <Link to="/owned">Owned by me</Link>
        <Back />
        <Routes>
          <Route path="/" element={<LibraryPage filter={{ kind: 'all' }} />} />
          <Route path="/owned" element={<LibraryPage filter={{ kind: 'owned' }} />} />
        </Routes>
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show all 8 plugins' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show all 8 skills' }));
    fireEvent.click(screen.getByRole('link', { name: 'Owned by me' }));
    expect(screen.getByRole('button', { name: 'Show all 7 plugins' })).toBeVisible();
    expect(pluginOrder()).toHaveLength(5);
    expect(skillOrder()).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Show all 8 plugins' })).toBeVisible();
    expect(pluginOrder()).toHaveLength(5);
    expect(skillOrder()).toHaveLength(5);
  });

  it('shows top plugins and skills under a team', async () => {
    vi.mocked(listTeams).mockResolvedValue([
      {
        name: 'Sales',
        plugins: [...plugins, ...extraPlugins].map(({ name }) => name),
        skills: [...skills, ...extraSkills].map(({ name }) => name),
        tools: [],
      },
    ]);
    await renderLargeLibrary(<LibraryPage filter={{ kind: 'team', group: 'Sales' }} />);
    expect(screen.getByRole('button', { name: 'Show all 8 plugins' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show all 8 skills' })).toBeVisible();
    expect(pluginOrder()).toHaveLength(5);
    expect(skillOrder()).toHaveLength(5);
  });

  it('ranks standalone skills on Personal', async () => {
    const personalPath = (name: string) => `Plugins/personal-alice/${name}`;
    await renderLibrary(
      Response.json({
        ...largeCatalog,
        skills: largeCatalog.skills.map((usage) => ({ ...usage, path: personalPath(usage.path.split('/').pop()!) })),
      }),
      [...skills, ...extraSkills].map((skill) => ({ ...skill, path: personalPath(skill.name), plugins: [] })),
      <PersonalPluginPage />,
    );
    expect(screen.getByRole('button', { name: 'Show all 8 skills' })).toBeVisible();
    expect(skillOrder()).toHaveLength(5);
    expect(skillOrder()[0]).toBe('library-card-skill-e-winner');
  });

  it('starts collapsed when switching between plugin pages', async () => {
    await renderLibrary(
      Response.json(largeCatalog),
      [...skills, ...extraSkills].map((skill) => ({
        ...skill,
        plugins: ['alpha', 'beta'].map((name) => ({ name, linked: true, granted: true })),
      })),
      <>
        <Link to="/plugins/alpha">Open Alpha</Link>
        <Link to="/plugins/beta">Open Beta</Link>
        <Routes>
          <Route path="/" element={null} />
          <Route path="/plugins/:plugin" element={<PluginPage />} />
        </Routes>
      </>,
      [...plugins, ...extraPlugins],
    );
    fireEvent.click(screen.getByRole('link', { name: 'Open Alpha' }));
    expect(skillOrder()).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 8 skills' }));
    expect(skillOrder()).toHaveLength(8);
    fireEvent.click(screen.getByRole('link', { name: 'Open Beta' }));
    expect(skillOrder()).toHaveLength(5);
  });

  it('keeps a plugin preview in catalog order when only skill usage is available', async () => {
    await renderLibrary(
      Response.json({ ...largeCatalog, plugins: undefined }),
      [...skills, ...extraSkills], <Gallery />, [...plugins, ...extraPlugins],
    );
    expect(pluginOrder()).toEqual(['alpha', 'beta', 'charlie', 'e-winner', 'empty']);
    expect(band('Plugins').queryByTitle(usageTitle)).not.toBeInTheDocument();
    expect(band('Plugins').getByRole('button', { name: 'Show all 8 plugins' })).toBeVisible();
    expect(skillOrder()).toHaveLength(5);
  });

  it('does not rank or label a denied plugin even when the catalog links a readable skill to it', async () => {
    // A readable skill linked to `locked` proves the plugin exists and even
    // carries usage through it, and the answer names counts for the plugin:
    // the row must still show and rank as nothing, because the caller
    // cannot read the plugin the counts belong to.
    const linkedSkill = {
      name: 'linked-skill', description: '', path: 'Skills/FieldOps/linked-skill',
      plugins: [{ name: 'locked', linked: true, granted: false }],
    };
    await renderLibrary(Response.json({
      ...largeCatalog,
      skills: [...largeCatalog.skills, { path: linkedSkill.path, uses: 80, people: 4 }],
      plugins: [...largeCatalog.plugins, { name: 'locked', uses: 80, people: 4 }],
    }), [...skills, linkedSkill]);
    expect(within(row('locked')).queryByTitle(usageTitle)).not.toBeInTheDocument();
    // The denied plugin sits last: without counts of its own it keeps the
    // alphabetical base order the ranking starts from.
    expect(pluginOrder().at(-1)).toBe('locked');
  });

  function skillUsageResponse() {
    return Response.json(largeCatalog);
  }

  it('shows catalog order after timeout and requests usage on the next visit', async () => {
    vi.useFakeTimers();
    const { response, respond } = deferredResponse();
    const fetchUsage = await renderLibrary(
      response, [...skills, ...extraSkills], <Gallery />, [...plugins, ...extraPlugins],
    );
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(pluginOrder()).toEqual(['alpha', 'beta', 'charlie', 'e-winner', 'empty']);
    expect(skillOrder()).toEqual(skills.map(({ name }) => `library-card-skill-${name}`));
    expect(screen.queryByTitle(usageTitle)).not.toBeInTheDocument();
    expect(fetchUsage).toHaveBeenCalledTimes(1);

    cleanup();
    const nextFetch = await renderLibrary(Response.json(skillUsage));
    await act(async () => respond(Response.json({ ...skillUsage, days: 7 })));
    expect(nextFetch).toHaveBeenCalledTimes(1);
    expect(pluginOrder()[0]).toBe('beta');
    expect(skillOrder()[0]).toBe('library-card-skill-match');
    expect(screen.getByText(/numbers for the last 30 days/)).toBeVisible();
  });

  it('shows late counts in catalog order and ranks the lists after a fast refresh', async () => {
    vi.useFakeTimers();
    const { response, respond } = deferredResponse();
    const fixtureSkills = [...skills, ...extraSkills];
    const fetchUsage = await renderLibrary(response, fixtureSkills, <Gallery />, [...plugins, ...extraPlugins]);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    const catalogPlugins = ['alpha', 'beta', 'charlie', 'e-winner', 'empty'];
    const catalogSkills = fixtureSkills.slice(0, 5).map(({ name }) => `library-card-skill-${name}`);
    expect(pluginOrder()).toEqual(catalogPlugins);
    expect(skillOrder()).toEqual(catalogSkills);
    expect(screen.queryByTitle(usageTitle)).not.toBeInTheDocument();
    expect(screen.queryByText(/numbers for the last/)).not.toBeInTheDocument();

    await act(async () => respond(Response.json(largeCatalog)));
    expect(fetchUsage).toHaveBeenCalledTimes(1);
    expect(within(row('beta')).getByTitle(/5 people used it, 15 uses in total/)).toBeVisible();
    expect(within(screen.getByTestId('library-card-skill-peak')).getByTitle(/3 people used it, 9 uses in total/)).toBeVisible();
    expect(screen.getByText(/numbers for the last 30 days/)).toBeVisible();
    expect(pluginOrder()).toEqual(catalogPlugins);
    expect(skillOrder()).toEqual(catalogSkills);
    expect(screen.getByRole('button', { name: 'Show all 8 plugins' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show all 8 skills' })).toBeVisible();

    fetchUsage.mockResolvedValue(Response.json({ ...largeCatalog, days: 28 }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh' })));
    expect(fetchUsage).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/numbers for the last 28 days/)).toBeVisible();
    expect(pluginOrder()).toEqual(['e-winner', 'f-runner', 'beta', 'alpha', 'charlie']);
    expect(skillOrder()).toEqual(['e-winner', 'f-runner', 'match', 'peak', 'g-fourth'].map((name) => `library-card-skill-${name}`));
    expect(screen.getByRole('button', { name: 'Show all 8 plugins' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show all 8 skills' })).toBeVisible();
  });

  it('keeps the ranking when a refresh answers after the wait', async () => {
    vi.useFakeTimers();
    const fetchUsage = await renderLibrary(
      Response.json(largeCatalog), [...skills, ...extraSkills], <Gallery />, [...plugins, ...extraPlugins],
    );
    const rankedPlugins = pluginOrder();
    expect(rankedPlugins[0]).toBe('e-winner');

    // The refresh's answer is slower than the page's one-second wait, and it
    // names a different ranking. Only a FAST refresh's counts rank the page
    // again, so the lists keep the ranking on screen, marker and all.
    let respond!: (response: Response) => void;
    fetchUsage.mockReturnValue(new Promise<Response>((resolve) => { respond = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    await act(async () =>
      respond(Response.json({
        ...largeCatalog,
        days: 45,
        plugins: [{ name: 'locked', uses: 999, people: 4 }, ...largeCatalog.plugins],
      })),
    );
    expect(pluginOrder()).toEqual(rankedPlugins);
    expect(screen.getByText(/numbers for the last 30 days/)).toBeVisible();
  });

  it('keeps both lists ranked after a failed refresh', async () => {
    const fetchUsage = await renderLibrary(skillUsageResponse());
    const rankedPlugins = pluginOrder();
    const rankedSkills = skillOrder();
    fetchUsage.mockResolvedValue(Response.json({ error: 'Usage unavailable' }, { status: 503 }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh' })));
    expect(fetchUsage).toHaveBeenCalledTimes(2);
    expect(pluginOrder()).toEqual(rankedPlugins);
    expect(skillOrder()).toEqual(rankedSkills);
    expect(within(row('beta')).getByTitle(/Last 30 days\s+5 people used it, 15 uses in total/)).toBeVisible();
  });

  it('keeps catalog order and lets both lists expand when the usage request fails', async () => {
    const catalogSkills = [...skills, ...extraSkills].map(({ name }) => `library-card-skill-${name}`);
    const catalogPlugins = ['alpha', 'beta', 'charlie', 'e-winner', 'empty', 'f-runner', 'g-fourth', 'locked'];
    await renderLibrary(
      Response.json({ error: 'Usage unavailable' }, { status: 503 }),
      [...skills, ...extraSkills], <Gallery />, [...plugins, ...extraPlugins],
    );
    expect(skillOrder()).toEqual(catalogSkills.slice(0, 5));
    expect(pluginOrder()).toEqual(catalogPlugins.slice(0, 5));
    expect(screen.queryByTitle(usageTitle)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show all 8 skills' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show all 8 plugins' }));
    expect(skillOrder()).toEqual(catalogSkills);
    expect(pluginOrder()).toEqual(catalogPlugins);
    expect(band('Plugins').getByRole('button', { name: /^Personal plugin / })).toBeDefined();
  });
});
