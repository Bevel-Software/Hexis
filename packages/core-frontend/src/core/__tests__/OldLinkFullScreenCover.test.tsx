import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { ShellRoutes } from '../CoreAppShell';
import { FullScreenCover } from '../../modules/workspace/components/FullScreenView';
import { nodeRoutes } from '../../__tests__/node-ids';

/**
 * A link by id from before spaces, opened filling the window
 * (`/workspace/<branch>/<id>?fullscreen=1`), stays covered while it leaves for
 * the file's address.
 *
 * `Navigate` draws nothing and goes after the paint. The redirect used to
 * drop its cover the moment the id was known, so the toolbar showed alone
 * for a frame before the file's own cover came up: seen in a real browser,
 * about 27 ms. A unit test cannot see between two paints, so here `Navigate`
 * is held still: what is drawn beside it is what that frame shows.
 */
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  Navigate: ({ to }: { to: string }) => <div data-testid="leaving">{to}</div>,
}));

const apiMock = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  authFetch: apiMock.authFetch,
}));

function open(address: string) {
  apiMock.authFetch.mockImplementation(
    nodeRoutes({ [DEFAULT_BRANCH]: { 'old-dashboard': 'knowledge-base/KnowledgeBase/Dashboards/Roadmap.html' } }).authFetch,
  );
  return render(
    <MemoryRouter initialEntries={[address]}>
      <FullScreenCover>
        <ShellRoutes apps={[]} />
      </FullScreenCover>
    </MemoryRouter>,
  );
}

describe('a full-screen link by id from before spaces, at the moment it leaves', () => {
  it('is still covered', async () => {
    open('/workspace/main/old-dashboard?fullscreen=1');
    expect((await screen.findByTestId('leaving')).textContent).toBe('/knowledge/KnowledgeBase/old-dashboard?fullscreen=1');
    expect(document.querySelector('[data-full-screen-loading]')).toHaveTextContent(/^Loading…$/);
  });

  // A link by path has no id to ask: it leaves at once, through the same frame.
  it('is still covered when the link names its file by path', async () => {
    open('/workspace/main/knowledge-base/KnowledgeBase/Dashboards/Roadmap.html?fullscreen=1');
    expect((await screen.findByTestId('leaving')).textContent).toBe(
      '/knowledge/KnowledgeBase/Dashboards/Roadmap.html?fullscreen=1',
    );
    expect(document.querySelector('[data-full-screen-loading]')).toHaveTextContent(/^Loading…$/);
  });

  it('draws no cover for a link that does not ask for the view', async () => {
    open('/workspace/main/old-dashboard');
    expect((await screen.findByTestId('leaving')).textContent).toBe('/knowledge/KnowledgeBase/old-dashboard');
    expect(document.querySelector('[data-full-screen-loading]')).toBeNull();
  });
});
