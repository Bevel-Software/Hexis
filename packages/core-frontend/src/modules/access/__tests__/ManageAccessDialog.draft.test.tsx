import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import type { AccessResponse } from '../api';

const api = vi.hoisted(() => ({
  fetchFileAccess: vi.fn(),
  grantAccess: vi.fn(),
  revokeAccess: vi.fn(),
  suggestPrincipals: vi.fn(),
}));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, ...api };
});
const DRAFT_WS = encodeURIComponent('suggestions/me/knowledge');
vi.mock('../../workspace/state/workspace.context', () => ({
  useWorkspace: () => ({ workspaceId: DRAFT_WS, kbDirName: 'knowledge-base' }),
}));
vi.mock('../../auth/state/auth.context', () => ({
  useAuth: () => ({ user: { email: 'me@x.com', name: 'Me' } }),
}));

import { ManageAccessDialog } from '../components/ManageAccessDialog';
import { GitApiError } from '../../git/services/git.api';

/**
 * The sheet opened on a draft. Access is the same on every branch and a
 * change applies at once, so the sheet works as it does on the main branch:
 * it reads and changes the live rules, and says nothing about the change
 * request. An item that exists only in the draft has no rules yet: the
 * server refuses the change with `publish-first`, and the sheet shows the
 * server's sentence in place of the add row.
 */

const ENTRY: FileTreeEntry = {
  name: 'New.md',
  relativePath: 'knowledge-base/Sales/New.md',
  type: 'file',
} as unknown as FileTreeEntry;
const A = { name: 'Alice', email: 'alice@x.com' };
const PUBLISH_FIRST = 'Access is set on published content. Publish this first, then change its access.';

/** Alice, granted `write` directly on the file. */
const VIEW = {
  canRead: true,
  canWrite: true,
  canDownload: false,
  canOwner: false,
  eligible: { roles: [], users: [A] },
  readers: { restricted: true, roles: [], users: [A] },
  owners: { roles: [], users: [] },
  downloaders: { roles: [], users: [] },
  sources: { 'u:alice@x.com': { read: [{ kind: 'direct' }], write: [{ kind: 'direct' }] } },
} as AccessResponse;

async function checkDownloadOnAlice(user: ReturnType<typeof userEvent.setup>) {
  const triggers = await screen.findAllByRole('button', { name: /^can edit$/i });
  await user.click(triggers[triggers.length - 1]);
  await user.click(await screen.findByRole('button', { name: /^can download$/i }));
}

describe('ManageAccessDialog on a draft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.suggestPrincipals.mockResolvedValue({ roles: [], groups: [], people: [], peopleWithheld: false });
    api.fetchFileAccess.mockResolvedValue(VIEW);
    api.grantAccess.mockResolvedValue(VIEW);
    api.revokeAccess.mockResolvedValue(VIEW);
  });

  it('reads and grants as on the main branch, with no word about a change request', async () => {
    const user = userEvent.setup();
    render(<ManageAccessDialog entry={ENTRY} onClose={() => {}} />);
    await waitFor(() => expect(api.fetchFileAccess).toHaveBeenCalledWith(DRAFT_WS, 'Sales/New.md', 'file'));
    expect(screen.queryByText(/change request/i)).toBeNull();
    expect(screen.queryByText(/when the request is published/i)).toBeNull();

    await checkDownloadOnAlice(user);
    await waitFor(() => expect(api.grantAccess).toHaveBeenCalledTimes(1));
    expect(api.grantAccess).toHaveBeenCalledWith(
      DRAFT_WS,
      expect.objectContaining({ path: ENTRY.relativePath, kind: 'file', verb: 'download' }),
    );
  });

  it("an item only in the draft: shows the server's sentence and offers no add row", async () => {
    const user = userEvent.setup();
    api.grantAccess.mockRejectedValue(new GitApiError(409, PUBLISH_FIRST, { error: PUBLISH_FIRST, kind: 'publish-first' }));
    render(<ManageAccessDialog entry={ENTRY} onClose={() => {}} />);
    expect(await screen.findByPlaceholderText(/Add people, groups, roles or plugins/)).toBeInTheDocument();

    await checkDownloadOnAlice(user);
    expect(await screen.findByText(PUBLISH_FIRST)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Add people, groups, roles or plugins/)).toBeNull();
    // Not said as a passing error as well.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('surfaces any other refusal as it comes, never a silent success', async () => {
    const user = userEvent.setup();
    api.grantAccess.mockRejectedValue(
      new GitApiError(403, 'You need write access to Sales/New.md to change who can access it.', {}),
    );
    render(<ManageAccessDialog entry={ENTRY} onClose={() => {}} />);
    await checkDownloadOnAlice(user);
    expect(await screen.findByText(/You need write access to Sales\/New\.md/i)).toBeInTheDocument();
    expect(screen.queryByText(PUBLISH_FIRST)).toBeNull();
  });
});
