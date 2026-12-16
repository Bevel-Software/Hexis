import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import {
  WorkspaceContext,
  type WorkspaceContextValue,
} from '../../workspace/state/workspace.context';
import { AdminContext, type AdminContextValue } from '../../admin/state/admin.context';
import { LibraryToastProvider } from '../state/toast';
import { withAuth, TEST_PERSONAL_GROUP } from './auth-harness';

/**
 * A person's own "add something" dialog.
 *
 * It carried one door until now — copy a prompt — because its first half used
 * to be a LINK into the destination folder and this page is defined as the
 * items in no folder. Writing needs no such destination: an ungrouped skill
 * lives in the caller's own `Plugins/personal-<id>/` folder, so the door is back.
 *
 * The load-bearing assertion is that it creates DIRECTLY. A skill you make
 * here is yours — the new folder's `access.md` is seeded naming you as owner
 * as part of the same creation — so nothing about this door may quietly become
 * a change request.
 */

const apiMock = vi.hoisted(() => ({ createEmptySkill: vi.fn() }));
vi.mock('../services/library.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/library.api')>()),
  createEmptySkill: apiMock.createEmptySkill,
}));

import { PersonalAddDialog } from '../components/PersonalAddDialog';

const workspace = {
  workspaceId: 'target-company-state',
  kbDirName: 'knowledge-base',
} as unknown as WorkspaceContextValue;

function admin(isAdmin: boolean): AdminContextValue {
  return {
    isAdmin,
    unreadCount: 0,
    lastSeen: null,
    markSeen: vi.fn(),
    refresh: vi.fn(),
    rolesConfigCorrupted: false,
    rolesConfigErrors: [],
    runRolesRecovery: vi.fn(),
  };
}

function LocationProbe() {
  const location = useLocation();
  return <div aria-label="href">{location.pathname}</div>;
}

function renderDialog(existingSkills: string[] = [], isAdmin = true) {
  const onClose = vi.fn();
  render(
    <MemoryRouter initialEntries={['/skills-and-tools/yours']}>
      <AdminContext.Provider value={admin(isAdmin)}>
        <WorkspaceContext.Provider value={workspace}>
          <LibraryToastProvider>
            {withAuth(
              <>
                <Routes>
                  <Route
                    path="*"
                    element={
                      <PersonalAddDialog
                        name={TEST_PERSONAL_GROUP}
                        existingSkills={existingSkills}
                        onClose={onClose}
                      />
                    }
                  />
                </Routes>
                <LocationProbe />
              </>,
            )}
          </LibraryToastProvider>
        </WorkspaceContext.Provider>
      </AdminContext.Provider>
    </MemoryRouter>,
  );
  return {
    onClose,
    field: () => screen.getByRole('textbox', { name: 'Skill name' }),
    description: () => screen.getByRole('textbox', { name: 'Skill description' }),
    create: () => screen.getByRole('button', { name: /^Create|Creating/ }),
    href: () => screen.getByLabelText('href').textContent,
  };
}

