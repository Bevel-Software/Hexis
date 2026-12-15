import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { SearchPalette } from '../SearchPalette';
import { GitContext, type GitContextValue } from '../../../git/state/git.context';
import { WorkspaceContext } from '../../../workspace/state/workspace.context';
import { makeWorkspaceFixture } from '../../../workspace/__tests__/testFixtures';
import { AdminContext, type AdminContextValue } from '../../../admin/state/admin.context';
import { AuthContext } from '../../../auth/state/auth.context';
import { authValue } from '../../../library/__tests__/auth-harness';
import { InviteDialogContext } from '../../../onboarding/state/invite-dialog.context';
import { resetOnboardingForTests } from '../../../onboarding/state/onboarding';
import { SpacesContext, type SpacesState } from '../../../spaces/state/spaces-context';
import type { FoundFile, SpaceSummary } from '../../../spaces/services/spaces.api';
import type { ReachableSpace } from '../../../spaces/utils/space-location';
import { addressInSpace } from '../../../spaces/utils/space-address';
import { personalSpaceAddress } from '../../../spaces/utils/personal-space-address';
import { ActiveAppIdContext, AppRegistryContext, makeRegistry, type AppDef } from '../../../../core/registry';

/**
 * "Search every space" through the rendered palette (commit 69667a9dd): the
 * pages of other spaces are asked of the server once two characters are
 * typed and the typing pauses, and merged with the pages of the tree on screen.
 */
const api = vi.hoisted(() => ({ find: vi.fn<(text: string, app: string) => Promise<FoundFile[]>>() }));
vi.mock('../../../spaces/services/spaces.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../spaces/services/spaces.api')>()),
  findFilesInSpaces: api.find,
}));
vi.mock('../../../library/services/library.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../library/services/library.api')>()),
  listSkills: vi.fn(async () => []),
}));
vi.mock('../../../secrets-vault/services/tool-secrets.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../secrets-vault/services/tool-secrets.api')>()),
  listToolSecrets: vi.fn(async () => []),
}));
vi.mock('../../../library/services/plugins.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../library/services/plugins.api')>()),
  listPlugins: vi.fn(async () => []),
}));
vi.mock('../../../workspace/hooks/useCreatePage', () => ({
  useCreatePage: () => ({ knowledgeRoot: 'knowledge-base/KnowledgeBase', createPage: vi.fn(), pageFolder: null, pageFolderSettled: true }),
}));
vi.mock('../../../../lib/api', () => ({ authFetch: vi.fn(async () => ({ ok: true, status: 200 })) }));

const KB = 'knowledge-base';
const ON_SCREEN = '~primary~main';
const file = (relativePath: string): FileTreeEntry => ({ name: relativePath.split('/').pop()!, relativePath, type: 'file' });
const dir = (relativePath: string, children: FileTreeEntry[]): FileTreeEntry => ({ name: relativePath.split('/').pop()!, relativePath, type: 'directory', children });
const TREE = dir('', [
  dir(KB, [dir(`${KB}/KnowledgeBase`, [dir(`${KB}/KnowledgeBase/GTM`, [file(`${KB}/KnowledgeBase/GTM/Pricing.md`), file(`${KB}/KnowledgeBase/GTM/Team pricing.md`)])])]),
]);

const summary = (s: Partial<SpaceSummary> & Pick<SpaceSummary, 'id' | 'name'>): SpaceSummary => ({
  app: 'knowledge', description: '', owned: false, kind: 'shared', source: 'hexis', repositoryKey: null, defaultBranch: null, folder: '', mirror: null, ...s,
});
const HERE = summary({ id: 'kb', name: 'KnowledgeBase', source: 'mirror', repositoryKey: 'primary', defaultBranch: ON_SCREEN, folder: 'KnowledgeBase' }) as ReachableSpace;
const SALES = summary({ id: 'sales', name: 'Sales Handbook', repositoryKey: 'sales-handbook', defaultBranch: '~sales-handbook~main' }) as ReachableSpace;
const MINE = summary({ id: 'mine', name: "Juan's Knowledge", kind: 'personal', source: 'database', owned: true });

const found = (spaceId: string, space: string, path: string): FoundFile => ({ spaceId, space, app: 'knowledge', path, name: path.split('/').pop()! });
const SALES_GUIDE = found('sales', 'Sales Handbook', 'Deals/Pricing guide.md');
const HERE_AGAIN = found('kb', 'KnowledgeBase', 'GTM/Pricing.md');
const MY_NOTE = found('mine', "Juan's Knowledge", 'notes/Pricing mine.md');

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPalette() {
  const git = { status: { branch: ON_SCREEN, hasUpstream: true, unmergedFromUpstream: false } } as unknown as GitContextValue;
  const admin: AdminContextValue = { isAdmin: false, isAdminLoading: false, unreadCount: 0, lastSeen: null, markSeen: () => {}, refresh: () => {} };
  const spaces: SpacesState = { spaces: [HERE, SALES], personal: [MINE], mayManage: false, loading: false, known: true, refresh: async () => {}, put: () => {} };
  const apps: AppDef[] = [{ id: 'knowledge', label: 'Knowledge', path: '/knowledge', order: 10, element: <></> }];
  return render(
    <MemoryRouter initialEntries={['/knowledge/KnowledgeBase']}>
      <AppRegistryContext.Provider value={makeRegistry({ apps })}>
        <ActiveAppIdContext.Provider value="knowledge">
          <AuthContext.Provider value={authValue({ user: { id: 'u1', email: 'juan@example.com', name: 'Juan', onboardingDone: true } })}>
            <AdminContext.Provider value={admin}>
              <InviteDialogContext.Provider value={{ open: () => {}, invitedRevision: 0 }}>
                <SpacesContext.Provider value={spaces}>
                  <WorkspaceContext.Provider value={makeWorkspaceFixture({ fileTree: TREE })}>
                    <GitContext.Provider value={git}>
                      <SearchPalette compact={false} />
                      <LocationProbe />
                    </GitContext.Provider>
                  </WorkspaceContext.Provider>
                </SpacesContext.Provider>
              </InviteDialogContext.Provider>
            </AdminContext.Provider>
          </AuthContext.Provider>
        </ActiveAppIdContext.Provider>
      </AppRegistryContext.Provider>
    </MemoryRouter>,
  );
}

