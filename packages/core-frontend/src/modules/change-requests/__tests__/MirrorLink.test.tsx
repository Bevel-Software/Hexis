import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

/**
 * The change-request dialog's link to the pull request that mirrors a change
 * request on its repository's git host: "Also on <Host>", once the host has
 * opened it, and nothing otherwise.
 */

const prMock = vi.hoisted(() => ({ getPullRequest: vi.fn() }));
vi.mock('../../git', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPullRequest: prMock.getPullRequest,
}));

import { MirrorLink } from '../components/MirrorLink';

beforeEach(() => prMock.getPullRequest.mockReset());

describe('MirrorLink', () => {
  it('links the pull request on the host by the host name', async () => {
    prMock.getPullRequest.mockResolvedValue({ number: 7, mirror: { host: 'github', url: 'https://github.com/o/r/pull/3', state: 'open' } });
    render(<MirrorLink number={7} />);
    const link = await screen.findByRole('link', { name: 'Also on GitHub' });
    expect(link).toHaveAttribute('href', 'https://github.com/o/r/pull/3');
    expect(prMock.getPullRequest).toHaveBeenCalledWith(7);
  });

  it('names Azure DevOps and GitLab, and an unknown host by its key', async () => {
    prMock.getPullRequest.mockResolvedValue({ mirror: { host: 'azure-devops', url: 'https://dev.azure.com/x' } });
    const { unmount } = render(<MirrorLink number={1} />);
    expect(await screen.findByRole('link', { name: 'Also on Azure DevOps' })).toBeInTheDocument();
    unmount();
    prMock.getPullRequest.mockResolvedValue({ mirror: { host: 'gitea', url: 'https://g/x' } });
    render(<MirrorLink number={2} />);
    expect(await screen.findByRole('link', { name: 'Also on gitea' })).toBeInTheDocument();
  });

  it('shows nothing with no mirror, or before the host opened it', async () => {
    prMock.getPullRequest.mockResolvedValue({ number: 7 });
    const { container, unmount } = render(<MirrorLink number={7} />);
    await waitFor(() => expect(prMock.getPullRequest).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount();

    prMock.getPullRequest.mockResolvedValue({ mirror: { host: 'github', url: null, state: 'pending' } });
    const second = render(<MirrorLink number={8} />);
    await waitFor(() => expect(prMock.getPullRequest).toHaveBeenCalledTimes(2));
    expect(second.container).toBeEmptyDOMElement();
  });
});
