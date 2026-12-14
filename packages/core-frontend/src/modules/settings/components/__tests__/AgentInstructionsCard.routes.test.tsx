import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AgentInstructionsCard } from '../AgentInstructionsCard';
import { AdminContext, type AdminContextValue } from '../../../admin';
import type { AgentInstructions } from '../../services/agent-instructions.api';

/**
 * The card's editor against the two description routes and the composed
 * preview, with nothing of the services module stubbed: only `fetch` stands
 * in for the server, and no workspace context is mounted.
 */

const admin: AdminContextValue = { isAdmin: true, unreadCount: 0, lastSeen: null, markSeen: vi.fn(), refresh: vi.fn() };
const HEADER = "Hexis is this organisation's knowledge base.";
const LINE = "This organisation's knowledge base. Search it before answering from memory.";
const composed = (preamble: string): AgentInstructions => ({
  instructions: preamble ? `${HEADER}\n\n${preamble}` : HEADER,
  header: HEADER,
  preamble,
  toolPrefix: preamble ? `${LINE} ${preamble}` : LINE,
  toolPrefixLine: LINE,
  truncated: false,
  preambleChars: preamble.length,
  toolPrefixTruncated: false,
  toolPrefixChars: LINE.length,
  unterminatedComment: false,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** The server: the saved text, the 409 when asked, and every request it took. */
function server(opts: { saved: string; conflict?: boolean }) {
  let saved = opts.saved;
  const puts: unknown[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === '/api/agent/instructions' && method === 'GET') {
      return json(200, composed(saved.replace(/<!--[\s\S]*?-->/g, '').trim()));
    }
    if (url === '/api/setup/agent-description' && method === 'GET') return json(200, { source: saved });
    if (url === '/api/setup/agent-description' && method === 'PUT') {
      const body = JSON.parse(String(init!.body)) as { source: string; ifMatch?: string };
      puts.push(body);
      if (opts.conflict || (body.ifMatch !== undefined && body.ifMatch.trim() !== saved.trim())) {
        return json(409, {
          error: 'Somebody else changed the description meanwhile. Open the editor again to see it.',
          kind: 'description-changed',
        });
      }
      saved = body.source.trim();
      return json(200, { source: saved });
    }
    return json(404, { error: `no route ${method} ${url}` });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, puts, saved: () => saved };
}

const mount = () =>
  render(
    <MemoryRouter>
      <AdminContext.Provider value={admin}>
        <AgentInstructionsCard />
      </AdminContext.Provider>
    </MemoryRouter>,
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the card's editor against the description routes", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads the saved text into the editor, showing the agent-visible part only', async () => {
    const s = server({ saved: '<!-- private note -->\nAcme builds solar farms.' });
    const user = userEvent.setup();
    mount();

    await user.click(await screen.findByRole('button', { name: 'Edit description' }));
    expect(await screen.findByRole('textbox', { name: 'Your description' })).toHaveValue('Acme builds solar farms.');
    expect(s.fetchMock.mock.calls.some(([u, i]) => String(u) === '/api/setup/agent-description' && (i?.method ?? 'GET') === 'GET')).toBe(true);
  });

  it('a save sends the merged text with ifMatch, closes the editor and reloads the preview', async () => {
    const source = '<!-- private note -->\nAcme builds solar farms.';
    const s = server({ saved: source });
    const user = userEvent.setup();
    mount();

    await user.click(await screen.findByRole('button', { name: 'Edit description' }));
    const editor = await screen.findByRole('textbox', { name: 'Your description' });
    await user.clear(editor);
    await user.type(editor, 'Acme builds wind farms.');
    const previews = s.fetchMock.mock.calls.filter(([u]) => String(u) === '/api/agent/instructions').length;
    await user.click(screen.getByRole('button', { name: 'Save description' }));

    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Your description' })).toBeNull());
    expect(s.puts).toEqual([{ source: '<!-- private note -->\n\nAcme builds wind farms.\n', ifMatch: source }]);
    expect(s.saved()).toBe('<!-- private note -->\n\nAcme builds wind farms.');
    expect(s.fetchMock.mock.calls.filter(([u]) => String(u) === '/api/agent/instructions').length).toBeGreaterThan(previews);
    expect(await screen.findByTestId('description-text')).toHaveTextContent('Acme builds wind farms.');
  });

  it("a 409 shows the server's sentence and keeps the editor open with the edit", async () => {
    server({ saved: 'Old text.', conflict: true });
    const user = userEvent.setup();
    mount();

    await user.click(await screen.findByRole('button', { name: 'Edit description' }));
    const editor = await screen.findByRole('textbox', { name: 'Your description' });
    await user.clear(editor);
    await user.type(editor, 'My edit.');
    await user.click(screen.getByRole('button', { name: 'Save description' }));

    expect(
      await screen.findByText('Somebody else changed the description meanwhile. Open the editor again to see it.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Your description' })).toHaveValue('My edit.');
  });
});