const input = () => screen.getByRole('combobox', { name: /search or run a command/i });
const pageRows = () => {
  const g = screen.queryByRole('group', { name: 'Pages' });
  return g ? within(g).getAllByRole('option').map((o) => o.textContent ?? '') : [];
};
const pause = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

async function open() {
  const user = userEvent.setup();
  renderPalette();
  await user.click(screen.getByRole('button', { name: /search every space/i }));
  return user;
}

/** A promise and its resolver, for an answer that comes when the test says. */
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  resetOnboardingForTests();
  api.find.mockReset().mockResolvedValue([]);
});

describe('SearchPalette: pages of every space', () => {
  it('asks nothing under two characters', async () => {
    const user = await open();
    await user.type(input(), 'p');
    await pause(400);
    await user.type(input(), ' ');
    await pause(400);
    // "p " trims to one character.
    expect(api.find).not.toHaveBeenCalled();
  });

  it('asks once after the pause, not once per keystroke, for Knowledge pages', async () => {
    const user = await open();
    await user.type(input(), 'pricing');
    await waitFor(() => expect(api.find).toHaveBeenCalled());
    await pause(400);
    expect(api.find.mock.calls).toEqual([['pricing', 'knowledge']]);
  });

  it('merges the hits with the local pages, ranked by name, each with its space and folders', async () => {
    api.find.mockResolvedValue([SALES_GUIDE]);
    const user = await open();
    await user.type(input(), 'pricing');
    await waitFor(() => expect(pageRows().some((r) => r.includes('Pricing guide'))).toBe(true));
    const rows = pageRows();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/^Pricing(?! guide)/);
    expect(rows[1]).toMatch(/^Pricing guide/);
    expect(rows[1]).toContain('Sales Handbook / Deals');
    expect(rows[2]).toMatch(/^Team pricing/);
  });

  it('does not double a hit of the repository on screen, and opens another space\'s hit at its address', async () => {
    api.find.mockResolvedValue([HERE_AGAIN, SALES_GUIDE]);
    const user = await open();
    await user.type(input(), 'pricing');
    await waitFor(() => expect(pageRows().some((r) => r.includes('Pricing guide'))).toBe(true));
    expect(pageRows().filter((r) => /^Pricing(?! guide)/.test(r))).toHaveLength(1);
    await user.click(screen.getByRole('option', { name: /Pricing guide/ }));
    expect(screen.getByTestId('location').textContent).toBe(addressInSpace(SALES, 'Deals/Pricing guide.md'));
  });

  it('opens a hit in the own personal space at its personal address', async () => {
    api.find.mockResolvedValue([MY_NOTE]);
    const user = await open();
    await user.type(input(), 'pricing mine');
    const row = await screen.findByRole('option', { name: /Pricing mine/ });
    expect(row.textContent).toContain("Juan's Knowledge / notes");
    await user.click(row);
    expect(screen.getByTestId('location').textContent).toBe(personalSpaceAddress('knowledge', 'notes/Pricing mine.md'));
  });

  it('leaves the local rows as they are when the request fails', async () => {
    api.find.mockRejectedValue(new Error('500'));
    const user = await open();
    await user.type(input(), 'pricing');
    await waitFor(() => expect(api.find).toHaveBeenCalled());
    await pause(50);
    const rows = pageRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^PricingGTM/);
    expect(rows[1]).toMatch(/^Team pricing/);
  });

  it('keeps an answer while the typed text still starts with it, and drops it when it does not', async () => {
    const second = later<FoundFile[]>();
    api.find.mockImplementation(async (text) => (text === 'pri' ? [SALES_GUIDE] : second.promise));
    const user = await open();
    await user.type(input(), 'pri');
    await waitFor(() => expect(pageRows().some((r) => r.includes('Pricing guide'))).toBe(true));
    // "pric" starts with "pri": the earlier answer stays while the next loads.
    await user.type(input(), 'c');
    await pause(300);
    expect(api.find).toHaveBeenLastCalledWith('pric', 'knowledge');
    expect(pageRows().some((r) => r.includes('Pricing guide'))).toBe(true);
    // "gui" does not: the answer for "pri" is not shown for it, though its name would match.
    await user.clear(input());
    await user.type(input(), 'gui');
    expect(pageRows().some((r) => r.includes('Pricing guide'))).toBe(false);
    await pause(300);
    expect(pageRows().some((r) => r.includes('Pricing guide'))).toBe(false);
    second.resolve([]);
  });

  it('never shows an answer that comes back after the text changed', async () => {
    const first = later<FoundFile[]>();
    api.find.mockImplementation(async (text) => (text === 'gu' ? first.promise : new Promise<FoundFile[]>(() => {})));
    const user = await open();
    await user.type(input(), 'gu');
    await waitFor(() => expect(api.find).toHaveBeenCalledWith('gu', 'knowledge'));
    await user.clear(input());
    await user.type(input(), 'pr');
    await waitFor(() => expect(api.find).toHaveBeenCalledWith('pr', 'knowledge'));
    await act(async () => first.resolve([SALES_GUIDE]));
    await pause(50);
    expect(pageRows().some((r) => r.includes('Pricing guide'))).toBe(false);
  });
});
