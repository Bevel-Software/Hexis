import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';

const mockAuthFetch = vi.fn();
vi.mock('../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

import { SpacesProvider } from '../components/SpacesProvider';
import { useSpaces } from '../state/spaces-context';
import { FIRST_KNOWLEDGE, spacesServer } from './space-fixtures';

/**
 * `known` (D114): whether the list of spaces was read. An empty list that
 * was read means the deployment has no space yet; one that was never read
 * (still loading, or refused) says nothing, and the surfaces draw what they
 * drew before spaces existed.
 */
describe('SpacesProvider: whether the list is known', () => {
  beforeEach(() => {
    mockAuthFetch.mockReset();
  });

  let state: ReturnType<typeof useSpaces>;
  function Probe() {
    state = useSpaces();
    return <span data-testid="known">{String(state.known)}</span>;
  }
  const mount = () =>
    render(
      <SpacesProvider>
        <Probe />
      </SpacesProvider>,
    );

  it('is not known while the list is on its way, and known once it answers, empty included', async () => {
    let answer!: (r: Response) => void;
    mockAuthFetch.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
    mount();
    expect(screen.getByTestId('known').textContent).toBe('false');
    expect(state.loading).toBe(true);
    await act(async () => answer(new Response(JSON.stringify({ spaces: [], mayManage: true }), { status: 200 })));
    await waitFor(() => expect(screen.getByTestId('known').textContent).toBe('true'));
    expect(state.spaces).toEqual([]);
  });

  it('is not known when the list could not be read', async () => {
    mockAuthFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'The spaces could not be listed.' }), { status: 500 }));
    mount();
    await waitFor(() => expect(state.loading).toBe(false));
    expect(screen.getByTestId('known').textContent).toBe('false');
  });

  it('stays known when a later read fails: what is on screen is kept', async () => {
    const server = spacesServer({ list: [FIRST_KNOWLEDGE] });
    mockAuthFetch.mockImplementation(server.fetch);
    mount();
    await waitFor(() => expect(screen.getByTestId('known').textContent).toBe('true'));
    mockAuthFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'down' }), { status: 503 }));
    await act(() => state.refresh());
    expect(screen.getByTestId('known').textContent).toBe('true');
    expect(state.spaces.map((s) => s.id)).toEqual(['sp-kb']);
  });
});
