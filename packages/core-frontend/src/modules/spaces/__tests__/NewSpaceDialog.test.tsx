import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mockAuthFetch = vi.fn();
vi.mock('../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

import { NewSpaceDialog } from '../components/NewSpaceDialog';
import type { SpaceApp } from '..';
import { KEPT_BY_HEXIS, MIRROR, json, spacesServer } from './space-fixtures';
import { SpacesHarness } from './SpacesHarness';

/**
 * Making a space. The server judges everything, so what is worth holding
 * here is that the dialog sends exactly the request the server reads, for
 * both kinds of space, and that a refusal is shown in the server's words.
 */
function renderDialog(server: ReturnType<typeof spacesServer>, app: SpaceApp = 'knowledge') {
  mockAuthFetch.mockImplementation(server.fetch);
  const onCreated = vi.fn();
  const onClose = vi.fn();
  render(
    <SpacesHarness>
      <NewSpaceDialog app={app} onCreated={onCreated} onClose={onClose} />
    </SpacesHarness>,
  );
  return { onCreated, onClose };
}

const submit = () => screen.getByRole('button', { name: /Create space|Connect and create/ });

describe('NewSpaceDialog', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('makes a space kept by Hexis from a name alone', async () => {
    const server = spacesServer({ mayManage: true, answer: () => json({ space: KEPT_BY_HEXIS }, 201) });
    const { onCreated, onClose } = renderDialog(server);

    expect(screen.getByRole('radio', { name: /Kept by Hexis/ })).toBeChecked();
    // Nothing more to fill in: no repository fields are on screen.
    expect(screen.queryByLabelText('Repository address')).toBeNull();
    expect(submit()).toBeDisabled();

    await userEvent.type(screen.getByLabelText('Name'), '  Sales Playbook ');
    await userEvent.click(submit());

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(KEPT_BY_HEXIS));
    expect(onClose).toHaveBeenCalled();
    expect(server.sent).toEqual([
      { method: 'POST', url: '/api/spaces', body: { app: 'knowledge', name: 'Sales Playbook' } },
    ]);
  });

  it('adds the space to the app it was opened from', async () => {
    const server = spacesServer({ mayManage: true, answer: () => json({ space: KEPT_BY_HEXIS }, 201) });
    renderDialog(server, 'skills');
    expect(screen.getByText('Skills & Tools')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Name'), 'Engineering');
    await userEvent.click(submit());
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0]!.body).toEqual({ app: 'skills', name: 'Engineering' });
  });

  it('mirrors a repository with only what was filled in, and the defaults said out loud', async () => {
    const server = spacesServer({ mayManage: true, answer: () => json({ space: MIRROR }, 201) });
    renderDialog(server);

    await userEvent.type(screen.getByLabelText('Name'), 'Product Docs');
    await userEvent.click(screen.getByRole('radio', { name: /Mirror a git repository/ }));
    // A mirror needs its address before it can be made.
    expect(submit()).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Repository address'), 'https://github.com/example-org/docs.git');
    await userEvent.type(screen.getByLabelText('Access token'), 'token-1');
    await userEvent.click(submit());

    await waitFor(() => expect(server.sent).toHaveLength(1));
    // Branch and folder were left empty: they are not sent, so the server picks its defaults.
    expect(server.sent[0]).toEqual({
      method: 'POST',
      url: '/api/spaces',
      body: {
        app: 'knowledge',
        name: 'Product Docs',
        mirror: {
          url: 'https://github.com/example-org/docs.git',
          token: 'token-1',
          syncDirection: 'hexis',
          crMirror: null,
        },
      },
    });
  });

  it('sends the branch, the folder and the sync choices of a mirror', async () => {
    const server = spacesServer({ mayManage: true, answer: () => json({ space: MIRROR }, 201) });
    renderDialog(server);

    await userEvent.type(screen.getByLabelText('Name'), 'Product Docs');
    await userEvent.click(screen.getByRole('radio', { name: /Mirror a git repository/ }));
    await userEvent.type(screen.getByLabelText('Repository address'), 'https://gitlab.example.com/org/docs.git');
    await userEvent.type(screen.getByLabelText('Access token'), 'token-2');
    await userEvent.type(screen.getByLabelText('Branch (optional)'), 'release');
    await userEvent.type(screen.getByLabelText('Folder (optional)'), 'content');
    await userEvent.selectOptions(screen.getByLabelText('Sync direction'), 'both');
    await userEvent.selectOptions(screen.getByLabelText('Change requests'), 'gitlab');
    await userEvent.click(submit());

    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0]!.body).toEqual({
      app: 'knowledge',
      name: 'Product Docs',
      mirror: {
        url: 'https://gitlab.example.com/org/docs.git',
        token: 'token-2',
        branch: 'release',
        folder: 'content',
        syncDirection: 'both',
        crMirror: 'gitlab',
      },
    });
  });

  it("shows the server's refusal as it wrote it, and stays open", async () => {
    const refusal = 'A space named "Sales Playbook" already exists.';
    const server = spacesServer({
      mayManage: true,
      answer: () => json({ error: refusal, kind: 'space-name-taken' }, 409),
    });
    const { onCreated, onClose } = renderDialog(server);

    await userEvent.type(screen.getByLabelText('Name'), 'Sales Playbook');
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });

    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // The person can correct the name and try again.
    expect(submit()).toBeEnabled();
  });
});
