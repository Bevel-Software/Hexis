import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type Location } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { ConfirmProvider } from '../../shared/components';
import { UnsavedNavigationProvider } from '../unsaved-navigation';
import { useUnsavedNavigationGuardSetter } from '../unsaved-navigation-context';

/**
 * The route-hold contract, driven the way the shell drives it: the provider
 * wraps the routed tree, the tree renders `<Routes location={routeLocation}>`,
 * a dirty editor registers a guard, and every navigation is asked or passed.
 *
 * The dirty editor here is the smallest honest client of the guard API, with
 * the register/clear lifecycle the app's editors run, through the real
 * provider and the real confirm dialog. What is under test is the PROVIDER:
 * that a held tree keeps rendering the old page with its draft alive (a
 * remount there would empty the draft input, so the hold must never remount),
 * that the browser-style back/forward steps ask like clicks do, that a second
 * navigation while a question is open does not stack dialogs, and that two
 * app instances never share a guard.
 */
afterEach(cleanup);

function Page({ name, withEditor }: { name: string; withEditor?: boolean }) {
  return (
    <div data-testid={`page-${name}`}>
      <p>{name}</p>
      {withEditor && <DirtyEditor name={name} />}
      <NavButtons />
    </div>
  );
}

function NavButtons() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate('/b')}>to-b</button>
      <button onClick={() => navigate('/c')}>to-c</button>
      <button onClick={() => navigate(-1)}>history-back</button>
      <button onClick={() => navigate(1)}>history-forward</button>
      {/* A same-place navigation: the address does not change, only the
          entry's state, the shape a tab strip re-render can produce. */}
      <button onClick={() => navigate('/a', { state: { rerender: true } })}>same-place</button>
      {/* A hash-only step: what an in-page anchor click produces. */}
      <button onClick={() => navigate('/a#docs')}>hash-step</button>
    </>
  );
}

function DirtyEditor({ name }: { name: string }) {
  const setGuard = useUnsavedNavigationGuardSetter();
  const [text, setText] = useState('');
  useEffect(() => {
    setGuard(text.length > 0 ? { describe: () => name } : null);
    return () => setGuard(null);
  }, [text, name, setGuard]);
  return <input aria-label={`draft-${name}`} value={text} onChange={(e) => setText(e.target.value)} />;
}

/** A page whose editor's presence is a toggle, for the unmount-cleanup case. */
function RemovableEditorPage() {
  const [shown, setShown] = useState(true);
  return (
    <div data-testid="page-a">
      <p>a</p>
      {shown && <DirtyEditor name="a" />}
      <button onClick={() => setShown(false)}>close-editor</button>
      <NavButtons />
    </div>
  );
}

function tree(routes: React.ReactNode) {
  // The same shape the app shell renders: the provider's route location feeds
  // <Routes> directly, and a probe span reads out the pathname under test.
  // The address probe sits OUTSIDE <Routes>, so it reads the router's live
  // location, the one the decline's homing navigation moves.
  return (routeLocation: Location) => (
    <>
      <span data-testid="route-location">{routeLocation.pathname}</span>
      <span data-testid="route-tail">
        {routeLocation.hash} {routeLocation.state ? JSON.stringify(routeLocation.state) : ''}
      </span>
      <LiveAddress />
      <Routes location={routeLocation}>{routes}</Routes>
    </>
  );
}

/** The live router address: the URL as the browser (or memory history) holds
    it, held route or not. The decline's restore lands HERE, not on the held
    route the provider renders. */
function LiveAddress() {
  const location = useLocation();
  return (
    <span data-testid="live-address">{`${location.pathname}?${location.search}#${location.hash}`}</span>
  );
}

function mountApp({ initialIndex }: { initialIndex?: number } = {}) {
  return render(
    <MemoryRouter
      initialEntries={initialIndex !== undefined ? ['/home', '/a'] : ['/a']}
      initialIndex={initialIndex}
    >
      <ConfirmProvider>
        <UnsavedNavigationProvider>
          {tree(
            <>
              <Route path="/home" element={<Page name="home" />} />
              <Route path="/a" element={<Page name="a" withEditor />} />
              <Route path="/b" element={<Page name="b" />} />
              <Route path="/c" element={<Page name="c" />} />
            </>,
          )}
        </UnsavedNavigationProvider>
      </ConfirmProvider>
    </MemoryRouter>,
  );
}

