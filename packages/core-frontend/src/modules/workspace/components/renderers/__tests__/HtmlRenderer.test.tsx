import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HostGrowsWithContentContext, RendererSurfaceContext, getFileRenderer, type RendererSurface } from '..';

// The server's answer on where a page's images may load from: no server is here to ask.
vi.mock('../../../services/workspace.api', async (original) => ({
  ...(await original<typeof import('../../../services/workspace.api')>()),
  fetchPageImageSources: async () => ['https://kb.test/api/agent/downloads/'],
}));

/** The renderer the module hands out for an `.html` page — the way the app and the embed get it. */
const HtmlRenderer = getFileRenderer('Pages/Board.html');

/** A surface outside the app, with only what the HTML view reads of it. */
function surface(extra: Partial<RendererSurface>): RendererSurface {
  return {
    kbDirName: 'knowledge-base',
    openLink: () => undefined,
    openWorkspacePath: () => undefined,
    openFilePage: () => undefined,
    openNodeId: () => undefined,
    canonicalUrlFor: () => null,
    rawUrl: (path) => `/raw/${path}`,
    rawFetch: async () => new Response(''),
    offersDownload: false,
    ...extra,
  };
}

function page(s: RendererSurface, content: string) {
  return (
    <MemoryRouter>
      <RendererSurfaceContext.Provider value={s}>
        <HtmlRenderer content={content} filePath="Pages/Board.html" onSave={async () => undefined} readOnly />
      </RendererSurfaceContext.Provider>
    </MemoryRouter>
  );
}

function mount(s: RendererSurface, content = '<h1>Board</h1>') {
  return render(page(s, content));
}

/** The frame once the preview is built. */
async function frameOf(container: HTMLElement): Promise<HTMLIFrameElement> {
  return waitFor(() => {
    const el = container.querySelector('iframe');
    if (!el) throw new Error('no frame yet');
    return el;
  });
}

const STORED = 'bevel.htmlFrame.height';

/** The handle under the frame. */
const handle = () => screen.getByRole('separator', { name: 'Resize the page' });

/** A drag of the handle by `dy`, as the pointer reports it. */
function drag(dy: number) {
  const el = handle();
  fireEvent.pointerDown(el, { button: 0, clientY: 100, pointerId: 1 });
  fireEvent.pointerMove(el, { clientY: 100 + dy, pointerId: 1 });
  fireEvent.pointerUp(el, { clientY: 100 + dy, pointerId: 1 });
}

