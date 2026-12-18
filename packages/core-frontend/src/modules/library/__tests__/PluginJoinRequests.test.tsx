import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { AccessRequestRow } from '../../access';

/**
 * The manager-side join-request surface.
 *
 * A request asks for one level for one person. Accept approves it and
 * Decline declines it, each one call that applies at once; nothing else is
 * written from here.
 */
const pluginsMock = vi.hoisted(() => ({
  listJoinRequests: vi.fn(),
  answerJoinRequest: vi.fn(),
}));
vi.mock('../services/plugins.api', () => ({
  listJoinRequests: pluginsMock.listJoinRequests,
  answerJoinRequest: pluginsMock.answerJoinRequest,
}));

import { LibraryToastProvider } from '../state/toast';
import { PluginJoinRequests } from '../components/PluginJoinRequests';

const request = (over: Partial<AccessRequestRow> = {}): AccessRequestRow => ({
  id: 'req-7',
  requesterName: 'Ali Baba',
  requesterEmail: 'ali@bevel.software',
  level: 'read',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

function renderBanner(onManage = vi.fn()) {
  render(
    <LibraryToastProvider>
      <PluginJoinRequests plugin="GTM" folders={['Plugins/GTM']} onManage={onManage} />
    </LibraryToastProvider>,
  );
  return { onManage };
}

describe('PluginJoinRequests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pluginsMock.listJoinRequests.mockResolvedValue([request()]);
    pluginsMock.answerJoinRequest.mockResolvedValue(undefined);
  });

  it('names the requester and the level asked for', async () => {
    renderBanner();
    expect(await screen.findByText(/Ali Baba asked for access to GTM/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Grant read to Ali Baba' })).toBeInTheDocument();
  });

  it('states the LEVEL when a request asks for more than read', async () => {
    // "asked for access to" must never hide a write/owner request.
    pluginsMock.listJoinRequests.mockResolvedValue([request({ level: 'write' })]);
    renderBanner();
    expect(await screen.findByRole('button', { name: 'Grant write to Ali Baba' })).toBeInTheDocument();
  });

  it('accepting approves the request, and the line goes', async () => {
    renderBanner();
    pluginsMock.listJoinRequests.mockResolvedValue([]);
    fireEvent.click(await screen.findByRole('button', { name: 'Grant read to Ali Baba' }));
    await waitFor(() => expect(pluginsMock.answerJoinRequest).toHaveBeenCalledWith('GTM', 'req-7', 'approve'));
    expect(pluginsMock.answerJoinRequest).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Grant read to Ali Baba' })).not.toBeInTheDocument(),
    );
  });

  it('a refused approval keeps the request on offer', async () => {
    pluginsMock.answerJoinRequest.mockRejectedValue(new Error('Not allowed'));
    renderBanner();
    fireEvent.click(await screen.findByRole('button', { name: 'Grant read to Ali Baba' }));
    await waitFor(() => expect(pluginsMock.answerJoinRequest).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: 'Grant read to Ali Baba' })).toBeInTheDocument();
  });

  it('declining declines the request, and approves nothing', async () => {
    renderBanner();
    fireEvent.click(await screen.findByRole('button', { name: 'Decline the request from Ali Baba' }));
    await waitFor(() => expect(pluginsMock.answerJoinRequest).toHaveBeenCalledWith('GTM', 'req-7', 'decline'));
    expect(pluginsMock.answerJoinRequest).not.toHaveBeenCalledWith('GTM', 'req-7', 'approve');
  });

  it('renders nothing when there is nothing pending', async () => {
    pluginsMock.listJoinRequests.mockResolvedValue([]);
    const { container } = render(
      <LibraryToastProvider>
        <PluginJoinRequests plugin="GTM" folders={['Plugins/GTM']} onManage={vi.fn()} />
      </LibraryToastProvider>,
    );
    await waitFor(() => expect(pluginsMock.listJoinRequests).toHaveBeenCalled());
    expect(container.textContent).not.toContain('asked for access to');
  });

  it('stays silent when the listing fails. A manager surface must not break the page', async () => {
    pluginsMock.listJoinRequests.mockRejectedValue(new Error('boom'));
    const { container } = render(
      <LibraryToastProvider>
        <PluginJoinRequests plugin="GTM" folders={['Plugins/GTM']} onManage={vi.fn()} />
      </LibraryToastProvider>,
    );
    await waitFor(() => expect(pluginsMock.listJoinRequests).toHaveBeenCalled());
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  /** The answers sit where the question is. */
  describe('layout', () => {
    /** The line (flex row) a control sits on. */
    const lineOf = (el: HTMLElement) => el.closest('div.flex-wrap') as HTMLElement;

    it('puts Accept then Decline at the end of the line naming the requester', async () => {
      renderBanner();
      const text = await screen.findByText(/Ali Baba asked for access to GTM/);
      const accept = screen.getByRole('button', { name: 'Grant read to Ali Baba' });
      const decline = screen.getByRole('button', { name: 'Decline the request from Ali Baba' });
      expect(lineOf(accept)).toBe(lineOf(text));
      expect(lineOf(decline)).toBe(lineOf(text));
      expect(accept.compareDocumentPosition(decline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(text).toHaveTextContent('Ali Baba asked for access to GTM: read');
    });

    it('gives each request its own line with its own answers', async () => {
      pluginsMock.listJoinRequests.mockResolvedValue([
        request(),
        request({ id: 'req-8', requesterName: 'Juan Viera', requesterEmail: 'juan@bevel.software' }),
      ]);
      renderBanner();
      const ali = await screen.findByRole('button', { name: 'Grant read to Ali Baba' });
      const juan = screen.getByRole('button', { name: 'Grant read to Juan Viera' });
      expect(lineOf(juan)).not.toBe(lineOf(ali));
      expect(lineOf(juan)).toHaveTextContent('Juan Viera asked for access to GTM: read');
    });

    it('Manage access is a text link closing the last line, and opens the plugin folder', async () => {
      const { onManage } = renderBanner();
      const accept = await screen.findByRole('button', { name: 'Grant read to Ali Baba' });
      const manage = screen.getByRole('button', { name: 'Manage access' });
      // Not a line of its own: it shares the requester's line, after the answers.
      expect(lineOf(manage)).toBe(lineOf(accept));
      const decline = screen.getByRole('button', { name: 'Decline the request from Ali Baba' });
      expect(decline.compareDocumentPosition(manage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(manage.className).toContain('underline');
      fireEvent.click(manage);
      expect(onManage).toHaveBeenCalledWith('Plugins/GTM');
    });
  });
});
