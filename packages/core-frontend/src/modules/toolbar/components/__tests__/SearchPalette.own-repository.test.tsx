import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { SearchPalette } from '../SearchPalette';
import { listSkills } from '../../../library/services/library.api';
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
import { configureSpaceAddresses } from '../../../spaces/utils/space-address';
import { ActiveAppIdContext, AppRegistryContext, makeRegistry, type AppDef } from '../../../../core/registry';

/**
 * Old-layout hunt 2: the palette's pages in a NEW deployment. Two spaces of
 * their own repositories (Knowledge "Field Notes", Skills & Tools "Team
 * Tools"), no `primary`. The space on screen is "Field Notes", whose
 * repository's top IS the space: a loose page at its top, and folders a
 * person named `Clients` and `Skills`.
 *
 * The pages of the repository on screen come from its tree only
 * (`knowledgeFiles`); the server's hits for it are dropped as doubles. So a
 * page `knowledgeFiles` leaves out is not found by search at all.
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
  useCreatePage: () => ({ knowledgeRoot: 'knowledge-base', createPage: vi.fn(), pageFolder: null, pageFolderSettled: true }),
}));
vi.mock('../../../../lib/api', () => ({ authFetch: vi.fn(async () => ({ ok: true, status: 200 })) }));

const KB = 'knowledge-base';
const ON_SCREEN = '~field-notes~main';
const file = (relativePath: string): FileTreeEntry => ({ name: relativePath.split('/').pop()!, relativePath, type: 'file' });
const dir = (relativePath: string, children: FileTreeEntry[]): FileTreeEntry => ({ name: relativePath.split('/').pop()!, relativePath, type: 'directory', children });

/** The checkout of "Field Notes": the space is the whole repository. */
const WITH_A_SKILLS_FOLDER = dir('', [
  dir(KB, [
    file(`${KB}/Welcome.md`),
    dir(`${KB}/Clients`, [file(`${KB}/Clients/Acme.md`)]),
    dir(`${KB}/Skills`, [file(`${KB}/Skills/Interviewing.md`)]),
  ]),
]);
/** The same space with no folder named like an old root. */
const PLAIN = dir('', [dir(KB, [file(`${KB}/Welcome.md`), dir(`${KB}/Clients`, [file(`${KB}/Clients/Acme.md`)])])]);

const summary = (s: Partial<SpaceSummary> & Pick<SpaceSummary, 'id' | 'name'>): SpaceSummary => ({
  app: 'knowledge', description: '', owned: false, kind: 'space', source: 'hexis', repositoryKey: null, defaultBranch: null, folder: '', mirror: null, ...s,
});
const NOTES = summary({ id: 'notes', name: 'Field Notes', repositoryKey: 'field-notes', defaultBranch: ON_SCREEN }) as ReachableSpace;
const TOOLS = summary({ id: 'tools', app: 'skills', name: 'Team Tools', repositoryKey: 'team-tools', defaultBranch: '~team-tools~main' }) as ReachableSpace;