describe('PersonalAddDialog', () => {
  beforeEach(() => {
    apiMock.createEmptySkill.mockReset();
    apiMock.createEmptySkill.mockResolvedValue({
      repoRelativePath: 'Plugins/scratch/SKILL.md',
      workspacePath: 'knowledge-base/Plugins/scratch/SKILL.md',
      branch: 'target-company-state',
      direct: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('offers an admin both doors, not just the prompt', () => {
    const { field } = renderDialog();
    expect(field()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy prompt' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('tabpanel')).getByText(/Yours alone until you add it to a plugin/),
    ).toBeInTheDocument();
  });

  it('creates the skill as PERSONAL. Destination resolution belongs to the api layer', async () => {
    // The dialog does not know (or guess) the personal folder's name: it
    // says `personal: true`, and `createEmptySkill` ensures the folder via
    // the provisioning endpoint before the write.
    const { field, description, create, onClose, href } = renderDialog();
    fireEvent.change(field(), { target: { value: 'scratch' } });
    // The description is a required field of the standard, so Create waits for it.
    fireEvent.change(description(), { target: { value: 'Scratches a quick note.' } });
    fireEvent.click(create());

    await waitFor(() =>
      expect(apiMock.createEmptySkill).toHaveBeenCalledWith(
        expect.objectContaining({ personal: true, name: 'scratch' }),
      ),
    );
    // The skill's own library page, editor invited open — not the Knowledge app.
    // The canonical address: the new SKILL.md's own workspace URL.
    await waitFor(() =>
      expect(href()).toBe(`/workspace/${DEFAULT_BRANCH}/knowledge-base/Plugins/scratch/SKILL.md`),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('creates it directly: a skill of your own is never sent for review', async () => {
    // The whole point of the personal list: the ensured personal folder's
    // access.md names the creator as owner, so there is nobody to review it
    // and nothing to wait for.
    const { field, description, create } = renderDialog();
    fireEvent.change(field(), { target: { value: 'scratch' } });
    fireEvent.change(description(), { target: { value: 'Scratches a quick note.' } });
    fireEvent.click(create());

    await waitFor(() =>
      expect(apiMock.createEmptySkill).toHaveBeenCalledWith(
        expect.objectContaining({ personal: true }),
      ),
    );
    expect(await screen.findByText(/opening it/)).toBeInTheDocument();
    expect(screen.queryByText(/sent for review/)).not.toBeInTheDocument();
  });

  it('refuses a name a plugin’s skill already holds', async () => {
    const { field, create } = renderDialog(['rfi']);
    fireEvent.change(field(), { target: { value: 'RFI' } });
    expect(screen.getByRole('alert')).toHaveTextContent('already exists');
    expect(create()).toBeDisabled();
    await waitFor(() => expect(apiMock.createEmptySkill).not.toHaveBeenCalled());
  });

  it('gives a non-admin only the agent-assisted path', () => {
    renderDialog([], false);

    expect(screen.queryByText('Start an empty SKILL.md')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Skill name' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy prompt' })).toBeInTheDocument();
    expect(screen.getByText(/Tell your agent what you need/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('tabpanel')).getByText(/Yours alone until you add it to a plugin/),
    ).toBeInTheDocument();
    expect(apiMock.createEmptySkill).not.toHaveBeenCalled();
  });
});

// Both panels stay mounted and the inactive one is hidden, so the Skills half
// never loses a half-typed name to a tab click. Text assertions are therefore
// scoped to the visible panel — the note about landing in your own list is
// worded identically on both tabs.
describe('PersonalAddDialog: Skills and Tools tabs', () => {
  const SKILL_PROMPT =
    'Help me build a new skill or tool at Bevel. Keep it to myself for now. It goes in my own list, not a plugin.';
  const TOOL_PROMPT =
    'Help me build a new tool at Bevel. Keep it to myself for now. It goes in my own list, not a plugin.';
  const writeText = vi.fn<(text: string) => Promise<void>>();

  /** The visible tabpanel. Role queries skip the hidden one. */
  const panel = () => screen.getByRole('tabpanel');

  beforeEach(() => {
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('opens on an unchanged Skills tab', () => {
    renderDialog();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Skills', 'Tools']);
    expect(screen.getByRole('tab', { name: 'Skills' })).toHaveAttribute('aria-selected', 'true');
    expect(panel()).toHaveAccessibleName('Skills');
    expect(within(panel()).getByText(SKILL_PROMPT)).toBeInTheDocument();
    expect(screen.getByText(TOOL_PROMPT)).not.toBeVisible();
    expect(screen.getByRole('heading', { name: 'Add a skill or tool' })).toBeInTheDocument();
  });

  it('explains tools without a form, and copies the tool prompt', async () => {
    renderDialog();
    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));

    expect(panel()).toHaveAccessibleName('Tools');
    expect(within(panel()).getByText(TOOL_PROMPT)).toBeInTheDocument();
    expect(screen.getByText(SKILL_PROMPT)).not.toBeVisible();
    expect(
      within(panel()).getByText(/Yours alone until you add it to a plugin/),
    ).toBeInTheDocument();
    expect(
      within(panel()).getByText(
        'To connect an MCP server, add it to the mcp.json in your own folder.',
      ),
    ).toBeInTheDocument();
    expect(
      within(panel()).getByText(
        'To call an API without an MCP server, add a .tool manual describing it under software.bevel.hexis/tools/ in your own folder.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(TOOL_PROMPT));
    expect(apiMock.createEmptySkill).not.toHaveBeenCalled();
  });

  it('keeps a typed skill name across a tab round trip', () => {
    const { field } = renderDialog();
    fireEvent.change(field(), { target: { value: 'scratch' } });

    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Skills' }));

    expect(field()).toHaveValue('scratch');
  });
});
