import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import {
  DEFAULT_BRANCH,
  type BranchInfo,
  type WorkingTreeStatus,
} from '@bevel-software/platform-shared';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';

// BranchSwitcher fetches `roles.yaml` access on mount to determine whether the
// current user is an admin (the backend treats "can write roles.yaml" as the
// admin-membership signal). Default the mock to `canWrite: false` so the
// existing author-only / dropdown tests keep their non-admin semantics;
// admin-specific cases below override the resolved value in `beforeEach`.
vi.mock('../../access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../access')>()),
  fetchFileAccess: vi.fn().mockResolvedValue({
    canWrite: false,
      canDownload: false,
    eligible: { roles: [], users: [] },
  }),
}));
import { suggestionsBranchPrefixFor } from '@bevel-software/platform-shared';
import { fetchFileAccess } from '../../access';

import { BranchSwitcher } from '../components/BranchSwitcher';
import { ConfirmProvider } from '../../../shared/components';
import { askBeforeBranchDelete } from '../state/branch-delete-confirm';
import { GitContext, type GitContextValue } from '../state/git.context';
import { AuthContext, type AuthContextValue } from '../../auth';
import { WorkspaceContext, type WorkspaceContextValue } from '../../workspace';

function makeStatus(overrides: Partial<WorkingTreeStatus> = {}): WorkingTreeStatus {
  return {
    branch: 'alice/draft',
    hasUpstream: true,
    unmergedFromUpstream: false,
    ...overrides,
  };
}

function makeGit(overrides: Partial<GitContextValue> = {}): GitContextValue {
  const branches: BranchInfo[] = [];
  return {
    status: makeStatus(),
    branches,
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
    ...overrides,
  };
}

// BranchSwitcher mounts DirtySwitchDialog + ShareChangesDialog (both closed),
// whose hook bodies still reach into Auth / Chat / Workspace on mount.
const auth = {
  user: { id: 'u1', email: 'alice@example.com', name: 'Alice' },
  token: 't',
  isLoading: false,
  login: async () => {},
  logout: () => {},
} as unknown as AuthContextValue;

const workspace = {
  workspaceId: 'ws-1',
  openFilePath: null,
} as unknown as WorkspaceContextValue;

function renderSwitcher(git: GitContextValue = makeGit(), authValue: AuthContextValue = auth) {
  return render(
    <MemoryRouter>
      <ConfirmProvider>
      <AuthContext.Provider value={authValue}>
        <WorkspaceContext.Provider value={workspace}>
          <GitContext.Provider value={git}>
            <BranchSwitcher />
          </GitContext.Provider>
        </WorkspaceContext.Provider>
      </AuthContext.Provider>
      </ConfirmProvider>
    </MemoryRouter>,
  );
}

// The dropdown is portaled to document.body (position: fixed) so the toolbar's
// mobile second row — which clips with overflow-x-auto/overflow-y-hidden —
// cannot hide it. These tests guard that portal and the click-outside handler,
// which now has to span both the trigger and the portaled panel.
describe('BranchSwitcher dropdown', () => {
  const PANEL_ANCHOR = 'Start a shared draft…';

  it('portals the dropdown panel to document.body, outside the trigger wrapper', () => {
    renderSwitcher();
    const trigger = screen.getByTitle('Your active shared draft');
    expect(screen.queryByText(PANEL_ANCHOR)).toBeNull();

    fireEvent.click(trigger);

    const anchor = screen.getByText(PANEL_ANCHOR);
    const panel = anchor.closest('div.fixed');
    expect(panel).not.toBeNull();
    // Portaled straight to <body>, not nested in the BranchSwitcher wrapper —
    // that is what escapes the toolbar's overflow clip on mobile.
    expect(panel?.parentElement).toBe(document.body);
    const wrapper = trigger.closest('div.relative');
    expect(wrapper).not.toBeNull();
    expect(wrapper).not.toContainElement(anchor);
  });

  it('keeps the menu open when a click lands inside the portaled panel', () => {
    renderSwitcher();
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    const anchor = screen.getByText(PANEL_ANCHOR);

    // Regression guard: the panel lives outside the trigger ref, so the
    // click-outside handler must also check panelRef — otherwise the first
    // mousedown inside the panel would close the menu before any click lands.
    fireEvent.mouseDown(anchor);

    expect(screen.getByText(PANEL_ANCHOR)).toBeInTheDocument();
  });

  it('closes the menu when a click lands outside both trigger and panel', () => {
    renderSwitcher();
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    expect(screen.getByText(PANEL_ANCHOR)).toBeInTheDocument();

    fireEvent.mouseDown(document.body);

    expect(screen.queryByText(PANEL_ANCHOR)).toBeNull();
  });

  // Clamping `left` alone is not enough to keep the panel on screen: on a
  // phone narrower than the panel there is no left edge that fits a fixed
  // 400px, so the width has to give too.
  it.each([375, 320])('keeps the panel inside a %ipx viewport', (viewport) => {
    const testWindow = window as typeof window & {
      happyDOM: { setInnerWidth(value: number): void };
    };
    testWindow.happyDOM.setInnerWidth(viewport);

    renderSwitcher();
    fireEvent.click(screen.getByTitle('Your active shared draft'));

    const panel = screen.getByText(PANEL_ANCHOR).closest('div.fixed') as HTMLElement;
    const MARGIN = 8;
    const left = Number.parseFloat(panel.style.left);
    const width = Number.parseFloat(panel.style.width);
    expect(left).toBeGreaterThanOrEqual(MARGIN);
    expect(left + width).toBeLessThanOrEqual(viewport - MARGIN);
  });
});