function renderPalette(tree: FileTreeEntry) {
  const git = { status: { branch: ON_SCREEN, hasUpstream: true, unmergedFromUpstream: false } } as unknown as GitContextValue;
  const admin: AdminContextValue = { isAdmin: false, isAdminLoading: false, unreadCount: 0, lastSeen: null, markSeen: () => {}, refresh: () => {} };
  const spaces: SpacesState = { spaces: [NOTES, TOOLS], personal: [], mayManage: false, loading: false, known: true, refresh: async () => {}, put: () => {} };
  const apps: AppDef[] = [{ id: 'knowledge', label: 'Knowledge', path: '/knowledge', order: 10, element: <></> }];
  return render(
    <MemoryRouter initialEntries={['/knowledge/Field%20Notes']}>
      <AppRegistryContext.Provider value={makeRegistry({ apps })}>
        <ActiveAppIdContext.Provider value="knowledge">
          <AuthContext.Provider value={authValue({ user: { id: 'u1', email: 'juan@example.com', name: 'Juan', onboardingDone: true } })}>
            <AdminContext.Provider value={admin}>
              <InviteDialogContext.Provider value={{ open: () => {}, invitedRevision: 0 }}>
                <SpacesContext.Provider value={spaces}>
                  <WorkspaceContext.Provider value={makeWorkspaceFixture({ fileTree: tree, kbDirName: KB, workspaceBranch: ON_SCREEN })}>
                    <GitContext.Provider value={git}>
                      <SearchPalette compact={false} />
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
/** What the server finds in "Field Notes" — dropped by the palette as the repository on screen. */
const inNotes = (path: string): FoundFile => ({ spaceId: 'notes', space: 'Field Notes', app: 'knowledge', path, name: path.split('/').pop()! });

async function search(tree: FileTreeEntry, text: string, hits: FoundFile[]) {
  api.find.mockResolvedValue(hits);
  const user = userEvent.setup();
  renderPalette(tree);
  await user.click(screen.getByRole('button', { name: /search every space/i }));
  await user.type(input(), text);
  await waitFor(() => expect(api.find).toHaveBeenCalled());
  await pause(300);
  return pageRows();
}

beforeEach(() => {
  resetOnboardingForTests();
  // What SpacesProvider says once the list is read: this deployment's spaces, no `primary`.
  configureSpaceAddresses({ spaces: [NOTES, TOOLS], personal: [] });
  api.find.mockReset().mockResolvedValue([]);
});

describe('SearchPalette in a space of its own repository', () => {
  it('finds the page at the top of the space', async () => {
    expect((await search(PLAIN, 'welcome', [inNotes('Welcome.md')])).some((r) => r.startsWith('Welcome'))).toBe(true);
  });

  // Was said "Knowledge" (`pageLocation`, toolbar/search/sources.ts), where a
  // hit of another space says its space. Fixed in "fix: locate a page at the
  // top of its space by the space's name".
  it("locates the page at the top of the space by the space's name", async () => {
    expect(await search(PLAIN, 'welcome', [])).toContain('WelcomeField Notes');
  });

  it('locates a page in a folder the person called KnowledgeBase by that folder', async () => {
    const tree = dir('', [dir(KB, [dir(`${KB}/KnowledgeBase`, [file(`${KB}/KnowledgeBase/Plan.md`)])])]);
    expect(await search(tree, 'plan', [])).toContain('PlanKnowledgeBase');
  });

  it('finds a page in a folder of the space', async () => {
    expect((await search(PLAIN, 'acme', [inNotes('Clients/Acme.md')])).some((r) => r.startsWith('Acme'))).toBe(true);
  });

  // FAULT. Rendered: the Pages group has NO "Welcome" row. The server's hit
  // for "Field Notes" is dropped as the repository on screen, and the tree's
  // own pages come from `knowledgeFiles`, which, on seeing a top folder named
  // `Skills`, reads the checkout as the old split layout and keeps only
  // `KnowledgeBase/` plus non-reserved folders: loose top files are gone.
  // A person types the name of the space's front page and search finds nothing.
  // Fixed: pages are found by the space a file lies in (`fileIsKnowledge`).
  it('finds the page at the top of a space that has a folder called Skills', async () => {
    expect((await search(WITH_A_SKILLS_FOLDER, 'welcome', [inNotes('Welcome.md')])).some((r) => r.startsWith('Welcome'))).toBe(true);
  });

  // FAULT. Rendered: no "Interviewing" row. `Skills` at the top of a Knowledge
  // space is the person's own folder, but `knowledgeFiles` skips every folder
  // named like a reserved root (`KnowledgeBase`, `Skills`, `Plugins`, `Data`,
  // `Agents`, `Workflows`) at every depth.
  // Fixed: no folder is skipped for its name.
  it('finds a page in a top folder the person called Skills', async () => {
    expect(
      (await search(WITH_A_SKILLS_FOLDER, 'interviewing', [inNotes('Skills/Interviewing.md')])).some((r) => r.startsWith('Interviewing')),
    ).toBe(true);
  });
});

/**
 * Old-layout hunt, by space: an item's location in the palette
 * (`itemLocation`, toolbar/search/sources.ts) says "Skills" for a path under
 * a top `Skills/`, the old shared root. CLEARED: a catalogue path starts with
 * its space's name, so in a new deployment only a space named "Skills"
 * matches, and then "Skills" is that space's name; a folder called Skills
 * inside another space is not matched.
 */
describe('SearchPalette: where a skill of a space lies', () => {
  async function itemRows(skills: { name: string; description: string; path: string }[], text: string) {
    vi.mocked(listSkills).mockResolvedValue(skills as Awaited<ReturnType<typeof listSkills>>);
    const user = userEvent.setup();
    renderPalette(PLAIN);
    await user.click(screen.getByRole('button', { name: /search every space/i }));
    await user.type(input(), text);
    const g = await screen.findByRole('group', { name: 'Skills, tools & plugins' });
    return within(g).getAllByRole('option').map((o) => o.textContent ?? '');
  }

  it('says Skills & Tools for a skill under a folder called Skills in a space', async () => {
    const rows = await itemRows([{ name: 'interviewing', description: '', path: 'Team Tools/Skills/interviewing' }], 'interviewing');
    expect(rows.some((r) => r.startsWith('interviewing') && r.includes('Skills & Tools'))).toBe(true);
  });

  it('says Skills, the space name, for a skill of a space named Skills', async () => {
    configureSpaceAddresses({ spaces: [NOTES, { ...TOOLS, name: 'Skills' }], personal: [] });
    const rows = await itemRows([{ name: 'deploy', description: '', path: 'Skills/deploy' }], 'deploy');
    expect(rows.some((r) => r.startsWith('deploy') && r.endsWith('Skills'))).toBe(true);
  });
});
