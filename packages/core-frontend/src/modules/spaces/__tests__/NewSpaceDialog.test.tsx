import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mockAuthFetch = vi.fn();
vi.mock('../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

import { AdminContext, type AdminContextValue } from '../../admin';
import { NewSpaceDialog } from '../components/NewSpaceDialog';
import type { ConnectedRepositories, SpaceApp } from '..';
import type { RepositoryContents } from '../services/spaces.api';
import { KEPT_BY_HEXIS, MIRROR, json, spacesServer } from './space-fixtures';
import { SpacesHarness } from './SpacesHarness';

/**
 * Making a space, step by step. The server judges everything, so what is
 * worth holding here is what each step shows, that the dialog sends exactly
 * the request the server reads for both kinds of space, and that a refusal
 * is shown in the server's words.
 */
function renderDialog(server: ReturnType<typeof spacesServer>, app: SpaceApp = 'knowledge', isAdmin = false) {
  mockAuthFetch.mockImplementation(server.fetch);
  const onCreated = vi.fn();
  const onClose = vi.fn();
  render(
    <AdminContext.Provider value={{ isAdmin } as AdminContextValue}>
      <SpacesHarness>
        <NewSpaceDialog app={app} onCreated={onCreated} onClose={onClose} />
      </SpacesHarness>
    </AdminContext.Provider>,
  );
  return { onCreated, onClose };
}

const ORGANISATION: ConnectedRepositories = {
  connected: true,
  repositories: [
    { fullName: 'Bevel-Software/knowledge-base', url: 'https://github.com/Bevel-Software/knowledge-base.git', spaces: 2 },
    { fullName: 'Bevel-Software/docs', url: 'https://github.com/Bevel-Software/docs.git', spaces: 1 },
    { fullName: 'Bevel-Software/handbook', url: 'https://github.com/Bevel-Software/handbook.git', spaces: 0 },
  ],
};

const dialog = () => screen.getByRole('dialog');
const button = (name: string | RegExp) => within(dialog()).getByRole('button', { name });
const empty = () => userEvent.click(button(/Start an empty space/));
const git = () => userEvent.click(button(/Connect a git repository/));

describe('NewSpaceDialog', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  describe('step 1: where the content lives', () => {
    it('names the app and offers the two kinds of space, with only Cancel below', async () => {
      renderDialog(spacesServer({ mayManage: true }));
      expect(dialog()).toHaveTextContent('New space in Bevel');
      expect(dialog()).not.toHaveTextContent(/Step \d/);
      expect(dialog()).toHaveTextContent(
        'This space is added to Knowledge. Where should its content live? You can change it later.',
      );
      expect(button(/Start an empty space/)).toHaveTextContent(
        "Kept by Hexis. Nothing to set up: history, drafts and backups are the platform's job.",
      );
      expect(button(/Connect a git repository/)).toHaveTextContent(
        'The space shows a repository, or one folder of it, and stays synced with it.',
      );
      expect(button('Cancel')).toBeInTheDocument();
      expect(within(dialog()).queryByRole('button', { name: 'Back' })).toBeNull();
      expect(within(dialog()).queryByLabelText('Name')).toBeNull();
    });

    it('names Skills & Tools when opened from there', () => {
      renderDialog(spacesServer({ mayManage: true }), 'skills');
      expect(dialog()).toHaveTextContent('This space is added to Skills & Tools.');
    });
  });

  describe('an empty space', () => {
    it('asks only for a name, as step 2 of 2, and makes the space from it', async () => {
      const server = spacesServer({ mayManage: true, answer: () => json({ space: KEPT_BY_HEXIS }, 201) });
      const { onCreated, onClose } = renderDialog(server);
      await empty();

      expect(dialog()).toHaveTextContent('Step 2 of 2');
      expect(dialog()).toHaveTextContent('You can connect a repository to this space later, in its settings.');
      expect(screen.queryByLabelText('Repository URL')).toBeNull();
      expect(button('Create space')).toBeDisabled();

      await userEvent.type(screen.getByLabelText('Name'), '  Sales Playbook ');
      await userEvent.click(button('Create space'));

      await waitFor(() => expect(onCreated).toHaveBeenCalledWith(KEPT_BY_HEXIS));
      expect(onClose).toHaveBeenCalled();
      expect(server.sent).toEqual([
        { method: 'POST', url: '/api/spaces', body: { app: 'knowledge', name: 'Sales Playbook' } },
      ]);
    });

    it('on step 2, typing straight away lands in the name (05f06b287)', async () => {
      renderDialog(spacesServer({ mayManage: true, answer: () => json({ space: KEPT_BY_HEXIS }, 201) }));
      await empty();
      expect(screen.getByLabelText('Name')).toHaveFocus();
      await userEvent.keyboard('Sales');
      expect(screen.getByLabelText('Name')).toHaveValue('Sales');
      expect(dialog()).toBeInTheDocument();
    });

    it('adds the space to the app it was opened from', async () => {
      const server = spacesServer({ mayManage: true, answer: () => json({ space: KEPT_BY_HEXIS }, 201) });
      renderDialog(server, 'skills');
      await empty();
      await userEvent.type(screen.getByLabelText('Name'), 'Engineering');
      await userEvent.click(button('Create space'));
      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(server.sent[0]!.body).toEqual({ app: 'skills', name: 'Engineering' });
    });

    it('goes back to the first step, keeping what was typed', async () => {
      renderDialog(spacesServer({ mayManage: true }));
      await empty();
      await userEvent.type(screen.getByLabelText('Name'), 'Sales');
      await userEvent.click(button('Back'));
      expect(dialog()).not.toHaveTextContent(/Step \d/);
      await empty();
      expect(screen.getByLabelText('Name')).toHaveValue('Sales');
    });

    it("shows the server's refusal as it wrote it, and stays open", async () => {
      const refusal = 'A space named "Sales Playbook" already exists.';
      const server = spacesServer({
        mayManage: true,
        answer: () => json({ error: refusal, kind: 'space-name-taken' }, 409),
      });
      const { onCreated, onClose } = renderDialog(server);
      await empty();
      await userEvent.type(screen.getByLabelText('Name'), 'Sales Playbook');
      fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });

      expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
      expect(onCreated).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      // The person can correct the name and try again.
      expect(button('Create space')).toBeEnabled();
    });
  });

  describe('a repository of the connected organisation', () => {
    it('lists the repositories as step 2 of 3, with how many spaces each feeds already', async () => {
      renderDialog(spacesServer({ mayManage: true, repositories: ORGANISATION }));
      await git();

      const list = await screen.findByRole('group', { name: 'Repositories' });
      expect(dialog()).toHaveTextContent('Step 2 of 3');
      expect(dialog()).toHaveTextContent('Connected');
      expect(dialog()).toHaveTextContent('GitHub organisation Bevel-Software');
      expect(dialog()).toHaveTextContent('Pick the repository to show as a space.');
      expect(within(list).getAllByRole('button').map((row) => row.textContent)).toEqual([
        'Bevel-Software/knowledge-base2 spaces already',
        'Bevel-Software/docs1 space already',
        'Bevel-Software/handbook',
      ]);
      expect(button('The repository is somewhere else: paste its URL and a token')).toBeInTheDocument();
      expect(button('Back')).toBeInTheDocument();
      // Nothing to continue with until a repository is picked.
      expect(within(dialog()).queryByRole('button', { name: 'Continue' })).toBeNull();
    });

    it('leads an admin to where the connected repositories are changed, also when there is none', async () => {
      const { onClose } = renderDialog(spacesServer({ mayManage: true, repositories: { connected: true, repositories: [] } }), 'knowledge', true);
      await git();
      expect(await screen.findByText('The GitHub connection reaches no repository yet.')).toBeInTheDocument();
      const link = within(dialog()).getByRole('link', { name: 'Change which repositories are connected' });
      expect(link).toHaveAttribute('href', '/deployment#github');
      await userEvent.click(link);
      expect(onClose).toHaveBeenCalled();
      expect(screen.getByLabelText('address')).toHaveTextContent('/deployment');
    });

    it('tells anyone else that an admin can change them', async () => {
      renderDialog(spacesServer({ mayManage: true, repositories: ORGANISATION }));
      await git();
      expect(await screen.findByText(/An admin can connect more repositories on the Deployment page/)).toBeInTheDocument();
      expect(within(dialog()).queryByRole('link')).toBeNull();
    });

    it('connects the picked repository with no token, named after the repository', async () => {
      const server = spacesServer({ mayManage: true, repositories: ORGANISATION, answer: () => json({ space: MIRROR }, 201) });
      const { onCreated } = renderDialog(server);
      await git();
      await userEvent.click(await screen.findByRole('button', { name: /Bevel-Software\/handbook/ }));

      expect(dialog()).toHaveTextContent('Step 3 of 3');
      expect(dialog()).toHaveTextContent('Bevel-Software/handbook');
      expect(dialog()).toHaveTextContent('What becomes the space');
      expect(dialog()).toHaveTextContent('One repository can feed several spaces, one per folder.');
      expect(screen.getByLabelText('Space name')).toHaveValue('handbook');
      // The direction starts on "Edited in Hexis", and says what that means.
      expect(screen.getByLabelText('Sync direction')).toHaveValue('hexis');
      expect(dialog()).toHaveTextContent(
        'Every edit made here is pushed to the repository.',
      );
      // Change requests are set later, in the space's settings.
      expect(screen.queryByLabelText('Change requests')).toBeNull();

      await userEvent.click(button('Connect and create'));
      await waitFor(() => expect(onCreated).toHaveBeenCalledWith(MIRROR));
      expect(server.sent).toEqual([
        {
          method: 'POST',
          url: '/api/spaces',
          body: {
            app: 'knowledge',
            name: 'handbook',
            mirror: { url: 'https://github.com/Bevel-Software/handbook.git', syncDirection: 'hexis' },
          },
        },
      ]);
    });

    it('names the space after the folder, until the person names it', async () => {
      const server = spacesServer({ mayManage: true, repositories: ORGANISATION, answer: () => json({ space: MIRROR }, 201) });
      renderDialog(server);
      await git();
      await userEvent.click(await screen.findByRole('button', { name: /Bevel-Software\/docs/ }));
      // This server cannot say what the repository holds: the folder and the branch are typed.
      await userEvent.type(await screen.findByLabelText(/^Folder/), 'guides/content');
      expect(screen.getByLabelText('Space name')).toHaveValue('content');

      await userEvent.clear(screen.getByLabelText('Space name'));
      await userEvent.type(screen.getByLabelText('Space name'), 'Product Docs');
      await userEvent.type(screen.getByLabelText('Branch'), 'release');
      await userEvent.selectOptions(screen.getByLabelText('Sync direction'), 'both');
      await userEvent.click(button('Connect and create'));

      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(server.sent[0]!.body).toEqual({
        app: 'knowledge',
        name: 'Product Docs',
        mirror: {
          url: 'https://github.com/Bevel-Software/docs.git',
          branch: 'release',
          folder: 'guides/content',
          syncDirection: 'both',
        },
      });
    });

    /**
     * The server says what the picked repository holds: its branches, and on
     * one of them the whole repository and each folder at its root. The
     * person picks from that. Nothing is typed.
     */
    describe('what becomes the space, picked', () => {
      const DOCS_MAIN: RepositoryContents = {
        defaultBranch: 'main',
        branch: 'main',
        branches: ['main', 'release'],
        folders: [
          { folder: '', space: null },
          { folder: 'content', space: 'Product Docs' },
          { folder: 'guides', space: null },
        ],
      };
      const DOCS_RELEASE: RepositoryContents = {
        ...DOCS_MAIN,
        branch: 'release',
        folders: [
          { folder: '', space: null },
          { folder: 'guides', space: null },
          { folder: 'archive', space: null },
        ],
      };
      const contents = (_repository: string, branch: string | null) => (branch === 'release' ? DOCS_RELEASE : DOCS_MAIN);
      const rows = () =>
        within(screen.getByRole('radiogroup', { name: 'What becomes the space' }))
          .getAllByRole('radio')
          .map((row) => `${row.getAttribute('aria-checked') === 'true' ? '(x) ' : ''}${row.textContent}`);
      const pickDocs = async () => {
        await git();
        await userEvent.click(await screen.findByRole('button', { name: /Bevel-Software\/docs/ }));
        await screen.findByRole('radiogroup', { name: 'What becomes the space' });
      };

      it('lists the whole repository first, chosen, then each folder, and says which is a space already', async () => {
        const server = spacesServer({ mayManage: true, repositories: ORGANISATION, contents });
        renderDialog(server);
        await pickDocs();

        expect(rows()).toEqual(['(x) The whole repository', 'contentAlready the space Product Docs', 'guides']);
        // The repository's default branch, read without naming one.
        expect(server.read).toEqual(['Bevel-Software/docs@']);
        expect(screen.getByLabelText('Branch')).toHaveValue('main');
        expect(within(screen.getByLabelText('Branch')).getAllByRole('option').map((o) => o.textContent)).toEqual(['main', 'release']);
        expect(screen.queryByLabelText(/^Folder/)).toBeNull();
        expect(screen.getByLabelText('Space name')).toHaveValue('docs');
      });

      it('connects the folder and the branch that were picked', async () => {
        const server = spacesServer({ mayManage: true, repositories: ORGANISATION, contents, answer: () => json({ space: MIRROR }, 201) });
        renderDialog(server);
        await pickDocs();
        await userEvent.click(screen.getByRole('radio', { name: 'guides' }));
        expect(rows()).toEqual(['The whole repository', 'contentAlready the space Product Docs', '(x) guides']);
        expect(screen.getByLabelText('Space name')).toHaveValue('guides');

        await userEvent.click(button('Connect and create'));
        await waitFor(() => expect(server.sent).toHaveLength(1));
        expect(server.sent[0]!.body).toEqual({
          app: 'knowledge',
          name: 'guides',
          mirror: { url: 'https://github.com/Bevel-Software/docs.git', branch: 'main', folder: 'guides', syncDirection: 'hexis' },
        });
      });

      it('lets a folder that is a space already be picked: one folder can feed more than one space', async () => {
        const server = spacesServer({ mayManage: true, repositories: ORGANISATION, contents, answer: () => json({ space: MIRROR }, 201) });
        renderDialog(server);
        await pickDocs();
        await userEvent.click(screen.getByRole('radio', { name: /^content/ }));
        await userEvent.click(button('Connect and create'));
        await waitFor(() => expect(server.sent).toHaveLength(1));
        expect((server.sent[0]!.body as { mirror: { folder: string } }).mirror.folder).toBe('content');
      });

      it('reads the folders again on another branch, and keeps the chosen folder only where that branch has it', async () => {
        const server = spacesServer({ mayManage: true, repositories: ORGANISATION, contents, answer: () => json({ space: MIRROR }, 201) });
        renderDialog(server);
        await pickDocs();
        await userEvent.click(screen.getByRole('radio', { name: /^content/ }));
        await userEvent.selectOptions(screen.getByLabelText('Branch'), 'release');

        await waitFor(() => expect(rows()).toEqual(['(x) The whole repository', 'guides', 'archive']));
        expect(server.read).toEqual(['Bevel-Software/docs@', 'Bevel-Software/docs@release']);
        expect(screen.getByLabelText('Branch')).toHaveValue('release');

        await userEvent.click(screen.getByRole('radio', { name: 'archive' }));
        await userEvent.click(button('Connect and create'));
        await waitFor(() => expect(server.sent).toHaveLength(1));
        expect((server.sent[0]!.body as { mirror: unknown }).mirror).toEqual({
          url: 'https://github.com/Bevel-Software/docs.git',
          branch: 'release',
          folder: 'archive',
          syncDirection: 'hexis',
        });
      });

      it('offers the one branch a repository is mirrored on already', async () => {
        const server = spacesServer({
          mayManage: true,
          repositories: ORGANISATION,
          contents: () => ({ ...DOCS_MAIN, branches: ['main'] }),
        });
        renderDialog(server);
        await pickDocs();
        expect(within(screen.getByLabelText('Branch')).getAllByRole('option').map((o) => o.textContent)).toEqual(['main']);
      });

      it('asks for the folder and the branch in text fields when the repository cannot be read, and says nothing alarming', async () => {
        const server = spacesServer({
          mayManage: true,
          repositories: ORGANISATION,
          contents: () => json({ error: 'That repository is not one of the connected organisation.', kind: 'repository-not-connected' }, 404),
          answer: () => json({ space: MIRROR }, 201),
        });
        renderDialog(server);
        await git();
        await userEvent.click(await screen.findByRole('button', { name: /Bevel-Software\/docs/ }));

        await userEvent.type(await screen.findByLabelText(/^Folder/), 'content');
        expect(screen.queryByRole('radiogroup')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(dialog()).not.toHaveTextContent(/not one of the connected|could not|failed/i);
        await userEvent.type(screen.getByLabelText('Branch'), 'release');
        await userEvent.click(button('Connect and create'));
        await waitFor(() => expect(server.sent).toHaveLength(1));
        expect((server.sent[0]!.body as { mirror: unknown }).mirror).toEqual({
          url: 'https://github.com/Bevel-Software/docs.git',
          branch: 'release',
          folder: 'content',
          syncDirection: 'hexis',
        });
      });
    });

    it('goes back to the list with "Change"', async () => {
      renderDialog(spacesServer({ mayManage: true, repositories: ORGANISATION }));
      await git();
      await userEvent.click(await screen.findByRole('button', { name: /Bevel-Software\/handbook/ }));
      await userEvent.click(button('Change'));
      expect(screen.getByRole('group', { name: 'Repositories' })).toBeInTheDocument();
      expect(dialog()).toHaveTextContent('Step 2 of 3');
    });
  });

  describe('a repository that is somewhere else', () => {
    it('asks for the address and a token when the person says so, and offers the way back', async () => {
      renderDialog(spacesServer({ mayManage: true, repositories: ORGANISATION }));
      await git();
      await userEvent.click(await screen.findByRole('button', { name: /The repository is somewhere else/ }));

      expect(screen.getByLabelText('Repository URL')).toBeInTheDocument();
      expect(screen.getByLabelText('Access token')).toHaveAttribute('type', 'password');
      expect(dialog()).toHaveTextContent('Stored encrypted. Never shown again, only replaced.');
      // An address is needed to go on.
      expect(button('Continue')).toBeDisabled();

      await userEvent.click(button('Pick from the connected GitHub organisation instead'));
      expect(screen.getByRole('group', { name: 'Repositories' })).toBeInTheDocument();
    });

    it.each([
      ['no organisation is connected', { connected: false, repositories: [] } as ConnectedRepositories],
      ['the server does not answer the list', undefined],
    ])('goes straight to the address and the token when %s', async (_case, repositories) => {
      renderDialog(spacesServer({ mayManage: true, repositories }));
      await git();
      expect(await screen.findByLabelText('Repository URL')).toBeInTheDocument();
      expect(dialog()).toHaveTextContent('Step 2 of 3');
      expect(screen.queryByRole('group', { name: 'Repositories' })).toBeNull();
      // There is no organisation to pick from.
      expect(within(dialog()).queryByRole('button', { name: /Pick from the connected/ })).toBeNull();
    });

    it('sends the address, the token and only what else was filled in', async () => {
      const server = spacesServer({ mayManage: true, answer: () => json({ space: MIRROR }, 201) });
      renderDialog(server);
      await git();
      await userEvent.type(await screen.findByLabelText('Repository URL'), 'https://gitlab.example.com/acme/notes.git');
      await userEvent.type(screen.getByLabelText('Access token'), 'token-1');
      await userEvent.click(button('Continue'));

      expect(dialog()).toHaveTextContent('Step 3 of 3');
      expect(dialog()).toHaveTextContent('gitlab.example.com/acme/notes');
      expect(screen.getByLabelText('Space name')).toHaveValue('notes');
      await userEvent.click(button('Connect and create'));

      await waitFor(() => expect(server.sent).toHaveLength(1));
      // Branch and folder were left empty: they are not sent, so the server picks its defaults.
      expect(server.sent[0]!.body).toEqual({
        app: 'knowledge',
        name: 'notes',
        mirror: { url: 'https://gitlab.example.com/acme/notes.git', token: 'token-1', syncDirection: 'hexis' },
      });
    });

    it("shows the server's refusal on the last step, and stays open", async () => {
      const refusal = 'The repository refused the access token.';
      const server = spacesServer({ mayManage: true, answer: () => json({ error: refusal, kind: 'mirror-refused' }, 400) });
      const { onClose } = renderDialog(server);
      await git();
      await userEvent.type(await screen.findByLabelText('Repository URL'), 'https://gitlab.example.com/acme/notes.git');
      await userEvent.click(button('Continue'));
      await userEvent.click(button('Connect and create'));
      expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
      expect(onClose).not.toHaveBeenCalled();
      expect(button('Connect and create')).toBeEnabled();
    });
  });
});
