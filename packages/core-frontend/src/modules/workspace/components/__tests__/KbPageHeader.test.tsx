import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';
import { render, screen, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { KbPageHeader, type KbPageHeaderProps } from '../KbPageHeader';
import { PAGE_HEADER_TESTID } from '../../../../shared/theme/header';
import { expectTitleKeepsItsInk } from '../../../../__tests__/title-ink-room';

// The header reads the space and branch the address names (Copy path, D31), so it is drawn under a router.
function renderHeader(overrides: Partial<KbPageHeaderProps> = {}, at = "/") {
  const props: KbPageHeaderProps = {
    path: 'knowledge-base/Knowledge/Invariant.md',
    kbDirName: 'knowledge-base',
    canWrite: true,
    editMode: false,
    entering: false,
    proposeMode: false,
    proposalBusy: false,
    onPropose: vi.fn(),
    onSendProposal: vi.fn(),
    onDiscardProposal: vi.fn(),
    lockedBy: null,
    historyAvailable: true,
    isDirty: false,
    waitingOnAgentUpdate: false,
    isReviewingPending: false,
    activeTab: 'content',
    onEdit: vi.fn(),
    onDone: vi.fn(),
    onOpenHistory: vi.fn(),
    onShare: vi.fn(),
    onCopyPage: vi.fn(async () => true),
    onCopyLink: vi.fn(async () => true),
    ...overrides,
  };
  return {
    props,
    ...render(
      <MemoryRouter initialEntries={[at]}>
        <KbPageHeader {...props} />
      </MemoryRouter>,
    ),
  };
}

describe('KbPageHeader', () => {
  it('leads with the basename, minus a known extension', () => {
    renderHeader();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Invariant');
  });

  it('keeps the tails of the title: it truncates, with room for its ink on it and on the group that clips it', () => {
    renderHeader();
    expectTitleKeepsItsInk(screen.getByTestId(PAGE_HEADER_TESTID));
  });

  it("titles a plugin's plugin.json Plugin settings, with the file name on hover", () => {
    // Its space is the one the address names: the old `Plugins` space, of Skills & Tools.
    renderHeader({ path: 'knowledge-base/Plugins/GTM/plugin.json' }, '/skills-and-tools/Plugins/GTM/plugin.json');
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('Plugin settings');
    expect(h1).toHaveAttribute('title', 'plugin.json');
  });

  it("titles a folder's access.md Who has access, with the file name on hover", () => {
    renderHeader({ path: 'knowledge-base/KnowledgeBase/Legal/access.md' });
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('Who has access');
    expect(h1).toHaveAttribute('title', 'access.md');
  });

  it('leaves an unknown extension alone', () => {
    renderHeader({ path: 'Knowledge/roles.unknownext' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('roles.unknownext');
  });

  it.each([
    ['Decks/all-hands.pptx', 'all-hands'],
    ['old/memo.doc', 'memo'],
    ['old/deck.ppt', 'deck'],
    ['old/sheet.xls', 'sheet'],
    ['docs/spec.odt', 'spec'],
    ['Inbox/offer.eml', 'offer'],
    ['Inbox/thread.msg', 'thread'],
    ['decks/pitch.odp', 'pitch'],
    ['data/numbers.ods', 'numbers'],
  ])('strips the document extension of %s from the h1', (path, title) => {
    renderHeader({ path });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(title);
  });

  it('shows the name verbatim for a file with no extension', () => {
    renderHeader({ path: 'Knowledge/LICENSE' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('LICENSE');
  });

  it('opens Manage access from Share, and offers the link behind the chevron', async () => {
    const user = userEvent.setup();
    const { props } = renderHeader();

    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(props.onShare).toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'More sharing options' }));
    expect(screen.getByRole('menuitem', { name: /Manage access/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Copy link to this page/ })).toBeInTheDocument();
  });

  // This page shares ONE thing. "Share the whole folder" was one click from
  // handing over everything in the folder, with nothing on screen showing what
  // "everything" was; it lives on the folder's own tree row now.
  it('does not offer to share the whole folder', async () => {
    const user = userEvent.setup();
    renderHeader();
    await user.click(screen.getByRole('button', { name: 'More sharing options' }));
    expect(screen.queryByRole('menuitem', { name: /whole folder/i })).not.toBeInTheDocument();
  });

  // `canWrite` is `boolean | null`, and null means "not known yet". Treating it
  // as false would flicker the button out on every file open.
  it('hides Edit only on a hard false. Null still renders it', () => {
    const { unmount } = renderHeader({ canWrite: false });
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    unmount();

    renderHeader({ canWrite: null });
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('disables Edit while someone else is editing and names them', () => {
    renderHeader({ lockedBy: 'Ali Raza' });
    const edit = screen.getByRole('button', { name: 'Edit' });
    expect(edit).toBeDisabled();
    expect(edit).toHaveAttribute('title', 'Ali Raza is editing this page');
  });

  // A hold under the viewer's own id (another tab, their agent) is not
  // "someone else": the title says it is theirs and never names them.
  it('disables Edit for the viewer\'s own hold without naming them', () => {
    renderHeader({ lockedBy: 'Juan V.', lockedByYou: true });
    const edit = screen.getByRole('button', { name: 'Edit' });
    expect(edit).toBeDisabled();
    expect(edit).toHaveAttribute(
      'title',
      'You have this page open for editing somewhere else, in another tab or through your agent. You can edit it here in a moment.',
    );
  });

  it('swaps Edit for Done in edit mode', () => {
    renderHeader({ editMode: true });
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  // The pairing FileViewer.test.tsx already asserts: the review badge and the
  // button's absence in the same case.
  it('renders the review badge and no Edit while a pending agent update is under review', () => {
    renderHeader({ isReviewingPending: true });
    expect(screen.getByText('Reviewing agent update')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('renders the Unsaved and Agent-update badges independently', () => {
    const { unmount } = renderHeader({ isDirty: true });
    expect(screen.getByText('Unsaved')).toBeInTheDocument();
    expect(screen.queryByText('Agent update waiting')).not.toBeInTheDocument();
    unmount();

    renderHeader({ waitingOnAgentUpdate: true });
    expect(screen.getByText('Agent update waiting')).toBeInTheDocument();
  });

  // Version history is a button of its own — the clock-arrow beside Edit,
  // where Google Docs keeps it. It used to be the lone item behind a ⋯, and
  // a menu with one entry is a hiding place, not an overflow.
  it('opens Version history from the clock-arrow, with no overflow menu in the way', async () => {
    const user = userEvent.setup();
    const { props } = renderHeader();
    await user.click(screen.getByRole('button', { name: 'Version history' }));
    expect(props.onOpenHistory).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument();
  });

  // Git not being ready means there is no log to show, so the button goes
  // rather than opening onto nothing.
  it('drops the Version history button entirely when git is not ready', () => {
    renderHeader({ historyAvailable: false });
    expect(screen.queryByRole('button', { name: 'Version history' })).not.toBeInTheDocument();
  });

  // A prose document's pane bar owns Edit and carries Version history beside
  // it; a second clock in the header would be two controls for one action.
  it('leaves Version history to the pane bar when the pane carries it', () => {
    renderHeader({ historyInPane: true });
    expect(screen.queryByRole('button', { name: 'Version history' })).not.toBeInTheDocument();
  });

  // A copy that fails must say so — `navigator.clipboard` rejects outright on
  // a non-secure origin, and a silent no-op is the worst possible answer.
  it('confirms a copy on the control that was clicked', async () => {
    const user = userEvent.setup();
    renderHeader();
    await user.click(screen.getByRole('button', { name: 'Copy page as Markdown' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('reports a failed copy rather than swallowing it', async () => {
    const user = userEvent.setup();
    renderHeader({ onCopyPage: vi.fn(async () => false) });
    await user.click(screen.getByRole('button', { name: 'Copy page as Markdown' }));
    expect(await screen.findByRole('button', { name: "Couldn't copy" })).toBeInTheDocument();
  });

  // Copy link's confirmation is the ROW, and the row is inside the menu — so
  // the menu has to outlive the copy. Closing it first would leave the one
  // action on this page with no answer at all.
  it('confirms a copied link on the row, before the menu goes away', async () => {
    const user = userEvent.setup();
    const { props } = renderHeader();
    await user.click(screen.getByRole('button', { name: 'More sharing options' }));
    await user.click(screen.getByRole('menuitem', { name: /Copy link to this page/ }));
    expect(props.onCopyLink).toHaveBeenCalled();
    expect(await screen.findByRole('menuitem', { name: /Copied/ })).toBeInTheDocument();
  });

  it('copies the root-anchored path from the page menu', async () => {
    const user = userEvent.setup();
    // After `setup()`, which installs a clipboard stub of its own.
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderHeader();
    await user.click(screen.getByRole('button', { name: 'More sharing options' }));
    await user.click(screen.getByRole('menuitem', { name: /Copy path/ }));
    expect(writeText).toHaveBeenCalledWith('/knowledge-base/Knowledge/Invariant.md');
    expect(await screen.findByRole('menuitem', { name: /Copied/ })).toBeInTheDocument();
  });

  it('says so on the row when copying the link fails', async () => {
    const user = userEvent.setup();
    renderHeader({ onCopyLink: vi.fn(async () => false) });
    await user.click(screen.getByRole('button', { name: 'More sharing options' }));
    await user.click(screen.getByRole('menuitem', { name: /Copy link to this page/ }));
    expect(await screen.findByRole('menuitem', { name: /Couldn't copy/ })).toBeInTheDocument();
  });

  it('omits Copy page entirely when there is no markdown to copy', () => {
    renderHeader({ onCopyPage: undefined });
    expect(screen.queryByRole('button', { name: /Copy page/ })).not.toBeInTheDocument();
  });

  it('closes an open menu on Escape and returns focus to its trigger', async () => {
    const user = userEvent.setup();
    renderHeader();
    const trigger = screen.getByRole('button', { name: 'More sharing options' });
    await user.click(trigger);
    expect(screen.getByRole('menu', { name: 'Sharing options' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.queryByRole('menu', { name: 'Sharing options' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });
});

// D31: the page menu's Copy path names the file by its space, as the tree does.
describe('KbPageHeader Copy path by its space (D31)', () => {
  const SALES = spaceFixture({ id: 'sp-sales', name: 'Sales Team', folder: 'sales' });
  const HANDBOOK = spaceFixture({
    id: 'sp-handbook', name: 'Team Handbook', repositoryKey: 'team-handbook', defaultBranch: '~team-handbook~main', folder: '',
  });
  beforeEach(() => configureSpaces([...firstSpaces(), SALES, HANDBOOK]));

  async function copyFrom(path: string, at: string) {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderHeader({ path }, at);
    await user.click(screen.getByRole('button', { name: 'More sharing options' }));
    await user.click(screen.getByRole('menuitem', { name: /Copy path/ }));
    return writeText;
  }

  it('a folder space whose name differs from its folder', async () => {
    expect(await copyFrom('knowledge-base/sales/deal.md', '/knowledge/Sales%20Team/deal.md')).toHaveBeenCalledWith(
      '/knowledge-base/Sales Team/deal.md',
    );
  });

  it('a folder space, read on a draft', async () => {
    expect(
      await copyFrom('knowledge-base/sales/deal.md', '/knowledge/Sales%20Team/deal.md?draft=alice%2Fdraft'),
    ).toHaveBeenCalledWith('/knowledge-base/Sales Team/deal.md');
  });

  it('a whole-repository space of another repository', async () => {
    expect(await copyFrom('knowledge-base/guide/access.md', '/knowledge/Team%20Handbook/guide/access.md')).toHaveBeenCalledWith(
      '/knowledge-base/Team Handbook/guide/access.md',
    );
  });
});
