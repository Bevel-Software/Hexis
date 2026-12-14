import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockAuthFetch = vi.fn();
vi.mock('../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

import { SpaceList } from '../components/SpaceList';
import { SpacesProvider } from '../components/SpacesProvider';
import { useSpaces } from '../state/spaces-context';
import { personalSpaceAddress } from '..';
import type { SpaceSummary } from '..';
import type { ReachableSpace } from '../utils/space-location';
import { FIRST_KNOWLEDGE, KEPT_BY_HEXIS, spacesServer } from './space-fixtures';

const MINE: SpaceSummary = {
  id: 'sp-mine',
  app: 'knowledge',
  name: "Ada's Knowledge",
  description: '',
  owned: true,
  kind: 'personal',
  source: 'database',
  repositoryKey: null,
  defaultBranch: null,
  folder: '',
  mirror: null,
};

const MY_SKILLS: SpaceSummary = { ...MINE, id: 'sp-mine-skills', app: 'skills', name: "Ada's Skills and Tools" };

describe("SpaceList's personal row", () => {
  const list = (personal?: { to: string; name: string | null }) =>
    render(
      <MemoryRouter>
        <SpaceList
          spaces={[FIRST_KNOWLEDGE as ReachableSpace]}
          openId={null}
          mayManage={false}
          onEnter={() => {}}
          onSettings={() => {}}
          onNew={() => {}}
          personal={personal}
        />
      </MemoryRouter>,
    );

  it('links to the personal space by its name once it is made', () => {
    list({ to: personalSpaceAddress('knowledge'), name: MINE.name });
    const row = screen.getByTestId('personal-space-row');
    expect(row).toHaveTextContent(MINE.name);
    expect(row).toHaveAttribute('href', '/personal/knowledge');
  });

  it('offers "Your personal space" before it is made', () => {
    list({ to: personalSpaceAddress('skills'), name: null });
    const row = screen.getByTestId('personal-space-row');
    expect(row).toHaveTextContent('Your personal space');
    expect(row).toHaveAttribute('href', '/personal/skills');
  });

  it('draws no personal row when none is asked for', () => {
    list();
    expect(screen.queryByTestId('personal-space-row')).toBeNull();
  });
});

describe('SpacesProvider and personal spaces', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  let state: ReturnType<typeof useSpaces>;
  function Probe() {
    state = useSpaces();
    return (
      <div>
        <span data-testid="spaces">{state.spaces.map((s) => s.id).join(',')}</span>
        <span data-testid="personal">{state.personal.map((s) => s.id).join(',')}</span>
      </div>
    );
  }
  const mount = (list: SpaceSummary[]) => {
    const server = spacesServer({ list });
    mockAuthFetch.mockImplementation(server.fetch);
    render(
      <SpacesProvider>
        <Probe />
      </SpacesProvider>,
    );
    return server;
  };

  it('keeps a personal space in personal and never in spaces', async () => {
    mount([FIRST_KNOWLEDGE, MINE, KEPT_BY_HEXIS, MY_SKILLS]);
    await waitFor(() => expect(screen.getByTestId('personal').textContent).toBe('sp-mine,sp-mine-skills'));
    expect(screen.getByTestId('spaces').textContent).toBe('sp-kb,sp-sales');
  });

  it('puts a personal space it is handed into personal, and replaces it there when handed again', async () => {
    mount([FIRST_KNOWLEDGE]);
    await waitFor(() => expect(screen.getByTestId('spaces').textContent).toBe('sp-kb'));
    act(() => state.put(MINE));
    expect(screen.getByTestId('personal').textContent).toBe('sp-mine');
    expect(screen.getByTestId('spaces').textContent).toBe('sp-kb');
    act(() => state.put({ ...MINE, name: 'Renamed' }));
    expect(state.personal).toEqual([expect.objectContaining({ id: 'sp-mine', name: 'Renamed' })]);
    expect(state.spaces.map((s) => s.id)).toEqual(['sp-kb']);
  });

  it('drops a removed personal space at the next read', async () => {
    const server = mount([FIRST_KNOWLEDGE, MINE]);
    await waitFor(() => expect(screen.getByTestId('personal').textContent).toBe('sp-mine'));
    server.setList([FIRST_KNOWLEDGE]);
    await act(() => state.refresh());
    expect(screen.getByTestId('personal').textContent).toBe('');
  });
});
