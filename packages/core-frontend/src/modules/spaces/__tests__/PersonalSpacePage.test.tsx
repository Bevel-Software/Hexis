import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';

const mockAuthFetch = vi.fn();
vi.mock('../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

import { PersonalSpacePage } from '../components/PersonalSpacePage';
import { PERSONAL_SPACE_ROUTE } from '..';
import type { SpaceSummary } from '..';
import { FIRST_KNOWLEDGE, json, spacesServer, type SentRequest } from './space-fixtures';
import { SpacesHarness } from './SpacesHarness';

/**
 * A person's own space: the page offers to make it, then shows its folders
 * and files and changes them through the personal-space routes. Those routes
 * are stood in for by a small store of files here.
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

/** The files of the space, by path; a folder is a path whose value is null. */
type Store = Map<string, string | null>;

const BASE = `/api/spaces/${MINE.id}/`;

function personalServer(opts: { list: SpaceSummary[]; files?: Record<string, string | null>; refuse?: (request: SentRequest) => string | null }) {
  const store: Store = new Map(Object.entries(opts.files ?? {}));
  const versions = new Map<string, string[]>();
  const parent = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  const ensureFolders = (path: string) => {
    for (let at = parent(path); at; at = parent(at)) if (!store.has(at)) store.set(at, null);
  };
  const server = spacesServer({
    list: opts.list,
    answer: (request) => {
      const refusal = opts.refuse?.(request);
      if (refusal) return json({ error: refusal }, 409);
      if (request.method === 'POST' && request.url === '/api/spaces/personal') {
        server.setList([...opts.list, MINE]);
        return json({ space: MINE });
      }
      if (request.method === 'PATCH' && request.url === `/api/spaces/${MINE.id}`) {
        return json({ space: { ...MINE, ...(request.body as object) } });
      }
      if (request.method === 'DELETE' && request.url === `/api/spaces/${MINE.id}`) {
        server.setList(opts.list);
        return json(null, 204);
      }
      if (!request.url.startsWith(BASE)) return json({ error: 'unknown' }, 500);
      const [route, query] = request.url.slice(BASE.length).split('?');
      const path = query ? decodeURIComponent(query.replace(/^path=/, '')) : '';
      const body = (request.body ?? {}) as { path?: string; content?: string; from?: string; to?: string };
      if (request.method === 'GET' && route === 'files') {
        if (path && store.get(path) !== null) return json({ error: 'no folder' }, 404);
        const entries = [...store.entries()]
          .filter(([p]) => parent(p) === path)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([p, content]) => ({ name: p.slice(p.lastIndexOf('/') + 1), path: p, type: content === null ? 'directory' : 'file', size: content?.length ?? null, updatedAt: '2026-12-01T10:00:00.000Z' }));
        return json({ path, entries });
      }
      if (request.method === 'GET' && route === 'file') {
        const content = store.get(path);
        return typeof content === 'string' ? json({ path, content, version: 1 }) : json({ error: 'no file' }, 404);
      }
      if (request.method === 'PUT' && route === 'file') {
        const before = store.get(body.path!);
        if (typeof before === 'string' && before !== body.content) versions.set(body.path!, [before, ...(versions.get(body.path!) ?? [])]);
        ensureFolders(body.path!);
        store.set(body.path!, body.content!);
        return json({ created: before === undefined, changed: before !== body.content });
      }
      if (request.method === 'POST' && route === 'folder') {
        ensureFolders(`${body.path}/x`);
        return json({ path: body.path }, 201);
      }
      if (request.method === 'POST' && route === 'move') {
        for (const [p, content] of [...store.entries()]) {
          if (p === body.from || p.startsWith(`${body.from}/`)) {
            store.delete(p);
            store.set(`${body.to}${p.slice(body.from!.length)}`, content);
          }
        }
        return json({ from: body.from, to: body.to });
      }
      if (request.method === 'DELETE' && route === 'file') {
        for (const p of [...store.keys()]) if (p === path || p.startsWith(`${path}/`)) store.delete(p);
        return json({ path, removed: 1 });
      }
      if (request.method === 'GET' && route === 'versions') {
        const kept = versions.get(path) ?? [];
        return json({ path, current: kept.length + 1, versions: kept.map((_, i) => ({ version: kept.length - i, deleted: false, savedAt: '2026-12-01T10:00:00.000Z' })) });
      }
      const version = /^versions\/(\d+)$/.exec(route ?? '');
      if (request.method === 'GET' && version) {
        const kept = versions.get(path) ?? [];
        return json({ path, version: Number(version[1]), content: kept[kept.length - Number(version[1])] ?? '' });
      }
      return json({ error: `unhandled ${request.method} ${request.url}` }, 500);
    },
  });
  return { ...server, store };
}

