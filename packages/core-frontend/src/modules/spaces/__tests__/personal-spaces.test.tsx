import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const mockAuthFetch = vi.fn();
vi.mock('../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

import { DeletedFiles } from '../components/DeletedFiles';
import { PersonalSpaceRoute } from '../components/PersonalSpaceRoute';
import { SpaceList } from '../components/SpaceList';
import { SpacesProvider } from '../components/SpacesProvider';
import { PERSONAL_SPACE_ROUTE, personalSpaceAddress, useSpaces } from '..';
import type { ReachableSpace } from '../utils/space-location';
import { FIRST_KNOWLEDGE, spacesServer } from './space-fixtures';

/** A personal space is kept in the database, and is a space like any other to the app. */
const MINE: ReachableSpace = {
  id: '5f0c1a52-3f0e-4c1b-9b7e-0a1b2c3d4e5f',
  app: 'knowledge',
  name: 'Personal Knowledge 5f0c1a',
  label: "Ada's Knowledge",
  description: '',
  owned: true,
  kind: 'personal',
  source: 'database',
  repositoryKey: null,
  defaultBranch: '~~5f0c1a52-3f0e-4c1b-9b7e-0a1b2c3d4e5f',
  folder: '',
  mirror: null,
};
const SHARED_WITH_ME: ReachableSpace = { ...MINE, id: 'other', name: 'Personal Knowledge b0b0b0', label: "Bob's Knowledge", owned: false };

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('SpaceList with personal spaces', () => {
  const onEnter = vi.fn();
  const list = (spaces: ReachableSpace[]) =>
    render(
      <MemoryRouter>
        <SpaceList
          spaces={spaces}
          openId={null}
          mayManage={false}
          onEnter={onEnter}
          onSettings={() => {}}
          onNew={() => {}}
          newPersonal={personalSpaceAddress('knowledge')}
        />
      </MemoryRouter>,
    );

  it('lists one as any space, with its settings for its owner alone, and offers no second one', async () => {
    list([FIRST_KNOWLEDGE as ReachableSpace, MINE, SHARED_WITH_ME]);
    // The row reads as its owner's name, which is in no path: the stored name is not shown.
    expect(screen.queryByText(MINE.name)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: MINE.label }));
    expect(onEnter).toHaveBeenCalledWith(MINE);
    expect(screen.getByRole('button', { name: `Settings of ${MINE.label}` })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `Settings of ${SHARED_WITH_ME.label}` })).toBeNull();
    expect(screen.queryByTestId('new-personal-space')).toBeNull();
  });

  it('offers to make one while the person has none, another person\'s beside it or not', () => {
    list([SHARED_WITH_ME]);
    expect(screen.getByTestId('new-personal-space')).toHaveAttribute('href', '/personal/knowledge');
  });
});

describe('/personal/<app>', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  function Probe() {
    const names = useSpaces().spaces.map((space) => space.name);
    return <div data-testid="at">{`${useLocation().pathname} ${names.join(',')}`}</div>;
  }
  const open = (made: () => Response, list?: () => Promise<Response>) => {
    const server = spacesServer({ list: [FIRST_KNOWLEDGE] });
    mockAuthFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/spaces/personal') return Promise.resolve(made());
      return list && url === '/api/spaces' ? list() : server.fetch(url, init);
    });
    render(
      <MemoryRouter initialEntries={['/personal/knowledge']}>
        <SpacesProvider>
          <Routes>
            <Route path={PERSONAL_SPACE_ROUTE} element={<PersonalSpaceRoute />} />
            <Route path="*" element={<Probe />} />
          </Routes>
        </SpacesProvider>
      </MemoryRouter>,
    );
  };

  it('makes the space, puts it in the list and goes to its own address, whatever a list read before it says later', async () => {
    let answerFirst!: (res: Response) => void;
    const first = new Promise<Response>((resolve) => (answerFirst = resolve));
    const reads = [first, Promise.resolve(answer({ spaces: [FIRST_KNOWLEDGE, MINE], mayManage: false }))];
    open(() => answer({ space: MINE }), () => reads.shift()!);
    await waitFor(() => expect(screen.getByTestId('at').textContent).toContain(`/knowledge/${encodeURIComponent(MINE.name)}`));
    await act(async () => answerFirst(answer({ spaces: [FIRST_KNOWLEDGE], mayManage: false })));
    expect(screen.getByTestId('at').textContent).toContain(MINE.name);
  });

  it('says why when it cannot', async () => {
    open(() => answer({ error: 'The database is away.' }, 500));
    expect(await screen.findByRole('alert')).toHaveTextContent('The database is away.');
  });
});

describe('DeletedFiles', () => {
  it('brings a deleted file back and reads the list again', async () => {
    let removed = [{ id: 'n1', path: 'notes/a.md', name: 'a.md', removedAt: '2026-12-01T10:00:00.000Z' }];
    mockAuthFetch.mockReset().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        expect(url).toBe(`/api/spaces/${MINE.id}/removed/n1/restore`);
        removed = [];
        return Promise.resolve(answer({ path: 'notes/a.md' }));
      }
      return Promise.resolve(answer({ removed }));
    });
    render(<DeletedFiles spaceId={MINE.id} />);
    expect(await screen.findByText('notes/a.md')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Restore notes/a.md' }));
    expect(await screen.findByText('Nothing deleted here can be brought back.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('notes/a.md is back where it was.');
  });

  it('drops a file somebody else brought back, and says why it could not', async () => {
    let removed = [{ id: 'n1', path: 'notes/a.md', name: 'a.md', removedAt: '2026-12-01T10:00:00.000Z' }];
    mockAuthFetch.mockReset().mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return Promise.resolve(answer({ removed }));
      removed = [];
      return Promise.resolve(answer({ error: 'There is no such removed file.' }, 404));
    });
    render(<DeletedFiles spaceId={MINE.id} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Restore notes/a.md' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('There is no such removed file.');
    expect(screen.queryByText('notes/a.md')).toBeNull();
  });
});
