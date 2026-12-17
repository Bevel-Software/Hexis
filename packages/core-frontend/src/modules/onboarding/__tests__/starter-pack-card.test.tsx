import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthContext } from '../../auth/state/auth.context';
import { authValue } from '../../library/__tests__/auth-harness';
import { WorkspaceContext } from '../../workspace/state/workspace.context';
import { SpacesContext, type SpacesState } from '../../spaces';
import { makeWorkspaceFixture } from '../../workspace/__tests__/testFixtures';
import { StarterPackCard } from '../components/StarterPackCard';
import {
  StarterPackApiError,
  type StarterPackApplied,
  type StarterPackSummary,
  type StarterPacksAnswer,
} from '../services/starter-packs.api';

/**
 * "What does your team do?": one chip per pack, a choice that posts and
 * fetches the spaces and the tree again before handing over (a pack lands in
 * spaces of its own, D126), a skip, and a refusal said on the card in the
 * server's words.
 */

const { fetchMock, chooseMock } = vi.hoisted(() => ({
  fetchMock: vi.fn<() => Promise<StarterPacksAnswer>>(),
  chooseMock: vi.fn<(id: string) => Promise<StarterPackApplied>>(),
}));
vi.mock('../services/starter-packs.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/starter-packs.api')>()),
  fetchStarterPacks: fetchMock,
  chooseStarterPack: chooseMock,
}));

const PACKS: StarterPackSummary[] = [
  { id: 'engineering', name: 'Engineering', description: 'Pages about how you build.', order: 1 },
  { id: 'sales', name: 'Sales', description: 'Pages about what you sell.', order: 2 },
  { id: 'general', name: 'Something else', description: 'Pages about who you are.', order: 99 },
];

function mount(refreshFileTree = vi.fn(async () => null), refreshSpaces = vi.fn(async () => {})) {
  const onDone = vi.fn();
  const spaces: SpacesState = { spaces: [], personal: [], mayManage: true, loading: false, known: true, refresh: refreshSpaces, put: () => {} };
  render(
    <AuthContext.Provider value={authValue()}>
      <SpacesContext.Provider value={spaces}>
        <WorkspaceContext.Provider value={makeWorkspaceFixture({ refreshFileTree })}>
          <StarterPackCard packs={PACKS} onDone={onDone} />
        </WorkspaceContext.Provider>
      </SpacesContext.Provider>
    </AuthContext.Provider>,
  );
  return { onDone, refreshFileTree, refreshSpaces };
}

// Every mount signs in afresh (`authValue()` makes a new user), and the
// starter answer is kept per signed-in user: no test sees another's.
beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ offered: false, chosen: 'sales', packs: [], chosenPack: null });
  chooseMock.mockReset();
});

describe('StarterPackCard', () => {
  it('asks the question with a chip per pack, in order, and a quiet skip', () => {
    mount();
    expect(screen.getByRole('heading', { name: 'What does your team do?' })).toBeInTheDocument();
    expect(screen.getByText('We’ll add starter pages and skills that fit.')).toBeInTheDocument();
    const chips = screen.getAllByRole('button').map((b) => b.textContent);
    expect(chips).toEqual(['Engineering', 'Sales', 'Something else', 'Skip, I’ll start from scratch']);
    expect(screen.getByRole('button', { name: 'Sales' })).toHaveAttribute('title', 'Pages about what you sell.');
  });

  it('choosing posts the pack, says it is adding, refreshes the spaces and the tree and hands over what was added', async () => {
    let finish!: (applied: StarterPackApplied) => void;
    chooseMock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    let treeRefreshed!: () => void;
    let spacesRefreshed!: () => void;
    const { onDone, refreshFileTree, refreshSpaces } = mount(
      vi.fn(() => new Promise<null>((resolve) => (treeRefreshed = () => resolve(null)))),
      vi.fn(() => new Promise<void>((resolve) => (spacesRefreshed = resolve))),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole('button', { name: 'Sales' }));

    expect(chooseMock).toHaveBeenCalledWith('sales');
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Engineering' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Skip/ })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Adding starter pages and skills for Sales…');

    const applied: StarterPackApplied = {
      id: 'sales',
      name: 'Sales',
      pages: 6,
      skills: 37,
      summary: 'Added 6 pages and 37 skills for Sales.',
      spaces: ['Sales', 'Sales Skills and Tools'],
    };
    finish(applied);
    await waitFor(() => expect(refreshFileTree).toHaveBeenCalledTimes(1));
    expect(refreshSpaces).toHaveBeenCalledTimes(1);
    // The spaces and the tree come first: nothing is handed over, and the
    // answer is not read again, until both are in.
    expect(onDone).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    treeRefreshed();
    await act(async () => {});
    expect(onDone).not.toHaveBeenCalled();
    spacesRefreshed();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(applied));
    // The answer is read again, so the prompt and the card follow the choice.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('skipping posts "none", says so, and has no spaces or tree to refresh', async () => {
    let finish!: (applied: StarterPackApplied) => void;
    chooseMock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { onDone, refreshFileTree, refreshSpaces } = mount();

    await userEvent.click(screen.getByRole('button', { name: 'Skip, I’ll start from scratch' }));

    expect(chooseMock).toHaveBeenCalledWith('none');
    const skip = screen.getByRole('button', { name: 'Skipping…' });
    expect(skip).toBeDisabled();
    expect(skip).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Skipping…');

    finish({ id: 'none', name: null, pages: 0, skills: 0, summary: '', spaces: [] });
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(refreshFileTree).not.toHaveBeenCalled();
    expect(refreshSpaces).not.toHaveBeenCalled();
  });

  it('reads the answer again when the question was answered elsewhere, so the card can go', async () => {
    chooseMock.mockRejectedValueOnce(new StarterPackApiError('Starter pages were already chosen for this knowledge base.', 409));
    mount();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole('button', { name: 'Engineering' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('already chosen');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('says a refusal on the card and lets the admin try again', async () => {
    chooseMock.mockRejectedValueOnce(
      new StarterPackApiError('Someone is editing the knowledge base right now. Try again in a moment.', 409),
    );
    const { onDone } = mount();

    await userEvent.click(screen.getByRole('button', { name: 'Engineering' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Someone is editing the knowledge base right now.');
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Engineering' })).toBeEnabled();
  });
});