function renderAt(server: ReturnType<typeof personalServer>, at = '/personal/knowledge') {
  mockAuthFetch.mockImplementation(server.fetch);
  render(
    <SpacesHarness at={at}>
      <Routes>
        <Route path={PERSONAL_SPACE_ROUTE} element={<PersonalSpacePage />} />
        <Route path="*" element={<div data-testid="elsewhere" />} />
      </Routes>
    </SpacesHarness>,
  );
}

const address = () => screen.getByLabelText('address').textContent;
const entries = () => within(screen.getByTestId('personal-space-entries'));
const entryNames = () => entries().queryAllByRole('button').map((b) => (b.textContent ?? '').trim()).filter((t) => t && t !== 'Up');

describe('PersonalSpacePage', () => {
  let prompt: { mockReturnValue(value: string | null): unknown; mockRestore(): void };
  beforeEach(() => {
    mockAuthFetch.mockReset();
    prompt = vi.spyOn(window, 'prompt');
  });
  afterEach(() => prompt.mockRestore());

  it('offers to make the space, and shows it once made', async () => {
    const server = personalServer({ list: [FIRST_KNOWLEDGE] });
    renderAt(server);
    expect(await screen.findByTestId('personal-space-none')).toHaveTextContent('Only you can open it.');
    fireEvent.click(screen.getByRole('button', { name: 'Make my personal space' }));
    expect(await screen.findByTestId('personal-space')).toHaveTextContent("Ada's Knowledge");
    expect(server.sent[0]).toMatchObject({ method: 'POST', url: '/api/spaces/personal', body: { app: 'knowledge' } });
    expect(screen.getByText('Only you can see this space')).toBeInTheDocument();
  });

  it('shows a refusal to make it in the banner', async () => {
    const server = personalServer({ list: [], refuse: (r) => (r.url === '/api/spaces/personal' ? 'You cannot have one here.' : null) });
    renderAt(server);
    fireEvent.click(await screen.findByRole('button', { name: 'Make my personal space' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You cannot have one here.');
  });

  it('lists a folder and opens a page', async () => {
    const server = personalServer({ list: [MINE], files: { notes: null, 'notes/plan.md': '# The plan\n\nShip it.', 'top.md': 'top' } });
    renderAt(server, '/personal/knowledge/notes');
    await waitFor(() => expect(entryNames()).toEqual(['plan.md']));
    expect(entries().getByRole('button', { name: /Up/ })).toBeInTheDocument();
    fireEvent.click(entries().getByRole('button', { name: 'plan.md' }));
    expect(await screen.findByRole('heading', { name: 'plan.md' })).toBeInTheDocument();
    expect(address()).toBe('/personal/knowledge/notes/plan.md');
    expect(screen.getByText('Ship it.')).toBeInTheDocument();
    // The folder stays listed beside the page.
    expect(entryNames()).toEqual(['plan.md']);
  });

  it('edits, saves and cancels a page', async () => {
    const server = personalServer({ list: [MINE], files: { 'page.md': 'old text' } });
    renderAt(server, '/personal/knowledge/page.md');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const box = screen.getByLabelText('Text of page.md') as HTMLTextAreaElement;
    expect(box.value).toBe('old text');
    // Unchanged text cannot be saved.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(box, { target: { value: 'thrown away' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Text of page.md')).toBeNull();
    expect(screen.getByText('old text')).toBeInTheDocument();
    expect(server.sent.filter((r) => r.method === 'PUT')).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Text of page.md') as HTMLTextAreaElement).value).toBe('old text');
    fireEvent.change(screen.getByLabelText('Text of page.md'), { target: { value: 'new text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Text of page.md')).toBeNull());
    expect(server.sent.find((r) => r.method === 'PUT')).toMatchObject({ url: `${BASE}file`, body: { path: 'page.md', content: 'new text' } });
    expect(await screen.findByText('new text')).toBeInTheDocument();
  });

  it('makes a new page and opens it', async () => {
    const server = personalServer({ list: [MINE], files: { docs: null } });
    renderAt(server, '/personal/knowledge/docs');
    // "Nothing here yet." shows before the first read too: wait until the folder is open.
    await waitFor(() => expect(entries().getByRole('button', { name: /Up/ })).toBeInTheDocument());
    prompt.mockReturnValue('fresh.md');
    fireEvent.click(screen.getByRole('button', { name: 'New page' }));
    await waitFor(() => expect(address()).toBe('/personal/knowledge/docs/fresh.md'));
    expect(server.store.get('docs/fresh.md')).toBe('');
    await waitFor(() => expect(entryNames()).toEqual(['fresh.md']));
  });

  it('makes a new folder in the open folder', async () => {
    const server = personalServer({ list: [MINE], files: { docs: null } });
    renderAt(server, '/personal/knowledge/docs');
    // "Nothing here yet." shows before the first read too: wait until the folder is open.
    await waitFor(() => expect(entries().getByRole('button', { name: /Up/ })).toBeInTheDocument());
    prompt.mockReturnValue('drafts');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    await waitFor(() => expect(entryNames()).toEqual(['drafts']));
    expect(server.sent.find((r) => r.url === `${BASE}folder`)).toMatchObject({ method: 'POST', body: { path: 'docs/drafts' } });
  });

  it('renames the open page and follows it', async () => {
    const server = personalServer({ list: [MINE], files: { 'old.md': 'text' } });
    renderAt(server, '/personal/knowledge/old.md');
    await screen.findByRole('heading', { name: 'old.md' });
    prompt.mockReturnValue('new.md');
    fireEvent.click(entries().getByRole('button', { name: 'Rename old.md' }));
    await waitFor(() => expect(address()).toBe('/personal/knowledge/new.md'));
    expect(server.sent.find((r) => r.url === `${BASE}move`)).toMatchObject({ body: { from: 'old.md', to: 'new.md' } });
    expect(await screen.findByRole('heading', { name: 'new.md' })).toBeInTheDocument();
  });

  it('deletes through the shared confirm dialog, and not when it is cancelled', async () => {
    const server = personalServer({ list: [MINE], files: { box: null, 'box/a.md': 'a', 'keep.md': 'k' } });
    renderAt(server);
    await waitFor(() => expect(entryNames()).toEqual(['box', 'keep.md']));

    fireEvent.click(entries().getByRole('button', { name: 'Delete box' }));
    let dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Delete the folder "box" and everything in it?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.sent.filter((r) => r.method === 'DELETE')).toEqual([]);

    fireEvent.click(entries().getByRole('button', { name: 'Delete box' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(entryNames()).toEqual(['keep.md']));
    expect(server.sent.find((r) => r.method === 'DELETE')).toMatchObject({ url: `${BASE}file?path=box` });
  });

  it('lists the versions of a page, shows one, and restores it', async () => {
    const server = personalServer({ list: [MINE], files: { 'v.md': 'one' } });
    renderAt(server, '/personal/knowledge/v.md');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Text of v.md'), { target: { value: 'two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('two');

    fireEvent.click(screen.getByRole('button', { name: 'Versions' }));
    const list = await screen.findByTestId('personal-space-versions');
    fireEvent.click(within(list).getByRole('button', { name: 'Version 1' }));
    expect(await screen.findByText('one')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }));
    await waitFor(() => expect(server.store.get('v.md')).toBe('one'));
    const puts = server.sent.filter((r) => r.method === 'PUT').map((r) => (r.body as { content: string }).content);
    expect(puts).toEqual(['two', 'one']);
  });

  it('says when a page has no earlier version', async () => {
    const server = personalServer({ list: [MINE], files: { 'v.md': 'only' } });
    renderAt(server, '/personal/knowledge/v.md');
    fireEvent.click(await screen.findByRole('button', { name: 'Versions' }));
    expect(await screen.findByTestId('personal-space-versions')).toHaveTextContent('This page has no earlier version yet.');
  });

  it('shows a refusal in the banner and keeps what is on screen', async () => {
    const server = personalServer({ list: [MINE], files: { 'a.md': 'a', 'b.md': 'b' }, refuse: (r) => (r.url === `${BASE}move` ? '"b.md" already exists.' : null) });
    renderAt(server);
    await waitFor(() => expect(entryNames()).toEqual(['a.md', 'b.md']));
    prompt.mockReturnValue('b.md');
    fireEvent.click(entries().getByRole('button', { name: 'Rename a.md' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('"b.md" already exists.');
    expect(entryNames()).toEqual(['a.md', 'b.md']);
  });

  it('renames the space from its header', async () => {
    const server = personalServer({ list: [MINE] });
    renderAt(server);
    await screen.findByTestId('personal-space');
    prompt.mockReturnValue('Ada Notes');
    fireEvent.click(screen.getByRole('button', { name: 'Rename this space' }));
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Where you are' })).toHaveTextContent('Ada Notes'));
    expect(server.sent.find((r) => r.method === 'PATCH')).toMatchObject({ url: `/api/spaces/${MINE.id}`, body: { name: 'Ada Notes' } });
  });

  it('removes the space through the shared confirm dialog, then goes back to the app', async () => {
    const server = personalServer({ list: [MINE] });
    renderAt(server);
    await screen.findByTestId('personal-space');
    fireEvent.click(screen.getByRole('button', { name: 'Remove this space' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(`Remove "${MINE.name}" and everything in it?`);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(address()).toBe('/knowledge'));
    expect(server.sent.find((r) => r.method === 'DELETE')).toMatchObject({ url: `/api/spaces/${MINE.id}` });
  });

  it('does not remove the space when the dialog is cancelled', async () => {
    const server = personalServer({ list: [MINE] });
    renderAt(server);
    await screen.findByTestId('personal-space');
    fireEvent.click(screen.getByRole('button', { name: 'Remove this space' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.sent.filter((r) => r.method === 'DELETE')).toEqual([]);
    expect(address()).toBe('/personal/knowledge');
  });
});
