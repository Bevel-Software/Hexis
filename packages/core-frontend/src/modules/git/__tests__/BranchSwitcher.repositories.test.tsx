import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { configureOtherRepositoryDefaults, type BranchInfo } from '@bevel-software/platform-shared';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import { BranchSwitcher } from '../components/BranchSwitcher';
import { ConfirmProvider } from '../../../shared/components';
import { GitContext, type GitContextValue } from '../state/git.context';
import { AuthContext, type AuthContextValue } from '../../auth';
import { WorkspaceContext, type WorkspaceContextValue } from '../../workspace';
import { SpacesContext, type ReachableSpace, type SpacesState } from '../../spaces';
import { OpenChangeRequestDialog } from '../../pr/components/OpenChangeRequestDialog';

/**
 * A draft of repository B, where the first space is in repository A: the
 * switcher's "propose into…" list and the open-change-request dialog both
 * lead with B's default branch and choose it. A's default is only another
 * branch.
 */

const A_MAIN = '~alpha~main';
const B_MAIN = '~beta~trunk';
const B_DRAFT = '~beta~alice/fix';

const SPACES: ReachableSpace[] = [
  spaceFixture({ id: 'sp-a', name: 'KnowledgeBase', repositoryKey: 'alpha', defaultBranch: A_MAIN }),
  spaceFixture({ id: 'sp-b', name: 'Handbook', repositoryKey: 'beta', defaultBranch: B_MAIN }),
];

const BRANCHES: BranchInfo[] = [
  { name: A_MAIN, isProtected: true, hasRemote: true },
  { name: '~alpha~bob/other', isProtected: false, hasRemote: true },
  { name: B_MAIN, isProtected: true, hasRemote: true },
  { name: B_DRAFT, isProtected: false, hasRemote: true },
];

const auth = {
  user: { id: 'u1', email: 'alice@example.com', name: 'Alice' },
  token: 't',
  isLoading: false,
  login: async () => {},
  logout: () => {},
} as unknown as AuthContextValue;

function makeGit(): GitContextValue {
  return {
    status: { branch: B_DRAFT, hasUpstream: true, unmergedFromUpstream: false },
    branches: BRANCHES,
    availability: 'ready',
    lastError: null,
    refreshStatus: async () => null,
    refreshBranches: async () => {},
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

const spacesState: SpacesState = {
  spaces: SPACES,
  mayManage: false,
  loading: false,
  known: true,
  refresh: async () => {},
  put: () => {},
} as unknown as SpacesState;

function Providers({ children, at = '/knowledge/Handbook?draft=alice%2Ffix' }: { children: React.ReactNode; at?: string }) {
  const ws = { workspaceId: encodeURIComponent(B_DRAFT), openFilePath: null } as unknown as WorkspaceContextValue;
  return (
    <MemoryRouter initialEntries={[at]}>
      <ConfirmProvider>
        <AuthContext.Provider value={auth}>
          <WorkspaceContext.Provider value={ws}>
            <SpacesContext.Provider value={spacesState}>
              <GitContext.Provider value={makeGit()}>{children}</GitContext.Provider>
            </SpacesContext.Provider>
          </WorkspaceContext.Provider>
        </AuthContext.Provider>
      </ConfirmProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  configureSpaces(SPACES);
  // What the spaces provider does once the list is read.
  configureOtherRepositoryDefaults([A_MAIN, B_MAIN]);
});
afterEach(() => {
  configureOtherRepositoryDefaults([]);
  configureSpaces(firstSpaces());
});

describe('BranchSwitcher on a draft of repository B', () => {
  it("leads the propose-into list with B's default branch, marked default; A's is not", () => {
    const view = render(
      <Providers>
        <BranchSwitcher />
      </Providers>,
    );
    fireEvent.click(view.container.querySelector('button')!);
    fireEvent.click(screen.getByText('Propose this draft as a change request into…'));
    const list = screen.getByText('Cancel').closest('div')!.parentElement!;
    const targets = within(list).getAllByRole('button').filter((b) => b.textContent !== 'Cancel');
    // B's default first, with the default mark; A's default after it, without.
    expect(targets[0]!.querySelector('[title]')).toHaveAttribute('title', 'trunk');
    expect(targets[0]).toHaveTextContent(/default/i);
    expect(targets[0]!.className).toContain('bg-emerald-50');
    const aRow = targets.find((b) => b.querySelector('[title="main"]'))!;
    expect(aRow).toBeDefined();
    expect(aRow).not.toHaveTextContent(/default/i);
    expect(aRow.className).not.toContain('bg-emerald-50');
  });
});

it('BranchSwitcher is not there in a space kept in the database, which has no drafts', () => {
  const own = spaceFixture({
    id: 'sp-own', name: 'Alice', kind: 'personal', source: 'database',
    repositoryKey: null, defaultBranch: '~~5f0c1a52-3f0e-4c1b-9b7e-0a1b2c3d4e5f', folder: '',
  });
  configureSpaces([...SPACES, own]);
  render(
    <Providers at="/knowledge/Alice/notes.md">
      <BranchSwitcher />
    </Providers>,
  );
  expect(screen.queryByRole('button')).toBeNull();
});

describe('OpenChangeRequestDialog on a draft of repository B', () => {
  it("preselects B's default branch and marks it default", () => {
    render(
      <Providers>
        <OpenChangeRequestDialog open onClose={vi.fn()} sourceBranch={B_DRAFT} />
      </Providers>,
    );
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(select.value).toBe(B_MAIN);
    const options = [...select.options];
    expect(options[0]!.value).toBe(B_MAIN);
    expect(options[0]!.textContent).toMatch(/\(default\)$/);
    const aOption = options.find((o) => o.value === A_MAIN)!;
    expect(aOption.textContent).not.toMatch(/default/);
    expect(options.map((o) => o.value)).not.toContain(B_DRAFT);
  });
});
