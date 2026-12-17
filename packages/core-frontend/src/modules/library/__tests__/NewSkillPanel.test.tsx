import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import {
  SpacesContext,
  configureSpaceAddresses,
  currentSpaceAddresses,
  type ReachableSpace,
  type SpaceSummary,
  type SpacesState,
} from '../../spaces';
import { spaceFixture } from '../../../__tests__/space-addresses';
import { LibraryToastProvider } from '../state/toast';
import { withAuth } from './auth-harness';

/**
 * "Start an empty SKILL.md": where the new skill opens, by its destination.
 *
 * A personal skill is written into the person's personal Skills and Tools
 * space (D121), which may be made by that very write: the space is put into
 * the list, so the skill opens at its address like any other.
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
  // As the provider does with a space it is handed: an address can name it from then on.
  const put = vi.fn((space: SpaceSummary) => configureSpaceAddresses({ spaces: [space as ReachableSpace] }));
  const onCreated = vi.fn();
  const spaces: SpacesState = { spaces: [], mayManage: false, loading: false, known: true, refresh: async () => {}, put };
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
  return { put, onCreated, href: () => screen.getByLabelText('href').textContent };
}

describe('NewSkillPanel', () => {
  beforeEach(() => {
    apiMock.createEmptySkill.mockReset();
  });
  const before = currentSpaceAddresses().spaces;
  afterEach(() => configureSpaceAddresses({ spaces: before }));

  it('opens a personal skill in its space, which was made just now, with the editor open', async () => {
    const own = spaceFixture({
      id: 'ps-alice', app: 'skills', name: "Alice's Skills and Tools", kind: 'personal', source: 'database',
      repositoryKey: null, defaultBranch: '~~5f0c1a52-3f0e-4c1b-9b7e-0a1b2c3d4e5f', folder: '',
    });
    apiMock.createEmptySkill.mockResolvedValue({
      repoRelativePath: 'notes/SKILL.md',
      workspacePath: 'knowledge-base/notes/SKILL.md',
      branch: own.defaultBranch,
      direct: true,
      space: own,
    });
    const { put, onCreated, href } = renderPanel({ personal: true });
    await waitFor(() => expect(href()).toBe("/skills-and-tools/Alice's%20Skills%20and%20Tools/notes/SKILL.md"));
    expect(screen.getByLabelText('editing')).toHaveTextContent('true');
    expect(apiMock.createEmptySkill).toHaveBeenCalledWith(expect.objectContaining({ personal: true, name: 'notes' }));
    expect(apiMock.createEmptySkill.mock.calls[0]![0]).not.toHaveProperty('parentPath');
    expect(put).toHaveBeenCalledWith(own);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('opens a skill of a plugin at its workspace file, and leaves the spaces alone', async () => {
    apiMock.createEmptySkill.mockResolvedValue({
      repoRelativePath: 'Skills/ops/notes/SKILL.md',
      workspacePath: 'knowledge-base/Skills/ops/notes/SKILL.md',
      branch: DEFAULT_BRANCH,
      direct: true,
    });
    const { put, href } = renderPanel({ parentPath: 'Skills/ops', canWrite: true });
    await waitFor(() => expect(href()).toBe('/skills-and-tools/Skills/ops/notes/SKILL.md'));
    expect(screen.getByLabelText('editing')).toHaveTextContent('true');
    expect(apiMock.createEmptySkill).toHaveBeenCalledWith(expect.objectContaining({ parentPath: 'Skills/ops', canWrite: true, name: 'notes' }));
    expect(put).not.toHaveBeenCalled();
  });

  it('says why when the personal space refuses, and goes nowhere', async () => {
    apiMock.createEmptySkill.mockRejectedValue(new Error('You already have a skill named notes.'));
    const { put, onCreated, href } = renderPanel({ personal: true });
    expect(await screen.findByText("Couldn't create that skill: You already have a skill named notes.")).toBeInTheDocument();
    expect(href()).toBe('/skills-and-tools/yours');
    expect(put).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });
});
