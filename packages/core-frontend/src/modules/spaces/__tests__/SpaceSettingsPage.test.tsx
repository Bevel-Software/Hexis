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

function renderSettings(server: ReturnType<typeof spacesServer>, spaceId: string, at?: string) {
  mockAuthFetch.mockImplementation(server.fetch);
  const onClose = vi.fn();
  const onRemoved = vi.fn();
  render(
    <SpacesHarness at={at}>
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
        ['both', 'Both ways: edits made in the repository come in too'],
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
        ['github', 'Mirrored to GitHub'],
        ['gitlab', 'Mirrored to GitLab'],
        ['azure-devops', 'Mirrored to Azure DevOps'],
      ]);
    });

    it('says under each choice what it means, in the words of the mock', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      await screen.findByLabelText('Sync direction');
      expect(document.body).toHaveTextContent(
        'Every edit made here is pushed to the repository.',
      );
      await userEvent.selectOptions(direction(), 'both');
      expect(document.body).toHaveTextContent(
        'Every edit made here is pushed to the repository, and Hexis looks at the repository every 5 minutes and brings in new commits. Nothing to set up in the repository.',
      );
      expect(document.body).toHaveTextContent(
        'Change requests stay in Hexis, where the access rules apply to them. The repository only receives what is merged.',
      );
      await userEvent.selectOptions(changeRequests(), 'gitlab');
      expect(document.body).toHaveTextContent(
        'Each change request is also a merge request on GitLab, one to one: same title, same text, same branch names, same state. A merge request merged on GitLab closes the change request here as merged. The access token must be allowed to open merge requests.',
      );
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

    /**
     * A file's address names its space by its name and its app. The settings
     * open over the page a person was on, so when either changes the address
     * behind them changes with it: closing them returns to the same page.
     */
    describe('the address behind the settings', () => {
      const echoing = () =>
        spacesServer({
          list: [KEPT_BY_HEXIS],
          mayManage: true,
          answer: (request) => json({ space: { ...KEPT_BY_HEXIS, ...(request.body as object) } }),
        });
      const address = () => screen.getByLabelText('address').textContent;

      it("follows the space's new name, on the same path, with the settings still open", async () => {
        renderSettings(echoing(), KEPT_BY_HEXIS.id, '/knowledge/Sales%20Playbook/Pitch/Deck.md?space-settings=sp-sales');
        const name = await screen.findByLabelText('Name');
        await userEvent.clear(name);
        await userEvent.type(name, 'Selling');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(address()).toBe('/knowledge/Selling/Pitch/Deck.md?space-settings=sp-sales'));
        expect(await screen.findByRole('heading', { level: 1, name: 'Selling' })).toBeInTheDocument();
      });

      it('follows the space into the other app', async () => {
        renderSettings(echoing(), KEPT_BY_HEXIS.id, '/knowledge/Sales%20Playbook?space-settings=sp-sales');
        await userEvent.selectOptions(await screen.findByLabelText('App'), 'skills');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(address()).toBe('/skills-and-tools/Sales%20Playbook?space-settings=sp-sales'));
      });

      it('stays as it is when it names another place, or when neither the name nor the app changed', async () => {
        renderSettings(echoing(), KEPT_BY_HEXIS.id, '/knowledge?space-settings=sp-sales');
        const name = await screen.findByLabelText('Name');
        await userEvent.clear(name);
        await userEvent.type(name, 'Selling');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByRole('heading', { level: 1, name: 'Selling' })).toBeInTheDocument();
        expect(address()).toBe('/knowledge?space-settings=sp-sales');
      });
    });

    it('replaces the token only when one was typed', async () => {
      const server = spacesServer({ list: [MIRROR], mayManage: true, answer: () => json({ space: MIRROR }) });
      renderSettings(server, MIRROR.id);
      const token = (await screen.findByLabelText('Access token')) as HTMLInputElement;
      // The stored token is never on screen: the field is empty and only says one is stored.
      expect(token).toHaveValue('');
      expect(token).toHaveAttribute('type', 'password');
      expect(token.placeholder).toMatch(/^•+$/);
      expect(document.body).toHaveTextContent('Stored encrypted. Never shown again, only replaced.');
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      await userEvent.type(token, 'new-token');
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

  describe('the header', () => {
    it.each([
      ['a space kept by Hexis', KEPT_BY_HEXIS, 'Managed'],
      ['a mirror edited in Hexis', MIRROR, 'Git backup'],
      ['a mirror synced both ways', mirrorWith({ syncDirection: 'both' }), 'Git · both ways'],
      ['a mirror whose last sync failed', mirrorWith({ lastSyncError: 'The branch "main" is no longer in the repository.', lastSyncErrorKind: 'branch-gone' }), 'Sync failed'],
    ])('says where %s is kept in a pill beside Share', async (_case, space, pill) => {
      renderSettings(spacesServer({ list: [space], mayManage: true }), space.id);
      expect(await screen.findByTestId('space-source-pill')).toHaveTextContent(pill);
      expect(screen.getByText('Space settings')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: space.name })).toBeInTheDocument();
    });
  });

  describe('About', () => {
    it('shows the name, the description and the app, under the sentence of the mock', async () => {
      renderSettings(spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true }), KEPT_BY_HEXIS.id);
      expect(await screen.findByLabelText('Name')).toHaveValue('Sales Playbook');
      expect(screen.getByLabelText('Description')).toHaveValue('Pitch, pricing and objection handling.');
      const app = screen.getByLabelText('App') as HTMLSelectElement;
      expect([...app.options].map((o) => o.textContent)).toEqual(['Knowledge', 'Skills & Tools']);
      expect(selected(app)).toBe('Knowledge');
      expect(document.body).toHaveTextContent(
        "A space is a record in the platform's database. Its name and app can change without touching any file.",
      );
    });

    it('saves a new description and a new app, and nothing else', async () => {
      const server = spacesServer({
        list: [KEPT_BY_HEXIS],
        mayManage: true,
        answer: (request) => json({ space: { ...KEPT_BY_HEXIS, ...(request.body as object) } }),
      });
      renderSettings(server, KEPT_BY_HEXIS.id);
      const description = await screen.findByLabelText('Description');
      await userEvent.clear(description);
      await userEvent.type(description, ' How we sell. ');
      await userEvent.selectOptions(screen.getByLabelText('App'), 'skills');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(server.sent[0]).toEqual({
        method: 'PATCH',
        url: `/api/spaces/${KEPT_BY_HEXIS.id}`,
        body: { description: 'How we sell.', app: 'skills' },
      });
      expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
      expect(screen.getByLabelText('Description')).toHaveValue('How we sell.');
    });

    it('reads a space from a server that says no description as one with none', async () => {
      const old: Partial<SpaceSummary> = { ...KEPT_BY_HEXIS };
      delete old.description;
      delete old.owned;
      renderSettings(spacesServer({ list: [old as SpaceSummary], mayManage: true }), KEPT_BY_HEXIS.id);
      expect(await screen.findByLabelText('Description')).toHaveValue('');
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('lets a space the deployment was set up with change its app, like any space', async () => {
      renderSettings(spacesServer({ list: [FIRST_KNOWLEDGE], mayManage: true }), FIRST_KNOWLEDGE.id);
      expect(await screen.findByLabelText('App')).toBeEnabled();
    });
  });

  describe('where the content is kept', () => {
    const kept = () => screen.getByRole('radio', { name: /Kept by Hexis/ });
    const mirrored = () => screen.getByRole('radio', { name: /Mirror a git repository/ });

    it('offers both ways of keeping the content, with the one in use chosen', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      await screen.findByRole('radiogroup', { name: 'Where the content is kept' });
      expect(document.body).toHaveTextContent('Readers and agents see no difference between the two. You can change this later.');
      expect(kept()).toHaveTextContent("Nothing to set up. History, drafts and backups are the platform's job.");
      expect(mirrored()).toHaveTextContent('The space shows a repository, or one folder of it, and stays synced with it.');
      expect(mirrored()).toBeChecked();
      expect(kept()).not.toBeChecked();
      expect(kept()).toBeEnabled();
    });

    it('shows a mirror its address, branch and folder to read, not to edit', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      const url = await screen.findByLabelText('Repository URL');
      expect(url).toHaveValue('https://github.com/example-org/docs.git');
      expect(url).toHaveAttribute('readonly');
      expect(screen.getByLabelText('Branch')).toHaveValue('main');
      expect(screen.getByLabelText('Branch')).toHaveAttribute('readonly');
      expect(screen.getByLabelText(/^Folder/)).toHaveValue('content');
      expect(screen.getByLabelText(/^Folder/)).toHaveAttribute('readonly');
      expect(document.body).toHaveTextContent('Only this folder of the repository becomes the space.');
    });

    it('has no repository fields for a space kept by Hexis', async () => {
      renderSettings(spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true }), KEPT_BY_HEXIS.id);
      await screen.findByLabelText('Name');
      expect(kept()).toBeChecked();
      expect(screen.queryByLabelText('Repository URL')).toBeNull();
      expect(screen.queryByLabelText('Sync direction')).toBeNull();
      expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull();
    });

    it('connects a space kept by Hexis to a repository', async () => {
      const server = spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true, answer: () => json({ space: { ...MIRROR, id: KEPT_BY_HEXIS.id } }) });
      renderSettings(server, KEPT_BY_HEXIS.id);
      await screen.findByLabelText('Name');
      await userEvent.click(mirrored());
      // A mirror needs its address before it can be saved.
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      await userEvent.type(screen.getByLabelText('Repository URL'), 'https://github.com/example-org/docs.git');
      await userEvent.type(screen.getByLabelText('Access token'), 'token-1');
      await userEvent.type(screen.getByLabelText('Branch'), 'main');
      await userEvent.selectOptions(direction(), 'both');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(server.sent[0]!.body).toEqual({
        source: {
          kind: 'mirror',
          url: 'https://github.com/example-org/docs.git',
          token: 'token-1',
          branch: 'main',
          syncDirection: 'both',
          crMirror: null,
        },
      });
      // The page now shows the mirror the server answered.
      expect(await screen.findByTestId('space-source-pill')).toHaveTextContent('Git backup');
      expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    });

    it('stops mirroring: the space is kept by Hexis from then on', async () => {
      const server = spacesServer({
        list: [MIRROR],
        mayManage: true,
        answer: () => json({ space: { ...MIRROR, source: 'hexis', mirror: null } }),
      });
      renderSettings(server, MIRROR.id);
      await screen.findByLabelText('Sync direction');
      await userEvent.click(kept());
      // The repository's fields leave with the choice.
      expect(screen.queryByLabelText('Repository URL')).toBeNull();
      expect(screen.queryByTestId('space-sync-line')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(server.sent[0]!.body).toEqual({ source: { kind: 'hexis' } });
      expect(await screen.findByTestId('space-source-pill')).toHaveTextContent('Managed');
      expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    });

    it("shows the server's refusal to connect as it wrote it", async () => {
      const refusal = 'The repository already has content, and so has this space.';
      const server = spacesServer({
        list: [KEPT_BY_HEXIS],
        mayManage: true,
        answer: () => json({ error: refusal, kind: 'repository-not-empty' }, 409),
      });
      renderSettings(server, KEPT_BY_HEXIS.id);
      await screen.findByLabelText('Name');
      await userEvent.click(mirrored());
      await userEvent.type(screen.getByLabelText('Repository URL'), 'https://github.com/example-org/docs.git');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    });

    it('says a mirror picked from the connected organisation uses that connection, with no token to replace', async () => {
      const picked = mirrorWith({ hasToken: false, usesConnection: true });
      renderSettings(spacesServer({ list: [picked], mayManage: true }), MIRROR.id);
      await screen.findByLabelText('Sync direction');
      expect(document.body).toHaveTextContent('Uses the GitHub connection.');
      expect(screen.queryByLabelText('Access token')).toBeNull();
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
      // When, and the commit it ended on, by its first seven characters.
      expect(line).toHaveTextContent(/Synced .+ · commit a41f9c2$|Synced .+ · commit a41f9c2Sync now/);
      expect(line).not.toHaveTextContent('a41f9c2d');
      expect(within(line).getByRole('button', { name: 'Sync now' })).toBeInTheDocument();
    });

    it('leaves the commit out when the server does not say it', async () => {
      renderSettings(spacesServer({ list: [mirrorWith({ lastSyncCommit: undefined })], mayManage: true }), MIRROR.id);
      const line = await screen.findByTestId('space-sync-line');
      expect(line).toHaveTextContent('In sync');
      expect(line).not.toHaveTextContent('commit');
    });

    it('says why the last sync failed, in the words of the server, and offers to try again', async () => {
      const failed = mirrorWith({ lastSyncError: 'The branch "main" is no longer in the repository.', lastSyncErrorKind: 'branch-gone' });
      renderSettings(spacesServer({ list: [failed], mayManage: true }), MIRROR.id);
      const line = await screen.findByTestId('space-sync-line');
      expect(line).toHaveTextContent('The branch "main" is no longer in the repository.');
      expect(line).not.toHaveTextContent('In sync');
      expect(within(line).getByRole('button', { name: 'Sync now' })).toBeInTheDocument();
      // The token is not what failed: its field stays as it is.
      expect(screen.getByLabelText('Access token')).not.toHaveAttribute('aria-invalid');
    });

    it('says a refused token once, on the token field, with no sync line', async () => {
      const failed = mirrorWith({ lastSyncError: 'The repository refused the access token.', lastSyncErrorKind: 'credentials' });
      renderSettings(spacesServer({ list: [failed], mayManage: true }), MIRROR.id);
      const token = await screen.findByLabelText('Access token');
      expect(token).toHaveAttribute('aria-invalid', 'true');
      expect(document.body).toHaveTextContent('The repository refused this token. Paste a new one.');
      expect(document.body).not.toHaveTextContent('Stored encrypted. Never shown again, only replaced.');
      expect(screen.queryByTestId('space-sync-line')).toBeNull();
      expect(screen.getByTestId('space-source-pill')).toHaveTextContent('Sync failed');
    });

    it('tries a new token at once, so the page says whether it worked', async () => {
      const failed = mirrorWith({ lastSyncError: 'The repository refused the access token.', lastSyncErrorKind: 'credentials' });
      const server = spacesServer({
        list: [failed],
        mayManage: true,
        answer: (request) => json({ space: request.method === 'PATCH' ? failed : MIRROR }),
      });
      renderSettings(server, MIRROR.id);
      await userEvent.type(await screen.findByLabelText('Access token'), 'new-token');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(await screen.findByTestId('space-sync-line')).toHaveTextContent('In sync');
      expect(server.sent).toEqual([
        { method: 'PATCH', url: `/api/spaces/${MIRROR.id}`, body: { token: 'new-token' } },
        { method: 'POST', url: `/api/spaces/${MIRROR.id}/sync`, body: undefined },
      ]);
      expect(screen.getByTestId('space-source-pill')).toHaveTextContent('Git backup');
    });

    it('says a mirror that never synced has not', async () => {
      renderSettings(spacesServer({ list: [mirrorWith({ lastSyncAt: null })], mayManage: true }), MIRROR.id);
      expect(await screen.findByTestId('space-sync-line')).toHaveTextContent('Not synced yet');
    });

    it('syncs now and shows what the server answered', async () => {
      const failed = mirrorWith({ lastSyncError: 'The branch "main" is no longer in the repository.', lastSyncErrorKind: 'branch-gone' });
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
    it('is offered for a space the deployment was set up with, like any space kept by Hexis', async () => {
      renderSettings(spacesServer({ list: [FIRST_KNOWLEDGE], mayManage: true }), FIRST_KNOWLEDGE.id);
      expect(await screen.findByText('Delete this space')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    });

    it('offers to delete a space kept by Hexis, and says it goes to the bin', async () => {
      renderSettings(spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true }), KEPT_BY_HEXIS.id);
      expect(await screen.findByText('Delete this space')).toBeInTheDocument();
      expect(document.body).toHaveTextContent('The space and its content are deleted after 30 days in the bin.');
      expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    });

    it('offers to disconnect a mirror, and says the repository stays', async () => {
      renderSettings(spacesServer({ list: [MIRROR], mayManage: true }), MIRROR.id);
      expect(await screen.findByText('Disconnect this space')).toBeInTheDocument();
      expect(document.body).toHaveTextContent('The space leaves Hexis. The repository and everything in it stay as they are.');
      expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    });

    it('asks first, and does nothing on Cancel', async () => {
      const server = spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true, answer: () => json(null, 204) });
      const { onRemoved } = renderSettings(server, KEPT_BY_HEXIS.id);
      await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
      const question = await screen.findByRole('dialog');
      expect(question).toHaveTextContent('Delete the space "Sales Playbook"?');
      await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
      expect(server.sent).toEqual([]);
      expect(onRemoved).not.toHaveBeenCalled();
    });

    it('deletes the space once confirmed', async () => {
      const server = spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true, answer: () => json(null, 204) });
      const { onRemoved } = renderSettings(server, KEPT_BY_HEXIS.id);
      await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
      const question = await screen.findByRole('dialog');
      server.setList([]);
      await userEvent.click(within(question).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(onRemoved).toHaveBeenCalled());
      expect(server.sent).toEqual([{ method: 'DELETE', url: `/api/spaces/${KEPT_BY_HEXIS.id}`, body: undefined }]);
    });

    it('disconnects a mirror once confirmed', async () => {
      const server = spacesServer({ list: [MIRROR], mayManage: true, answer: () => json(null, 204) });
      const { onRemoved } = renderSettings(server, MIRROR.id);
      await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
      const question = await screen.findByRole('dialog');
      expect(question).toHaveTextContent('Disconnect the space "Product Docs"?');
      server.setList([]);
      await userEvent.click(within(question).getByRole('button', { name: 'Disconnect' }));
      await waitFor(() => expect(onRemoved).toHaveBeenCalled());
      expect(server.sent).toEqual([{ method: 'DELETE', url: `/api/spaces/${MIRROR.id}`, body: undefined }]);
    });
  });

  describe('leaving', () => {
    it('offers Cancel and Save, and Cancel leaves without sending anything', async () => {
      const server = spacesServer({ list: [KEPT_BY_HEXIS], mayManage: true });
      const { onClose } = renderSettings(server, KEPT_BY_HEXIS.id);
      await screen.findByLabelText('Name');
      expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onClose).toHaveBeenCalled();
      expect(server.sent).toEqual([]);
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