// Delete affordance: a freshly-published draft has `hasRemote: true`, which
// the legacy `canDelete = !hasRemote && !isProtected && !current` rule hid
// (the orphan-cleanup mental model). Now the picker also offers delete for
// drafts authored by the current user (per `<email-localpart>/...` naming),
// and routes the destructive remote-delete through a confirm dialog.
describe('BranchSwitcher: naming a new draft', () => {
  it.each([
    ['alice@example.com', 'alice/fix-the-typo'],
    // No usable local-part: the person's own `suggestions/` prefix, which they can delete.
    ['+++@example.com', 'suggestions/user-u1/fix-the-typo'],
    // A local-part no branch name can start with (`-ops`) is no prefix either.
    ['_ops@example.com', 'suggestions/_ops-u1/fix-the-typo'],
  ])("gives a draft made as %s the prefix that makes it its maker's own", async (email, expected) => {
    const user = { id: 'u1', email, name: 'Someone' };
    const createBranch = vi.fn(async () => {});
    renderSwitcher(makeGit({ createBranch }), { ...auth, user } as unknown as AuthContextValue);
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    fireEvent.click(screen.getByText('Start a shared draft…'));
    const input = screen.getByPlaceholderText('e.g. Add owner to Checkout process');
    fireEvent.change(input, { target: { value: 'Fix the typo' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(createBranch).toHaveBeenCalledWith(expected));
  });

  it('never sends a name without a prefix: with nobody signed in it creates nothing', async () => {
    const createBranch = vi.fn(async () => {});
    renderSwitcher(makeGit({ createBranch }), { ...auth, user: null } as unknown as AuthContextValue);
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    fireEvent.click(screen.getByText('Start a shared draft…'));
    const input = screen.getByPlaceholderText('e.g. Add owner to Checkout process');
    fireEvent.change(input, { target: { value: 'Fix the typo' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    // The input is still there with what was typed: nothing was created or navigated to.
    await waitFor(() => expect(screen.getByPlaceholderText('e.g. Add owner to Checkout process')).toHaveValue('Fix the typo'));
    expect(createBranch).not.toHaveBeenCalled();
  });
});

describe('BranchSwitcher: author-can-delete affordance', () => {
  beforeEach(() => {
    vi.mocked(fetchFileAccess).mockResolvedValue({
      canRead: true,
      canWrite: false,
      canDownload: false,
      canOwner: false,
      eligible: { roles: [], users: [] },
      readers: { restricted: false, roles: [], users: [] },
      owners: { roles: [], users: [] },
      downloaders: { roles: [], users: [] },
      sources: {},
    });
  });

  function makeGitWithBranches(branches: BranchInfo[]): GitContextValue {
    // Status branch must be a non-protected draft (so the trigger label
    // stays "Your active shared draft") AND must NOT match any picker row
    // name (otherwise that row gets the `current` flag and canDelete
    // collapses regardless of authorship — different code path from the
    // one we're trying to test here).
    return makeGit({
      status: makeStatus({ branch: 'alice/elsewhere' }),
      branches,
    });
  }

  it("shows the delete button for the current user's own published draft", () => {
    renderSwitcher(makeGitWithBranches([
      {
        name: 'alice/my-draft',
        isProtected: false,
        hasRemote: true,
      },
    ]));
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    // aria-label mirrors the tooltip so screen-reader users hear the
    // destructive-action warning, not just "delete".
    expect(
      screen.getByLabelText(
        'Delete shared draft "alice/my-draft": removes it for everyone',
      ),
    ).toBeInTheDocument();
  });

  it("hides the delete button for another user's draft", () => {
    renderSwitcher(makeGitWithBranches([
      {
        name: 'bob/other-draft',
        isProtected: false,
        hasRemote: true,
      },
    ]));
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    expect(
      screen.queryByLabelText(
        'Delete shared draft "bob/other-draft": removes it for everyone',
      ),
    ).toBeNull();
  });

  it("shows the delete button for the user's own suggestions draft", () => {
    const user = { id: 'u1', email: '+++@example.com', name: 'No localpart' };
    const own = `${suggestionsBranchPrefixFor(user)}fix-typo`;
    renderSwitcher(
      makeGitWithBranches([{ name: own, isProtected: false, hasRemote: true }]),
      { ...auth, user } as unknown as AuthContextValue,
    );
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    expect(screen.getByLabelText(`Delete shared draft "${own}": removes it for everyone`)).toBeInTheDocument();
  });

  it('keeps the orphan-cleanup path (hasRemote=false) deletable for anyone', () => {
    // PR merged + remote head pruned scenario: branch is local-only, anyone
    // who has it in their picker can tidy it up because there's nothing on
    // origin left to authorise against.
    renderSwitcher(makeGitWithBranches([
      {
        name: 'bob/merged-and-pruned',
        isProtected: false,
        hasRemote: false,
      },
    ]));
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    expect(
      screen.getByLabelText('Delete this draft (no longer shared)'),
    ).toBeInTheDocument();
  });
});

// Admin-can-delete affordance: when the current user is admin per the
// workspace's `roles.yaml` (signal: `canWrite('roles.yaml') === true`), the
// picker offers delete on any non-protected, non-current branch — including
// teammates' drafts AND unprefixed CLI branches with no author. Backend gate
// at `GitService.deleteBranch` is the authoritative check; this suite covers
// the UI surface only.
describe('BranchSwitcher: admin-can-delete affordance', () => {
  beforeEach(() => {
    vi.mocked(fetchFileAccess).mockResolvedValue({
      canRead: true,
      canWrite: true,
      canDownload: false,
      canOwner: false,
      eligible: { roles: ['Admin'], users: [] },
      readers: { restricted: false, roles: [], users: [] },
      owners: { roles: [], users: [] },
      downloaders: { roles: [], users: [] },
      sources: {},
    });
  });

  function makeGitWithBranches(branches: BranchInfo[]): GitContextValue {
    // Status branch is alice's elsewhere-draft so no row collides with
    // `current` (which would short-circuit canDelete regardless of admin).
    return makeGit({
      status: makeStatus({ branch: 'alice/elsewhere' }),
      branches,
    });
  }

  it("shows the delete button on another user's draft when the current user is admin", async () => {
    renderSwitcher(makeGitWithBranches([
      {
        name: 'bob/other-draft',
        isProtected: false,
        hasRemote: true,
      },
    ]));
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    // `findBy` waits for the admin-status fetch to resolve and re-render.
    expect(
      await screen.findByLabelText(
        'Delete shared draft "bob/other-draft": removes it for everyone',
      ),
    ).toBeInTheDocument();
  });

  it('shows the delete button on an unprefixed CLI branch when the current user is admin', async () => {
    renderSwitcher(makeGitWithBranches([
      {
        name: 'fix/some-cli-branch',
        isProtected: false,
        hasRemote: true,
      },
    ]));
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    expect(
      await screen.findByLabelText(
        'Delete shared draft "fix/some-cli-branch": removes it for everyone',
      ),
    ).toBeInTheDocument();
  });

  it('still hides delete on protected branches (admin power does not extend here)', async () => {
    renderSwitcher(makeGitWithBranches([
      {
        name: 'current-company-state',
        isProtected: true,
        hasRemote: true,
      },
    ]));
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    // Wait for the admin-status fetch to land so the assertion isn't racing
    // an in-flight re-render.
    await waitFor(() => {
      expect(vi.mocked(fetchFileAccess)).toHaveBeenCalled();
    });
    expect(screen.queryByLabelText(/^Delete /)).toBeNull();
  });
});

// Deleting a shared branch asks in the app's OWN dialog. The browser's
// built-in confirm could be silenced by the browser ("prevent this page from
// creating additional dialogs"), after which every delete answered "no"
// without showing anything. "Don't ask again" skips the question, per person,
// in this browser, until turned back on from the profile menu.
describe('BranchSwitcher: deleting a shared branch asks in the app', () => {
  const SKIP_KEY = 'hexis.skipBranchDeleteConfirm:alice@example.com';
  const shared = (name: string): BranchInfo => ({
    name,
    isProtected: false,
    hasRemote: true,
  });

  let confirmSpy: MockInstance<Window['confirm']>;
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(fetchFileAccess).mockResolvedValue({
      canRead: true,
      canWrite: false,
      canDownload: false,
      canOwner: false,
      eligible: { roles: [], users: [] },
      readers: { restricted: false, roles: [], users: [] },
      owners: { roles: [], users: [] },
      downloaders: { roles: [], users: [] },
      sources: {},
    });
    // The browser's dialogs suppressed, as in the report: a built-in confirm
    // that answers "no" without asking. It must never be consulted.
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
  });
  afterEach(() => {
    expect(confirmSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  function setup(
    branches: BranchInfo[] = [shared('alice/draft-one'), shared('alice/draft-two')],
    deleteBranch = vi.fn(async () => {}),
    authValue: AuthContextValue = auth,
  ) {
    const git = makeGit({ status: makeStatus({ branch: 'alice/elsewhere' }), branches, deleteBranch });
    const view = renderSwitcher(git, authValue);
    fireEvent.click(screen.getByTitle('Your active shared draft'));
    return { deleteBranch, view };
  }
  const clickDelete = (name: string) =>
    fireEvent.click(screen.getByLabelText(`Delete shared draft "${name}": removes it for everyone`));

  it('names the branch, says it goes for everyone, and offers Cancel, Delete and "Don\'t ask again"', async () => {
    setup();
    clickDelete('alice/draft-one');
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(
      'Delete shared draft "alice/draft-one"? This removes it from the remote for everyone.',
    );
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: "Don't ask again" })).not.toBeChecked();
  });

  it('Cancel keeps the branch', async () => {
    const { deleteBranch } = setup();
    clickDelete('alice/draft-one');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteBranch).not.toHaveBeenCalled();
    // The list is still open behind it.
    expect(screen.getByText('alice/draft-one')).toBeInTheDocument();
  });

  it('Escape and the close button count as Cancel', async () => {
    const { deleteBranch } = setup();
    clickDelete('alice/draft-one');
    await screen.findByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    clickDelete('alice/draft-one');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteBranch).not.toHaveBeenCalled();
  });

  it('Delete deletes the branch, and the next delete asks again', async () => {
    const { deleteBranch } = setup();
    clickDelete('alice/draft-one');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('alice/draft-one'));
    expect(localStorage.getItem(SKIP_KEY)).toBeNull();
    clickDelete('alice/draft-two');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('"Don\'t ask again" deletes, then later deletes go ahead without the dialog, after a reload too', async () => {
    const { deleteBranch, view } = setup();
    clickDelete('alice/draft-one');
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: "Don't ask again" }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('alice/draft-one'));
    expect(localStorage.getItem(SKIP_KEY)).toBe('1');

    clickDelete('alice/draft-two');
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('alice/draft-two'));
    expect(screen.queryByRole('dialog')).toBeNull();

    // A reload: everything remounts; only the browser's storage remains.
    view.unmount();
    const again = setup([shared('alice/draft-three')]);
    clickDelete('alice/draft-three');
    await waitFor(() => expect(again.deleteBranch).toHaveBeenCalledWith('alice/draft-three'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('turned back on (what the profile menu does), the next delete asks again', async () => {
    localStorage.setItem(SKIP_KEY, '1');
    const { deleteBranch } = setup();
    clickDelete('alice/draft-one');
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('alice/draft-one'));
    expect(screen.queryByRole('dialog')).toBeNull();

    askBeforeBranchDelete('Alice@Example.com');
    expect(localStorage.getItem(SKIP_KEY)).toBeNull();
    clickDelete('alice/draft-two');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('alice/draft-two'));
  });

  it('a "Don\'t ask again" ticked and then cancelled stores nothing', async () => {
    const { deleteBranch } = setup();
    clickDelete('alice/draft-one');
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: "Don't ask again" }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteBranch).not.toHaveBeenCalled();
    expect(localStorage.getItem(SKIP_KEY)).toBeNull();
  });

  it('is per person: someone else signing in on the same browser is still asked', async () => {
    localStorage.setItem(SKIP_KEY, '1');
    const bob = {
      ...auth,
      user: { id: 'u2', email: 'bob@example.com', name: 'Bob' },
    } as unknown as AuthContextValue;
    const { deleteBranch } = setup([shared('bob/draft')], undefined, bob);
    clickDelete('bob/draft');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('bob/draft'));
  });

  it('asks every time when the browser cannot store the choice, and a ticked box still deletes', async () => {
    // What a browser in strict privacy mode does: touching storage throws.
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    const { deleteBranch } = setup();
    clickDelete('alice/draft-one');
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: "Don't ask again" }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('alice/draft-one'));

    clickDelete('alice/draft-two');
    dialog = await screen.findByRole('dialog');
    expect(deleteBranch).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('alice/draft-two'));
  });

  it('deletes a branch with no shared copy without a question', async () => {
    const { deleteBranch } = setup([{ ...shared('bob/merged'), hasRemote: false }]);
    fireEvent.click(screen.getByLabelText('Delete this draft (no longer shared)'));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('bob/merged'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a failed deletion in the branch list after Delete', async () => {
    const deleteBranch = vi.fn(async () => {
      throw new Error('Could not delete the branch');
    });
    setup(undefined, deleteBranch);
    clickDelete('alice/draft-one');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    // The list stayed open through the dialog's clicks, so its error shows.
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/delete/i);
    expect(screen.getByText('alice/draft-one')).toBeInTheDocument();
  });
});

