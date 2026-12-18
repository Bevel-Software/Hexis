import { beforeEach, describe, it, expect } from 'vitest';
import { render, screen, waitForElementToBeRemoved } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { MobileChatLayout } from '../MobileChatLayout';
import { useLayout } from '../../state/layout.context';
import {
  SIDEBAR_DOM_ID,
  SIDEBAR_DRAWER_MAX_WIDTH,
  SIDEBAR_DRAWER_WIDTH,
} from '../SidebarFrame';
import { setSidebarCollapsed, setSidebarNarrow } from '../../state/sidebar';

/**
 * Cross the narrow breakpoint. happy-dom answers `matchMedia` out of
 * `innerWidth`, so moving the viewport is how a test reaches the drawer
 * layout — there is no CSS engine here to do it for us.
 */
function setViewportWidth(width: number): void {
  const testWindow = window as typeof window & {
    happyDOM: { setInnerWidth(value: number): void };
  };
  testWindow.happyDOM.setInnerWidth(width);
}

/**
 * A stand-in toolbar. It reaches the explorer through the layout CONTEXT
 * rather than a prop, which is the wiring under test: the real toolbar renders
 * outside this layout and can only drive it through the reported controller.
 */
function HeaderToggle() {
  const { toggleExplorer, canToggleChat } = useLayout();
  return (
    <div>
      <button type="button" onClick={toggleExplorer}>
        open-explorer
      </button>
      <span data-testid="can-toggle-chat">{String(canToggleChat)}</span>
    </div>
  );
}

/**
 * Mount the layout at a route, with a distinct marker in each of the three
 * panes so an assertion can tell which one is actually showing.
 */
function renderLayout(initialPath: string) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <MobileChatLayout
        header={<HeaderToggle />}
        explorer={<div>FILE_EXPLORER</div>}
        viewer={<div>FILE_VIEWER</div>}
        chat={<div>CHAT_PANEL</div>}
      />
      <Address />
    </MemoryRouter>,
  );
}

function Address() {
  const { pathname, search } = useLocation();
  return <div aria-label="address">{`${pathname}${search}`}</div>;
}

describe('MobileChatLayout', () => {
  beforeEach(() => {
    setViewportWidth(375);
    // Module state: clear the breakpoint the previous test settled on so this
    // mount reads as a fresh crossing into narrow rather than a no-op.
    setSidebarNarrow(false);
    setSidebarCollapsed(false);
  });

  it('always renders the chat slot and hides the explorer until opened', () => {
    renderLayout('/');
    expect(screen.getByText('CHAT_PANEL')).toBeInTheDocument();
    expect(document.getElementById(SIDEBAR_DOM_ID)).toHaveAttribute('inert');
  });

  it('exposes canToggleChat=false because chat is pinned full-screen', () => {
    renderLayout('/');
    expect(screen.getByTestId('can-toggle-chat').textContent).toBe('false');
  });

  it('mounts the explorer drawer when the hamburger toggles it open', async () => {
    const user = userEvent.setup();
    renderLayout('/');
    await user.click(screen.getByRole('button', { name: 'open-explorer' }));
    const drawer = screen.getByRole('dialog', { name: 'File explorer' });
    expect(drawer.style.width).toBe(SIDEBAR_DRAWER_WIDTH);
    expect(drawer.style.maxWidth).toBe(SIDEBAR_DRAWER_MAX_WIDTH);
    expect(screen.getByText('FILE_EXPLORER')).toBeInTheDocument();
  });

  it('does not render the viewer slot at the root of a space, where the address names no file', () => {
    renderLayout('/knowledge/KnowledgeBase?draft=ali%2Ffix');
    expect(screen.queryByText('FILE_VIEWER')).toBeNull();
  });

  it('does not render the viewer slot at an address that names no space', () => {
    renderLayout('/knowledge/Gone/foo/bar.md');
    expect(screen.queryByText('FILE_VIEWER')).toBeNull();
  });

  it('renders the viewer slot in the sheet when the URL points at a file', () => {
    renderLayout('/knowledge/KnowledgeBase/foo/bar.md');
    expect(screen.getByText('FILE_VIEWER')).toBeInTheDocument();
  });

  it('unmounts the viewer when the close button is pressed (post-transition)', async () => {
    const user = userEvent.setup();
    renderLayout('/knowledge/KnowledgeBase/foo/bar.md?draft=ali%2Ffix');
    expect(screen.getByText('FILE_VIEWER')).toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: /file preview/i });

    await user.click(screen.getByRole('button', { name: /close file/i }));
    // Closing leaves the file and nothing else: the same space, the same draft.
    expect(screen.getByLabelText('address').textContent).toBe('/knowledge/KnowledgeBase?draft=ali%2Ffix');

    // SlideOverlay defers unmount until after the exit transition (~220ms).
    // FILE_VIEWER text disappears synchronously because the parent conditionally
    // renders the children, so target the dialog element itself — its removal
    // is what actually exercises SlideOverlay's deferred-unmount path.
    await waitForElementToBeRemoved(dialog);
    expect(screen.queryByText('FILE_VIEWER')).toBeNull();
  });
});
