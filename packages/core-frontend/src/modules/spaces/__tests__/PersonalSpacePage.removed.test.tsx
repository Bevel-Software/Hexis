import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';

const mockAuthFetch = vi.fn();
vi.mock('../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

import { PersonalSpacePage } from '../components/PersonalSpacePage';
import { PERSONAL_SPACE_ROUTE } from '..';
import type { SpaceSummary } from '..';
import { json, spacesServer } from './space-fixtures';
import { SpacesHarness } from './SpacesHarness';

/**
 * A deleted file of a personal space can be brought back (56e89d2e6): the
 * "Deleted files" section of the page, shown when no file is open, through
 * the rendered page with the space-file routes stood in for.
 */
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
const BASE = `/api/spaces/${MINE.id}/`;

interface Removed {
  id: string;
  path: string;
  name: string;
  removedAt: string;
}

function server(opts: { files?: string[]; removed?: Removed[]; restore?: (id: string) => Response | null; readRemoved?: () => Response | null }) {
  const files = new Set(opts.files ?? []);
  let removed = [...(opts.removed ?? [])];
  return spacesServer({
    list: [MINE],
    answer: (request) => {
      const route = request.url.startsWith(BASE) ? request.url.slice(BASE.length).split('?')[0] : null;
      if (request.method === 'GET' && route === 'files') {
        const entries = [...files].sort().map((p) => ({ name: p, path: p, type: 'file', size: 1, updatedAt: '2026-12-01T10:00:00.000Z' }));
        return json({ path: '', entries });
      }
      if (request.method === 'GET' && route === 'file') return json({ path: 'a.md', content: 'text of a', version: 1 });
      if (request.method === 'GET' && route === 'removed') return opts.readRemoved?.() ?? json({ removed });
      const restore = request.method === 'POST' ? /^removed\/([^/]+)\/restore$/.exec(route ?? '') : null;
      if (restore) {
        const id = decodeURIComponent(restore[1]!);
        const refused = opts.restore?.(id);
        if (refused) return refused;
        const file = removed.find((r) => r.id === id);
        if (!file) return json({ error: 'gone' }, 404);
        removed = removed.filter((r) => r.id !== id);
        files.add(file.path);
        return json({ path: file.path });
      }
      return json({ error: `unhandled ${request.method} ${request.url}` }, 500);
    },
  });
}

function renderAt(s: ReturnType<typeof server>, at = '/personal/knowledge') {
  mockAuthFetch.mockImplementation(s.fetch);
  render(
    <SpacesHarness at={at}>
      <Routes>
        <Route path={PERSONAL_SPACE_ROUTE} element={<PersonalSpacePage />} />
      </Routes>
    </SpacesHarness>,
  );
}

const HOUR_AGO = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const PLAN: Removed = { id: 'n-plan', path: 'notes/plan.md', name: 'plan.md', removedAt: HOUR_AGO };
const OLD: Removed = { id: 'n/old', path: 'old.md', name: 'old.md', removedAt: HOUR_AGO };

const section = () => screen.getByRole('region', { name: 'Deleted files' });
const list = () => within(screen.getByTestId('personal-space-removed'));
const removedReads = (s: ReturnType<typeof server>) => s.sent.filter((r) => r.method === 'GET' && r.url === `${BASE}removed`).length;
const filesReads = (s: ReturnType<typeof server>) => s.sent.filter((r) => r.method === 'GET' && r.url.startsWith(`${BASE}files`)).length;
const entryNames = () =>
  within(screen.getByTestId('personal-space-entries'))
    .queryAllByRole('button')
    .map((b) => (b.textContent ?? '').trim())
    .filter((t) => t && t !== 'Up' && !t.startsWith('Rename') && !t.startsWith('Delete'));

describe('PersonalSpacePage: deleted files', () => {
  beforeEach(() => {
    mockAuthFetch.mockReset();
  });

  it('is closed until asked: no list and no read before the button', async () => {
    const s = server({ files: ['a.md'], removed: [PLAN] });
    renderAt(s);
    expect(await screen.findByRole('button', { name: 'Deleted files' })).toBeInTheDocument();
    await waitFor(() => expect(filesReads(s)).toBeGreaterThan(0));
    expect(screen.queryByTestId('personal-space-removed')).toBeNull();
    expect(removedReads(s)).toBe(0);
  });

  it('is not shown while a file is open', async () => {
    const s = server({ files: ['a.md'] });
    renderAt(s, '/personal/knowledge/a.md');
    expect(await screen.findByText('text of a')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Deleted files' })).toBeNull());
  });

  it('says so when nothing deleted can be brought back', async () => {
    const s = server({ files: ['a.md'], removed: [] });
    renderAt(s);
    fireEvent.click(await screen.findByRole('button', { name: 'Deleted files' }));
    expect(await screen.findByText('Nothing deleted here can be brought back.')).toBeInTheDocument();
    // Asked again, it closes.
    fireEvent.click(screen.getByRole('button', { name: 'Deleted files' }));
    await waitFor(() => expect(screen.queryByTestId('personal-space-removed')).toBeNull());
  });

  it('lists each deleted file with its path and when it was deleted', async () => {
    const s = server({ files: ['a.md'], removed: [PLAN, OLD] });
    renderAt(s);
    fireEvent.click(await screen.findByRole('button', { name: 'Deleted files' }));
    await waitFor(() => expect(list().getAllByRole('listitem')).toHaveLength(2));
    const [first, second] = list().getAllByRole('listitem');
    expect(first).toHaveTextContent('notes/plan.md');
    expect(first).toHaveTextContent(/deleted .+/);
    expect(second).toHaveTextContent('old.md');
    expect(list().getAllByRole('button', { name: 'Restore' })).toHaveLength(2);
    expect(within(section()).queryByText('Nothing deleted here can be brought back.')).toBeNull();
  });

  it('restores through the API with the id, then reads the tree and the list again', async () => {
    const s = server({ files: ['a.md'], removed: [OLD, PLAN] });
    renderAt(s);
    await waitFor(() => expect(entryNames()).toContain('a.md'));
    fireEvent.click(screen.getByRole('button', { name: 'Deleted files' }));
    await waitFor(() => expect(list().getAllByRole('listitem')).toHaveLength(2));
    const treeBefore = filesReads(s);
    const listBefore = removedReads(s);

    fireEvent.click(list().getAllByRole('button', { name: 'Restore' })[0]!);
    // The id travels encoded in the address.
    await waitFor(() =>
      expect(s.sent.find((r) => r.method === 'POST')).toMatchObject({ url: `${BASE}removed/${encodeURIComponent('n/old')}/restore` }),
    );
    await waitFor(() => expect(filesReads(s)).toBeGreaterThan(treeBefore));
    await waitFor(() => expect(removedReads(s)).toBeGreaterThan(listBefore));
    await waitFor(() => expect(list().getAllByRole('listitem')).toHaveLength(1));
    expect(list().getByRole('listitem')).toHaveTextContent('notes/plan.md');
    await waitFor(() => expect(entryNames()).toContain('old.md'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a refused restore (path taken) in its sentence, and keeps the file listed', async () => {
    const s = server({
      files: ['old.md'],
      removed: [OLD],
      restore: () => json({ error: '"old.md" is taken: move what is there first.' }, 409),
    });
    renderAt(s);
    fireEvent.click(await screen.findByRole('button', { name: 'Deleted files' }));
    await screen.findByTestId('personal-space-removed');
    fireEvent.click(await list().findByRole('button', { name: 'Restore' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('"old.md" is taken: move what is there first.');
    expect(list().getByRole('listitem')).toHaveTextContent('old.md');
  });

  it('says so when the deleted files cannot be read', async () => {
    const s = server({ files: ['a.md'], readRemoved: () => json({ error: 'down' }, 500) });
    renderAt(s);
    fireEvent.click(await screen.findByRole('button', { name: 'Deleted files' }));
    expect(await screen.findByText('The deleted files could not be read.')).toBeInTheDocument();
    expect(screen.queryByTestId('personal-space-removed')).toBeNull();
  });
});
