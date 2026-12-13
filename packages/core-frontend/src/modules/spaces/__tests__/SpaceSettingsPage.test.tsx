import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FileTreeEntry } from '@bevel-software/platform-shared';

const mockAuthFetch = vi.fn();
vi.mock('../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

// The access dialog has its own tests. Here only which folder, on which
// branch, the settings hand it matters.
vi.mock('../../access/components/ManageAccessDialog', () => ({
  ManageAccessDialog: (props: { entry: FileTreeEntry; workspaceId?: string; onClose(): void }) => (
    <div data-testid="manage-access-dialog" data-path={props.entry.relativePath} data-workspace={props.workspaceId ?? ''} />
  ),
}));

import { SpaceSettingsPage } from '../components/SpaceSettingsPage';
import type { SpaceSummary } from '..';
import { FIRST_KNOWLEDGE, KEPT_BY_HEXIS, MIRROR, json, spacesServer } from './space-fixtures';
import { SpacesHarness } from './SpacesHarness';

function renderSettings(server: ReturnType<typeof spacesServer>, spaceId: string) {
  mockAuthFetch.mockImplementation(server.fetch);
  const onClose = vi.fn();
  const onRemoved = vi.fn();
  render(
    <SpacesHarness>
      <SpaceSettingsPage spaceId={spaceId} onClose={onClose} onRemoved={onRemoved} />
    </SpacesHarness>,
  );
  return { onClose, onRemoved };
}

const mirrorWith = (mirror: Partial<NonNullable<SpaceSummary['mirror']>>): SpaceSummary => ({
  ...MIRROR,
  mirror: { ...MIRROR.mirror!, ...mirror },
});

const direction = () => screen.getByLabelText('Sync direction') as HTMLSelectElement;
const changeRequests = () => screen.getByLabelText('Change requests') as HTMLSelectElement;
const selected = (select: HTMLSelectElement) => select.options[select.selectedIndex]!.textContent;

describe('SpaceSettingsPage', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  describe('how a mirror syncs', () => {
    it('offers the two directions, "Edited in Hexis" first', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      await screen.findByLabelText('Sync direction');
      expect([...direction().options].map((o) => [o.value, o.textContent])).toEqual([
        ['hexis', 'Edited in Hexis: the repository is a backup'],
        ['both', 'Both ways'],
      ]);
      expect(direction().value).toBe('hexis');
    });

    it('keeps "Change requests" disabled on "Not mirrored (recommended)" until the direction is "Both ways"', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      await screen.findByLabelText('Change requests');
      expect(changeRequests()).toBeDisabled();
      expect(selected(changeRequests())).toBe('Not mirrored (recommended)');

      await userEvent.selectOptions(direction(), 'both');
      expect(changeRequests()).toBeEnabled();
      // Still not mirrored: turning the direction does not choose a host.
      expect(selected(changeRequests())).toBe('Not mirrored (recommended)');
      expect([...changeRequests().options].map((o) => [o.value, o.textContent])).toEqual([
        ['', 'Not mirrored (recommended)'],
        ['github', 'GitHub'],
        ['gitlab', 'GitLab'],
        ['azure-devops', 'Azure DevOps'],
      ]);
    });

    it('goes back to not mirrored when the direction goes back to "Edited in Hexis"', async () => {
      const server = spacesServer({
        list: [mirrorWith({ syncDirection: 'both', crMirror: 'github' })],
        mayManage: true,
        answer: (request) => json({ space: mirrorWith(request.body as object) }),
      });
      renderSettings(server, MIRROR.id);
      await screen.findByLabelText('Change requests');
      expect(changeRequests().value).toBe('github');

      await userEvent.selectOptions(direction(), 'hexis');
      expect(changeRequests()).toBeDisabled();
      expect(selected(changeRequests())).toBe('Not mirrored (recommended)');
      expect(screen.queryByRole('note')).toBeNull();

      // And "Both ways" again does not bring the host back.
      await userEvent.selectOptions(direction(), 'both');
      expect(changeRequests().value).toBe('');

      await userEvent.selectOptions(direction(), 'hexis');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(server.sent[0]).toEqual({
        method: 'PATCH',
        url: `/api/spaces/${MIRROR.id}`,
        body: { syncDirection: 'hexis', crMirror: null },
      });
    });

    it.each([
      ['github', 'GitHub', 'pull request'],
      ['gitlab', 'GitLab', 'merge request'],
      ['azure-devops', 'Azure DevOps', 'pull request'],
    ])('warns that access rules do not follow a change request to %s', async (value, host, request) => {
      renderSettings(spacesServer({ list: [mirrorWith({ syncDirection: 'both' })], mayManage: true }), MIRROR.id);
      await screen.findByLabelText('Change requests');
      expect(screen.queryByRole('note')).toBeNull();

      await userEvent.selectOptions(changeRequests(), value);
      expect(screen.getByRole('note')).toHaveTextContent(
        `Access rules do not follow a change request to ${host}. Everyone who can open the repository there sees every file of a mirrored ${request}, including files they may not read in Hexis.`,
      );

      await userEvent.selectOptions(changeRequests(), '');
      expect(screen.queryByRole('note')).toBeNull();
    });
  });

  describe('saving', () => {
    it('sends only what changed', async () => {
      const server = spacesServer({
        list: [MIRROR],
        mayManage: true,
        answer: (request) =>
          json({ space: { ...mirrorWith({ syncDirection: 'both', crMirror: 'github' }), name: 'Docs' }, sent: request }),
      });
      renderSettings(server, MIRROR.id);
      const name = await screen.findByLabelText('Name');
      // Nothing changed yet: nothing to save.
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

      await userEvent.clear(name);
      await userEvent.type(name, 'Docs');
      await userEvent.selectOptions(direction(), 'both');
      await userEvent.selectOptions(changeRequests(), 'github');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(server.sent[0]!.body).toEqual({ name: 'Docs', syncDirection: 'both', crMirror: 'github' });
      // The page shows what the server answered, and has nothing left to save.
      expect(await screen.findByRole('heading', { level: 1, name: 'Docs' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('replaces the token only when one was typed', async () => {
      const server = spacesServer({ list: [MIRROR], mayManage: true, answer: () => json({ space: MIRROR }) });
      renderSettings(server, MIRROR.id);
      await screen.findByText('A token is stored.');
      // The stored token is never on screen.
      expect(screen.queryByLabelText('Access token')).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: 'Replace token' }));
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      await userEvent.type(screen.getByLabelText('Access token'), 'new-token');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(server.sent[0]!.body).toEqual({ token: 'new-token' });
    });

    it("shows the server's refusal as it wrote it", async () => {
      const refusal = 'Change requests can be mirrored only when the repository syncs both ways.';
      const server = spacesServer({
        list: [MIRROR],
        mayManage: true,
        answer: () => json({ error: refusal, kind: 'cr-mirror-needs-both-ways' }, 400),
      });
      renderSettings(server, MIRROR.id);
      await userEvent.selectOptions(await screen.findByLabelText('Sync direction'), 'both');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    });
  });

  describe('where the content is kept', () => {
    it('shows a mirror its address, branch and folder to read, not to edit', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      expect(await screen.findByText('https://github.com/example-org/docs.git')).toBeInTheDocument();
      expect(screen.getByText('content')).toBeInTheDocument();
      // Only the name is a text field: the rest of where it is kept is fixed.
      expect(screen.getAllByRole('textbox')).toEqual([screen.getByLabelText('Name')]);
    });

    it('has no repository fields for a space kept by Hexis', async () => {
      renderSettings(spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true }), KEPT_BY_HEXIS.id);
      expect(await screen.findByText(/Kept by Hexis\./)).toBeInTheDocument();
      expect(screen.queryByLabelText('Sync direction')).toBeNull();
      expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull();
    });

    it('never shows the string a branch of another repository is passed around as', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      await screen.findByLabelText('Name');
      expect(document.body.textContent).not.toContain('~docs~main');
    });
  });

  describe('the sync line', () => {
    it('says when the mirror last synced', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      const line = await screen.findByTestId('space-sync-line');
      expect(line).toHaveTextContent('In sync');
      expect(line).toHaveTextContent(/Last synced .+\./);
    });

    it('says why the last sync failed', async () => {
      const failed = mirrorWith({ lastSyncError: 'The repository refused the access token.' });
      renderSettings(spacesServer({ list: [failed], mayManage: true }), MIRROR.id);
      const line = await screen.findByTestId('space-sync-line');
      expect(line).toHaveTextContent('Sync failed');
      expect(line).toHaveTextContent('The repository refused the access token.');
      expect(line).not.toHaveTextContent('In sync');
    });

    it('says a mirror that never synced has not', async () => {
      renderSettings(spacesServer({ list: [mirrorWith({ lastSyncAt: null })], mayManage: true }), MIRROR.id);
      expect(await screen.findByTestId('space-sync-line')).toHaveTextContent('Not synced yet.');
    });

    it('syncs now and shows what the server answered', async () => {
      const failed = mirrorWith({ lastSyncError: 'The repository refused the access token.' });
      const server = spacesServer({ list: [failed], mayManage: true, answer: () => json({ space: MIRROR }) });
      renderSettings(server, MIRROR.id);
      const line = await screen.findByTestId('space-sync-line');

      await userEvent.click(within(line).getByRole('button', { name: 'Sync now' }));
      await waitFor(() => expect(line).toHaveTextContent('In sync'));
      expect(server.sent).toEqual([{ method: 'POST', url: `/api/spaces/${MIRROR.id}/sync`, body: undefined }]);
    });
  });

  describe('Share', () => {
    it("opens the access dialog on the space's root folder, on the space's own branch", async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      await userEvent.click(await screen.findByRole('button', { name: 'Share' }));
      const dialog = screen.getByTestId('manage-access-dialog');
      expect(dialog).toHaveAttribute('data-path', 'knowledge-base/content');
      expect(dialog).toHaveAttribute('data-workspace', encodeURIComponent('~docs~main'));
    });

    it('opens it on the whole checkout for a space with no folder of its own', async () => {
      renderSettings(spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true }), KEPT_BY_HEXIS.id);
      await userEvent.click(await screen.findByRole('button', { name: 'Share' }));
      expect(screen.getByTestId('manage-access-dialog')).toHaveAttribute('data-path', 'knowledge-base');
    });
  });

  describe('Remove', () => {
    it('is not offered for a space the deployment was set up with', async () => {
      renderSettings(spacesServer({ list: [FIRST_KNOWLEDGE], mayManage: true }), FIRST_KNOWLEDGE.id);
      await screen.findByLabelText('Name');
      expect(screen.queryByRole('button', { name: 'Remove space' })).toBeNull();
    });

    it('asks first, and does nothing on Cancel', async () => {
      const server = spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true, answer: () => json(null, 204) });
      const { onRemoved } = renderSettings(server, KEPT_BY_HEXIS.id);
      await userEvent.click(await screen.findByRole('button', { name: 'Remove space' }));
      const question = await screen.findByRole('dialog');
      expect(question).toHaveTextContent('Remove the space "Sales Playbook"?');
      await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
      expect(server.sent).toEqual([]);
      expect(onRemoved).not.toHaveBeenCalled();
    });

    it('removes the space once confirmed', async () => {
      const server = spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true, answer: () => json(null, 204) });
      const { onRemoved } = renderSettings(server, KEPT_BY_HEXIS.id);
      await userEvent.click(await screen.findByRole('button', { name: 'Remove space' }));
      const question = await screen.findByRole('dialog');
      server.setList([]);
      await userEvent.click(within(question).getByRole('button', { name: 'Remove space' }));
      await waitFor(() => expect(onRemoved).toHaveBeenCalled());
      expect(server.sent).toEqual([{ method: 'DELETE', url: `/api/spaces/${KEPT_BY_HEXIS.id}`, body: undefined }]);
    });
  });

  describe('who may open it', () => {
    it('tells a person who may not manage spaces why there is nothing to change', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: false }), MIRROR.id);
      expect(await screen.findByText(/needs the "Create Spaces" role/)).toBeInTheDocument();
      expect(screen.queryByLabelText('Name')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    });

    it('says so when there is no such space', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), 'gone');
      expect(await screen.findByText(/There is no such space/)).toBeInTheDocument();
    });
  });
});