async function makeDirty(name = 'a') {
  fireEvent.change(screen.getByLabelText(`draft-${name}`), { target: { value: 'typed words' } });
  // The guard registers in an effect after the state lands.
  await screen.findByTestId(`page-${name}`);
}

/** The question's message line (the "Leave anyway" BUTTON shares the words). */
function question() {
  return screen.getByText(/are not saved\. Leave anyway\?/);
}

describe('UnsavedNavigationProvider', () => {
  it('lets a clean page navigate without asking, tracking the live location', async () => {
    mountApp();
    expect(screen.getByTestId('route-location').textContent).toBe('/a');
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));
    expect(await screen.findByTestId('page-b')).toBeInTheDocument();
    expect(screen.getByTestId('route-location').textContent).toBe('/b');
    expect(question.bind(null)).toThrow();
  });

  it('holds the old page and asks when a dirty editor is registered; declining keeps the draft', async () => {
    mountApp();
    await makeDirty();
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));

    // The question is up, the OLD page is still the one rendered, and the
    // route location says so. The draft input still holding its value is the
    // no-remount proof: a remount here resets it to ''.
    expect(await question()).toBeInTheDocument();
    expect(screen.getByTestId('page-a')).toBeInTheDocument();
    expect(screen.queryByTestId('page-b')).toBeNull();
    expect(screen.getByTestId('route-location').textContent).toBe('/a');
    expect(screen.getByLabelText('draft-a')).toHaveValue('typed words');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Staying: the address comes back to the held page, the editor and its
    // typed text are exactly as they were, and nothing is held anymore.
    expect(screen.getByTestId('page-a')).toBeInTheDocument();
    expect(screen.getByLabelText('draft-a')).toHaveValue('typed words');
    await waitForLiveAddress('/a?#');

    // Regression (a real-browser catch): the router's location update and the
    // answer's state updates are not one batch in a running app, so a render
    // between them used to see the question cleared while the address still
    // said the target, and asked again for the very navigation just declined.
    // After declining, the question must stay closed across the settling
    // renders: one decline, one question, never two.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText(/are not saved\. Leave anyway\?/)).toBeNull();
    expect(screen.getByTestId('page-a')).toBeInTheDocument();
    expect(screen.getByTestId('route-location').textContent).toBe('/a');
  });

  it('lets the person through on "Leave anyway", draft discarded with the page', async () => {
    mountApp();
    await makeDirty();
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }));
    expect(await screen.findByTestId('page-b')).toBeInTheDocument();
    expect(screen.queryByTestId('page-a')).toBeNull();
    expect(screen.getByTestId('route-location').textContent).toBe('/b');
  });

  it('asks for browser-style back and forward steps too', async () => {
    mountApp({ initialIndex: 1 });
    expect(screen.getByTestId('page-a')).toBeInTheDocument();
    await makeDirty();

    // Back: the history delta is a navigation like any other.
    fireEvent.click(screen.getByRole('button', { name: 'history-back' }));
    expect(await question()).toBeInTheDocument();
    expect(screen.getByTestId('page-a')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Leave anyway' }));
    expect(await screen.findByTestId('page-home')).toBeInTheDocument();
    expect(screen.getByTestId('route-location').textContent).toBe('/home');

    // Forward lands on /a again, clean now because the draft went with the
    // accepted leave, so the step passes without asking. Dirty again, and
    // the next history step asks exactly like a click would.
    fireEvent.click(screen.getByRole('button', { name: 'history-forward' }));
    expect(await screen.findByTestId('page-a')).toBeInTheDocument();
    await makeDirty();
    fireEvent.click(screen.getByRole('button', { name: 'history-back' }));
    expect(await question()).toBeInTheDocument();
    expect(screen.getByTestId('page-a')).toBeInTheDocument();
    expect(screen.getByLabelText('draft-a')).toHaveValue('typed words');
  });

  it('asks once for a navigation repeated while the question is open, and accepting lands on the newest target', async () => {
    mountApp();
    await makeDirty();
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));
    expect(await question()).toBeInTheDocument();
    // The second navigation arrives while the first question is still open:
    // the old page is still rendered, so its own button drives it.
    fireEvent.click(screen.getByRole('button', { name: 'to-c' }));

    // Still exactly one dialog, and still only the held page.
    expect(screen.getAllByText(/are not saved\. Leave anyway\?/)).toHaveLength(1);
    expect(screen.queryByTestId('page-c')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Leave anyway' }));
    // Whatever the address says NOW goes through: the newest target.
    expect(await screen.findByTestId('page-c')).toBeInTheDocument();
    // No queued duplicate asks again once the first answer went through.
    expect(screen.queryByText(/are not saved\. Leave anyway\?/)).toBeNull();
  });

  it('never asks for a same-place navigation', async () => {
    mountApp();
    await makeDirty();
    fireEvent.click(screen.getByRole('button', { name: 'same-place' }));
    expect(screen.queryByText(/are not saved/)).toBeNull();
    expect(screen.getByTestId('page-a')).toBeInTheDocument();
    expect(screen.getByLabelText('draft-a')).toBeInTheDocument();
  });

  it('stops asking once the editor settled, and after the editor unmounted', async () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/a']}>
        <ConfirmProvider>
          <UnsavedNavigationProvider>
            {tree(
              <>
                <Route path="/a" element={<RemovableEditorPage />} />
                <Route path="/b" element={<Page name="b" />} />
              </>,
            )}
          </UnsavedNavigationProvider>
        </ConfirmProvider>
      </MemoryRouter>,
    );
    await makeDirty();

    // The draft settles (saved) without any navigation: the guard clears.
    fireEvent.change(screen.getByLabelText('draft-a'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));
    expect(await screen.findByTestId('page-b')).toBeInTheDocument();
    expect(screen.queryByText(/are not saved/)).toBeNull();

    // A fresh instance: dirty again, then the editor unmounts without a
    // navigation. Whatever it registered goes with it.
    unmount();
    cleanup();
    render(
      <MemoryRouter initialEntries={['/a']}>
        <ConfirmProvider>
          <UnsavedNavigationProvider>
            {tree(
              <>
                <Route path="/a" element={<RemovableEditorPage />} />
                <Route path="/b" element={<Page name="b" />} />
              </>,
            )}
          </UnsavedNavigationProvider>
        </ConfirmProvider>
      </MemoryRouter>,
    );
    await screen.findByTestId('page-a');
    fireEvent.change(screen.getByLabelText('draft-a'), { target: { value: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'close-editor' }));
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));
    expect(await screen.findByTestId('page-b')).toBeInTheDocument();
    expect(screen.queryByText(/are not saved/)).toBeNull();
  });

  it('restores the real history entry after a declined back step', async () => {
    mountApp({ initialIndex: 1 });
    await makeDirty();
    fireEvent.click(screen.getByRole('button', { name: 'history-back' }));
    expect(await question()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitForLiveAddress('/a?#');
    await new Promise((resolve) => setTimeout(resolve, 30));

    // The declined step must not have rewritten history: back again reaches
    // /home, the page that was behind the editor. Replacing the entry the
    // popstate landed on would erase it for good.
    fireEvent.click(screen.getByRole('button', { name: 'history-back' }));
    expect(await question()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Leave anyway' }));
    expect(await screen.findByTestId('page-home')).toBeInTheDocument();
  });

  it('refreshes the held baseline on a same-place navigation and never asks for a hash-only step', async () => {
    mountApp();
    await makeDirty();
    // A same-place navigation (new entry state) while no question is open:
    // the held baseline must follow it, so a later decline restores the
    // newest state and not a stale one.
    fireEvent.click(screen.getByRole('button', { name: 'same-place' }));
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));
    expect(await question()).toBeInTheDocument();
    expect(screen.getByTestId('route-tail').textContent).toContain('rerender');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitForLiveAddress('/a?#');

    // A hash-only step (an in-page anchor) is the same page: it never asks,
    // the address adopts the fragment, and the draft survives. The click
    // waits for the declined navigation's address to be back first: a hash
    // step fired mid-restore would race the restoration, not the guard.
    fireEvent.click(screen.getByRole('button', { name: 'hash-step' }));
    expect(screen.queryByText(/are not saved/)).toBeNull();
    await waitFor(() => expect(screen.getByTestId('route-tail').textContent).toContain('#docs'));
    expect(screen.getByTestId('page-a')).toBeInTheDocument();
    expect(screen.getByLabelText('draft-a')).toHaveValue('typed words');
  });

  it('withdraws the open question when the editor settles without an answer', async () => {
    mountApp();
    await makeDirty();
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));
    expect(await question()).toBeInTheDocument();
    // The editor saves while the question stands: the guard clears and the
    // navigation goes through. The open question must go with it, not stay
    // on screen to answer Cancel into an already-completed navigation.
    fireEvent.change(screen.getByLabelText('draft-a'), { target: { value: '' } });
    expect(await screen.findByTestId('page-b')).toBeInTheDocument();
    expect(screen.queryByText(/are not saved/)).toBeNull();
  });

  it('takes its open question down when the provider itself unmounts', async () => {
    function Tearing() {
      const [guarded, setGuarded] = useState(true);
      return (
        <ConfirmProvider>
          <button onClick={() => setGuarded(false)}>remove-guard</button>
          {guarded && (
            <MemoryRouter initialEntries={['/a']}>
              <UnsavedNavigationProvider>
                {tree(
                  <>
                    <Route path="/a" element={<Page name="a" withEditor />} />
                    <Route path="/b" element={<Page name="b" />} />
                  </>,
                )}
              </UnsavedNavigationProvider>
            </MemoryRouter>
          )}
        </ConfirmProvider>
      );
    }
    render(<Tearing />);
    await makeDirty();
    fireEvent.click(screen.getByRole('button', { name: 'to-b' }));
    expect(await question()).toBeInTheDocument();

    // The whole guarded tree goes away with the question open: the question
    // belongs to the provider that asked it, so it must not outlive it.
    fireEvent.click(screen.getByRole('button', { name: 'remove-guard' }));
    expect(screen.queryByText(/are not saved/)).toBeNull();
  });

  it('guards are per app instance: one dirty page never holds another tree', async () => {
    const first = mountApp();
    await makeDirty();
    // The first instance holds its own question on its own navigation.
    fireEvent.click(first.getByRole('button', { name: 'to-b' }));
    expect(await first.findByText(/are not saved/)).toBeInTheDocument();

    const second = render(
      <MemoryRouter initialEntries={['/a']}>
        <ConfirmProvider>
          <UnsavedNavigationProvider>
            {tree(
              <>
                <Route path="/a" element={<Page name="a" withEditor />} />
                <Route path="/b" element={<Page name="b" />} />
              </>,
            )}
          </UnsavedNavigationProvider>
        </ConfirmProvider>
      </MemoryRouter>,
    );
    const secondTree = within(second.container);
    await secondTree.findByTestId('page-a');

    // The second instance is clean: it navigates freely while the first sits
    // behind an open question.
    fireEvent.click(secondTree.getByRole('button', { name: 'to-b' }));
    expect(await secondTree.findByTestId('page-b')).toBeInTheDocument();
    expect(secondTree.queryByText(/are not saved/)).toBeNull();

    // And the first instance's question is still open, still holding /a.
    // (The dialog portals outside the container, so it is queried through the
    // base element; the second instance has no dialog, so it is unambiguous.)
    expect(first.getByText(/are not saved/)).toBeInTheDocument();
    expect(within(first.container).getByTestId('page-a')).toBeInTheDocument();
  });
});

/**
 * Wait until the live router address is back where the decline sent it, and
 * fail the test if it never gets there: the held route the provider renders
 * never moves, so only the live address shows the homing navigation landing.
 */
function waitForLiveAddress(expected: string): Promise<void> {
  return waitFor(() =>
    expect(screen.getByTestId('live-address').textContent).toBe(expected),
  );
}
