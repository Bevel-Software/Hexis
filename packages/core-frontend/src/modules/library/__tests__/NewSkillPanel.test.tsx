import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { SpacesContext, type SpacesState } from '../../spaces';
import { LibraryToastProvider } from '../state/toast';
import { withAuth } from './auth-harness';

/**
 * "Start an empty SKILL.md": where the new skill opens, by its destination.
 *
 * A personal skill is written into the person's personal Skills and Tools
 * space (D121), which may be made by that very write. It is on no branch, so
 * it opens at the personal space's address, and the list of spaces is read
 * again so the space just made is known. A skill of a plugin opens at its
 * workspace file, and the list of spaces is not read again.
 */

const apiMock = vi.hoisted(() => ({ createEmptySkill: vi.fn() }));
vi.mock('../services/library.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/library.api')>()),
  createEmptySkill: apiMock.createEmptySkill,
}));

import { NewSkillPanel, type NewSkillDestination } from '../components/NewSkillPanel';

function LocationProbe() {
  const location = useLocation();
  return (
    <>
      <div aria-label="href">{location.pathname}</div>
      <div aria-label="editing">{String((location.state as { startEditing?: boolean } | null)?.startEditing ?? false)}</div>
    </>
  );
}

function renderPanel(destination: NewSkillDestination) {
  const refresh = vi.fn(async () => {});
  const onCreated = vi.fn();
  const spaces: SpacesState = { spaces: [], personal: [], mayManage: false, loading: false, known: true, refresh, put: () => {} };
  render(
    <MemoryRouter initialEntries={['/skills-and-tools/yours']}>
      <SpacesContext.Provider value={spaces}>
        <LibraryToastProvider>
          {withAuth(
            <>
              <Routes>
                <Route path="*" element={<NewSkillPanel destination={destination} existingSkills={[]} onCreated={onCreated} />} />
              </Routes>
              <LocationProbe />
            </>,
          )}
        </LibraryToastProvider>
      </SpacesContext.Provider>
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Skill name' }), { target: { value: 'notes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  return { refresh, onCreated, href: () => screen.getByLabelText('href').textContent };
}

describe('NewSkillPanel', () => {
  beforeEach(() => {
    apiMock.createEmptySkill.mockReset();
  });

  it('opens a personal skill at its /personal address, and reads the spaces again', async () => {
    apiMock.createEmptySkill.mockResolvedValue({
      repoRelativePath: 'notes/SKILL.md',
      workspacePath: '',
      branch: '',
      direct: true,
      address: '/personal/skills/notes/SKILL.md',
    });
    const { refresh, onCreated, href } = renderPanel({ personal: true });
    await waitFor(() => expect(href()).toBe('/personal/skills/notes/SKILL.md'));
    // The personal page takes no request to open its editor, so none is made.
    expect(screen.getByLabelText('editing')).not.toHaveTextContent('true');
    expect(apiMock.createEmptySkill).toHaveBeenCalledWith(expect.objectContaining({ personal: true, name: 'notes' }));
    expect(apiMock.createEmptySkill.mock.calls[0]![0]).not.toHaveProperty('parentPath');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('opens a skill of a plugin at its workspace file, and leaves the spaces alone', async () => {
    apiMock.createEmptySkill.mockResolvedValue({
      repoRelativePath: 'Skills/ops/notes/SKILL.md',
      workspacePath: 'knowledge-base/Skills/ops/notes/SKILL.md',
      branch: DEFAULT_BRANCH,
      direct: true,
    });
    const { refresh, href } = renderPanel({ parentPath: 'Skills/ops', canWrite: true });
    await waitFor(() => expect(href()).toBe('/skills-and-tools/Skills/ops/notes/SKILL.md'));
    expect(screen.getByLabelText('editing')).toHaveTextContent('true');
    expect(apiMock.createEmptySkill).toHaveBeenCalledWith(expect.objectContaining({ parentPath: 'Skills/ops', canWrite: true, name: 'notes' }));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('says why when the personal space refuses, and goes nowhere', async () => {
    apiMock.createEmptySkill.mockRejectedValue(new Error('You already have a skill named notes.'));
    const { refresh, onCreated, href } = renderPanel({ personal: true });
    expect(await screen.findByText("Couldn't create that skill: You already have a skill named notes.")).toBeInTheDocument();
    expect(href()).toBe('/skills-and-tools/yours');
    expect(refresh).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });
});