describe('HtmlRenderer on a surface', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem(STORED);
  });

  it('gives its frame the standard height, as a content box, with a handle to resize it, where the host grows with the content', async () => {
    const { container } = mount(surface({ sizesToContent: true }));
    const iframe = await frameOf(container);
    expect(iframe.className).toContain('shrink-0');
    expect(iframe.className).not.toContain('flex-1');
    // The content box, so the page's viewport is exactly the height and the
    // border is not taken out of it.
    expect(iframe.style.height).toBe('480px');
    expect(iframe.style.boxSizing).toBe('content-box');
    expect(handle().getAttribute('aria-valuenow')).toBe('480');
    expect(handle().getAttribute('aria-valuemin')).toBe('160');
    expect(handle().getAttribute('aria-valuemax')).toBe('2400');
    // A finger on the handle is a resize, never a scroll of the page.
    expect(handle().style.touchAction).toBe('none');
  });

  it('gives its frame a height of its own where the app says its host grows with the content (a file opened in Skills and Tools)', async () => {
    const { container } = render(
      <HostGrowsWithContentContext.Provider value>{page(surface({}), '<h1>Board</h1>')}</HostGrowsWithContentContext.Provider>,
    );
    const iframe = await frameOf(container);
    // Never a flex-grown frame there: it would fall to the browser's 150px.
    expect(iframe.className).not.toContain('flex-1');
    expect(iframe.style.height).toBe('480px');
    expect(handle().getAttribute('aria-valuenow')).toBe('480');
  });

  it('gives a page first shown in a pane the height its reader last chose, once its host grows with the content (leaving full screen)', async () => {
    window.localStorage.setItem(STORED, '640');
    const shown = (grows: boolean) => (
      <HostGrowsWithContentContext.Provider value={grows}>{page(surface({}), '<h1>Board</h1>')}</HostGrowsWithContentContext.Provider>
    );
    const { container, rerender } = render(shown(false));
    const iframe = await frameOf(container);
    expect(iframe.className).toContain('flex-1');
    rerender(shown(true));
    await waitFor(() => expect(iframe.style.height).toBe('640px'));
  });

  it('the reader drags the handle to make the frame taller or shorter, and the choice is kept in this browser', async () => {
    const { container, unmount } = mount(surface({ sizesToContent: true }));
    const iframe = await frameOf(container);
    const el = handle();
    fireEvent.pointerDown(el, { button: 0, clientY: 100, pointerId: 1 });
    // While the drag lasts the frame takes no pointer, so the drag can cross it.
    fireEvent.pointerMove(el, { clientY: 160, pointerId: 1 });
    await waitFor(() => expect(iframe.style.height).toBe('540px'));
    expect(el.getAttribute('data-dragging')).toBe('true');
    expect(iframe.style.pointerEvents).toBe('none');
    fireEvent.pointerMove(el, { clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(el, { clientY: 220, pointerId: 1 });
    await waitFor(() => expect(iframe.style.height).toBe('600px'));
    expect(el.hasAttribute('data-dragging')).toBe(false);
    expect(iframe.style.pointerEvents).toBe('');
    expect(window.localStorage.getItem(STORED)).toBe('600');

    // Shorter, and never below the least: a page is still a page at 160.
    drag(-1000);
    await waitFor(() => expect(iframe.style.height).toBe('160px'));
    expect(window.localStorage.getItem(STORED)).toBe('160');
    // Taller, and never past the most: the range the handle announces.
    drag(10_000);
    await waitFor(() => expect(iframe.style.height).toBe('2400px'));
    expect(handle().getAttribute('aria-valuenow')).toBe('2400');
    drag(-1000);
    await waitFor(() => expect(iframe.style.height).toBe('1400px'));

    // The next frame in this browser starts where this one was left.
    unmount();
    const again = mount(surface({ sizesToContent: true }));
    expect((await frameOf(again.container)).style.height).toBe('1400px');

    // A stored height outside the range is not believed.
    again.unmount();
    window.localStorage.setItem(STORED, '99999');
    const standard = mount(surface({ sizesToContent: true }));
    expect((await frameOf(standard.container)).style.height).toBe('480px');
  });

  it('a preview rebuilt mid-drag ends the drag where it is: nothing left dragging, the height kept', async () => {
    const s = surface({ sizesToContent: true });
    const { container, rerender } = mount(s, '<h1>Board</h1>');
    const iframe = await frameOf(container);
    const el = handle();
    fireEvent.pointerDown(el, { button: 0, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(el, { clientY: 200, pointerId: 1 });
    await waitFor(() => expect(iframe.style.height).toBe('580px'));
    expect(el.getAttribute('data-dragging')).toBe('true');

    // The page changes under the reader's finger: the handle is re-attached
    // for the new preview, and the drag it was in the middle of is settled.
    rerender(page(s, '<h1>Board</h1><p>rebuilt</p>'));
    await waitFor(() => expect(handle().hasAttribute('data-dragging')).toBe(false));
    const frame = container.querySelector('iframe')!;
    await waitFor(() => expect(frame.style.pointerEvents).toBe(''));
    expect(frame.style.height).toBe('580px');
    expect(handle().getAttribute('aria-valuenow')).toBe('580');
    expect(window.localStorage.getItem(STORED)).toBe('580');
  });

  it('a second pointer mid-drag does not take the drag over', async () => {
    const { container } = mount(surface({ sizesToContent: true }));
    const iframe = await frameOf(container);
    const el = handle();
    fireEvent.pointerDown(el, { button: 0, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(el, { clientY: 150, pointerId: 1 });
    await waitFor(() => expect(iframe.style.height).toBe('530px'));
    // A second finger lands: ignored, so the first keeps moving the frame
    // and is the one that ends the drag.
    fireEvent.pointerDown(el, { button: 0, clientY: 400, pointerId: 2 });
    fireEvent.pointerMove(el, { clientY: 900, pointerId: 2 });
    fireEvent.pointerMove(el, { clientY: 200, pointerId: 1 });
    await waitFor(() => expect(iframe.style.height).toBe('580px'));
    fireEvent.pointerUp(el, { clientY: 900, pointerId: 2 });
    expect(el.getAttribute('data-dragging')).toBe('true');
    fireEvent.pointerUp(el, { clientY: 200, pointerId: 1 });
    await waitFor(() => expect(el.hasAttribute('data-dragging')).toBe(false));
    expect(window.localStorage.getItem(STORED)).toBe('580');
  });

  it('the arrow keys nudge the frame by a step, and a drag that is not the main button is ignored', async () => {
    const { container } = mount(surface({ sizesToContent: true }));
    const iframe = await frameOf(container);
    fireEvent.keyDown(handle(), { key: 'ArrowDown' });
    await waitFor(() => expect(iframe.style.height).toBe('504px'));
    fireEvent.keyDown(handle(), { key: 'ArrowUp' });
    fireEvent.keyDown(handle(), { key: 'ArrowUp' });
    await waitFor(() => expect(iframe.style.height).toBe('456px'));
    fireEvent.keyDown(handle(), { key: 'Enter' });
    expect(iframe.style.height).toBe('456px');

    const el = handle();
    fireEvent.pointerDown(el, { button: 2, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(el, { clientY: 300, pointerId: 2 });
    fireEvent.pointerUp(el, { clientY: 300, pointerId: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(iframe.style.height).toBe('456px');
  });

  it('keeps filling its pane, with no handle, where the host gives it one', async () => {
    const { container } = mount(surface({}));
    const iframe = await frameOf(container);
    expect(iframe.className).toContain('flex-1');
    expect(iframe.style.height).toBe('');
    expect(screen.queryByRole('separator')).toBeNull();
  });
});