/**
 * A file's address names its space, and the branch only while a person is in
 * a draft: `?draft=<name>`. Entering and leaving a draft keeps the person on
 * the same space and path, and changes that one parameter.
 */
describe('BranchSwitcher: the draft in the address', () => {
  /** A space that is the whole of another repository, beside the three the suite's setup says. */
  const HANDBOOK = spaceFixture({
    id: 'sp-handbook',
    name: 'Team Handbook',
    source: 'hexis',
    repositoryKey: 'team-handbook',
    defaultBranch: '~team-handbook~main',
    folder: '',
  });
  const branchOf = (name: string, isProtected = false): BranchInfo => ({ name, isProtected, hasRemote: true });

  function Address() {
    const { pathname, search, hash } = useLocation();
    return <output aria-label="address">{`${pathname}${search}${hash}`}</output>;
  }
  const address = () => screen.getByLabelText('address').textContent;

  /** The switcher at an address, with the workspace on `on` and these branches to pick from. */
  function renderAt(
    at: string,
    on: string,
    branches: BranchInfo[],
    opts: { createBranch?: GitContextValue['createBranch']; openFilePath?: string | null } = {},
  ) {
    const git = makeGit({
      status: makeStatus({ branch: on }),
      branches,
      ...(opts.createBranch ? { createBranch: opts.createBranch } : {}),
    });
    const ws = { workspaceId: 'ws-1', openFilePath: opts.openFilePath ?? null } as unknown as WorkspaceContextValue;
    const view = render(
      <MemoryRouter initialEntries={[at]}>
        <ConfirmProvider>
          <AuthContext.Provider value={auth}>
            <WorkspaceContext.Provider value={ws}>
              <GitContext.Provider value={git}>
                <BranchSwitcher />
                <Address />
              </GitContext.Provider>
            </WorkspaceContext.Provider>
          </AuthContext.Provider>
        </ConfirmProvider>
      </MemoryRouter>,
    );
    // The trigger is the switcher's first button; its title depends on the branch.
    fireEvent.click(view.container.querySelector('button')!);
  }
  /** Pick a branch in the open list, by the name a person reads. */
  const pick = (label: string) => fireEvent.click(screen.getByTitle(label).closest('button')!);
  /** Start a draft from the open list, as a person types what they are changing. */
  function startDraft(what: string) {
    fireEvent.click(screen.getByText('Start a shared draft…'));
    const input = screen.getByPlaceholderText('e.g. Add owner to Checkout process');
    fireEvent.change(input, { target: { value: what } });
    fireEvent.keyDown(input, { key: 'Enter' });
  }

  beforeEach(() => {
    configureSpaces([...firstSpaces(), HANDBOOK]);
    // Not an admin: the switcher asks on mount, and an earlier group may have left the mock answering nothing.
    vi.mocked(fetchFileAccess).mockResolvedValue({
      canRead: true,
      canWrite: false,
      canDownload: false,
      canOwner: false,
      eligible: { roles: [], users: [] },
      readers: { restricted: false, roles: [], users: [] },
      owners: { roles: [], users: [] },
      downloaders: { roles: [], users: [] },
      sources: {},
    });
  });

  it('adds the draft when a person enters one, on the same space and path, keeping the rest of the address', () => {
    renderAt('/knowledge/KnowledgeBase/Team/Plan.md?fullscreen=1#goals', DEFAULT_BRANCH, [
      branchOf(DEFAULT_BRANCH, true),
      branchOf('alice/fix'),
    ]);
    pick('alice/fix');
    expect(address()).toBe('/knowledge/KnowledgeBase/Team/Plan.md?fullscreen=1&draft=alice%2Ffix#goals');
  });

  it('drops the draft when a person goes back to the default branch, and nothing else', () => {
    renderAt('/knowledge/KnowledgeBase/Team/Plan.md?draft=alice%2Ffix&fullscreen=1#goals', 'alice/fix', [
      branchOf(DEFAULT_BRANCH, true),
      branchOf('alice/fix'),
    ]);
    fireEvent.click(screen.getAllByRole('button').find((b) => b.querySelector('svg.lucide-lock'))!);
    expect(address()).toBe('/knowledge/KnowledgeBase/Team/Plan.md?fullscreen=1#goals');
  });

  it('changes the draft when a person moves from one draft to another', () => {
    renderAt('/skills-and-tools/Plugins/sales/mcp.json?server=crm&draft=alice%2Ffix', 'alice/fix', [
      branchOf(DEFAULT_BRANCH, true),
      branchOf('alice/fix'),
      branchOf('bob/pricing'),
    ]);
    pick('bob/pricing');
    expect(address()).toBe('/skills-and-tools/Plugins/sales/mcp.json?server=crm&draft=bob%2Fpricing');
  });

  it('puts a new draft in the address once it is made, on the page the person was on', async () => {
    const createBranch = vi.fn(async () => {});
    renderAt('/knowledge/KnowledgeBase/Team/Plan.md', DEFAULT_BRANCH, [branchOf(DEFAULT_BRANCH, true)], { createBranch });
    startDraft('Fix the typo');
    await waitFor(() => expect(createBranch).toHaveBeenCalledWith('alice/fix-the-typo'));
    await waitFor(() => expect(address()).toBe('/knowledge/KnowledgeBase/Team/Plan.md?draft=alice%2Ffix-the-typo'));
  });

  it('says a draft of another repository by the name a person knows, never by the reference', async () => {
    const createBranch = vi.fn(async () => {});
    renderAt(
      '/knowledge/Team%20Handbook/access.md',
      '~team-handbook~main',
      [branchOf('~team-handbook~main', true), branchOf('~team-handbook~alice/fix')],
      { createBranch },
    );
    pick('alice/fix');
    expect(address()).toBe('/knowledge/Team%20Handbook/access.md?draft=alice%2Ffix');
  });

  it('makes a new draft of another repository in that repository, and names it the same way', async () => {
    const createBranch = vi.fn(async () => {});
    renderAt('/knowledge/Team%20Handbook/access.md', '~team-handbook~main', [branchOf('~team-handbook~main', true)], {
      createBranch,
    });
    startDraft('Fix the typo');
    await waitFor(() => expect(createBranch).toHaveBeenCalledWith('~team-handbook~alice/fix-the-typo'));
    await waitFor(() => expect(address()).toBe('/knowledge/Team%20Handbook/access.md?draft=alice%2Ffix-the-typo'));
  });

  it('on a page that names no space, goes to the open file on that branch', () => {
    renderAt('/skills-and-tools/plugins/sales', DEFAULT_BRANCH, [branchOf(DEFAULT_BRANCH, true), branchOf('alice/fix')], {
      openFilePath: 'knowledge-base/KnowledgeBase/Team/Plan.md',
    });
    pick('alice/fix');
    expect(address()).toBe('/knowledge/KnowledgeBase/Team/Plan.md?draft=alice%2Ffix');
  });

  it('with no file open either, goes to the first space of the repository, in the draft', () => {
    renderAt('/knowledge', DEFAULT_BRANCH, [branchOf(DEFAULT_BRANCH, true), branchOf('alice/fix')]);
    pick('alice/fix');
    expect(address()).toBe('/knowledge/KnowledgeBase?draft=alice%2Ffix');
  });

  it('stays where it is when the repository has no space: there is no address to go to', () => {
    configureSpaces([]);
    renderAt('/knowledge', DEFAULT_BRANCH, [branchOf(DEFAULT_BRANCH, true), branchOf('alice/fix')]);
    pick('alice/fix');
    expect(address()).toBe('/knowledge');
  });
});
