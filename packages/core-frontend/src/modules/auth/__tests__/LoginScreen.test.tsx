import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import userEvent from '@testing-library/user-event';
import { LoginScreen } from '../components/LoginScreen';
import { AuthContext, type AuthContextValue } from '../state/auth.context';
import { AppRegistryContext, makeRegistry, type AppRegistry } from '../../../core/registry';
import { fetchLoginProviders, startSsoLogin } from '../services/sso';

vi.mock('../services/sso', () => ({
  fetchLoginProviders: vi.fn(),
  startSsoLogin: vi.fn(),
  OAUTH_ERROR_KEY: 'bevel_oauth_error',
}));

const login = vi.fn(async () => {});

/** The login screen inside the contexts it reads. */
function loginTree(registry?: Partial<AppRegistry>) {
  const value: AuthContextValue = {
    user: null,
    token: null,
    isLoading: false,
    login,
    logout: vi.fn(),
  };
  return (
    <AppRegistryContext.Provider value={makeRegistry(registry ?? {})}>
      <AuthContext.Provider value={value}>
        <LoginScreen />
      </AuthContext.Provider>
    </AppRegistryContext.Provider>
  );
}

function renderScreen(registry?: Partial<AppRegistry>) {
  return render(loginTree(registry));
}

beforeEach(() => {
  vi.mocked(fetchLoginProviders).mockReset();
  vi.mocked(startSsoLogin).mockReset();
  login.mockClear();
});

describe('LoginScreen', () => {
  it('lists the links a deployment names under the sign-in card, and none when it names none', async () => {
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, sso: [] });
    const { unmount } = renderScreen({
      loginLinks: [
        { label: 'Impressum', href: '/impressum' },
        { label: 'Privacy', href: '/privacy' },
      ],
    });
    const nav = screen.getByRole('navigation', { name: 'Legal' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Impressum' })).toHaveAttribute('href', '/impressum');
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
    // Outside the form: they are not part of signing in.
    expect(nav.closest('form')).toBeNull();
    unmount();
    // Absent and empty both mean none: no empty landmark under the card.
    for (const registry of [{}, { loginLinks: [] }]) {
      const { unmount: unmountNone } = renderScreen(registry);
      expect(screen.queryByRole('navigation', { name: 'Legal' })).toBeNull();
      unmountNone();
    }
  });

  it('scrolls on a screen too short for the card, and centres a card that fits', () => {
    // happy-dom resolves no styles, so the layout is read off the utilities
    // that make it (see SidebarFooterGrid.test.tsx). The root never scrolls
    // (index.css), so the page must: otherwise a card taller than the screen,
    // such as on a phone held sideways, is cut off with no way to reach it.
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, sso: [] });
    const { container } = renderScreen({ loginLinks: [{ label: 'Impressum', href: '/impressum' }] });
    const page = container.firstElementChild as HTMLElement;
    expect(page.classList).toContain('h-full');
    expect(page.classList).toContain('overflow-y-auto');
    // The column with the card and its links grows past the page rather than
    // overflowing it, and is centred while it fits.
    const column = screen.getByRole('navigation', { name: 'Legal' }).parentElement as HTMLElement;
    expect(column.parentElement).toBe(page);
    expect(column).toContainElement(container.querySelector('form'));
    expect(column.classList).toContain('min-h-full');
    expect(column.classList).not.toContain('h-full');
    expect(column.classList).toContain('justify-center');
  });

  // Rendered to markup, which runs no effect: what the first render holds.
  // Testing Library's render flushes the mount effects before it returns, so
  // it would not tell a first-render message from one an effect sets.
  it("shows an SSO callback's error on the first render, before any effect has run", () => {
    sessionStorage.setItem('bevel_oauth_error', 'not_invited');
    try {
      expect(renderToStaticMarkup(loginTree())).toContain('You do not have an account in this workspace yet.');
    } finally {
      sessionStorage.removeItem('bevel_oauth_error');
    }
  });

  it("says the provider refused, not 'try again', when the callback reports denied", async () => {
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, sso: [] });
    sessionStorage.setItem('bevel_oauth_error', 'denied');
    renderScreen();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Your sign-in provider did not let you sign in.');
    expect(alert).not.toHaveTextContent(/try again/i);
  });

  it("clears an SSO callback's error once shown, so a later visit does not show it again", async () => {
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, sso: [] });
    sessionStorage.setItem('bevel_oauth_error', 'not_invited');
    const { unmount } = renderScreen();
    expect(screen.getByRole('alert')).toHaveTextContent('You do not have an account in this workspace yet.');
    expect(sessionStorage.getItem('bevel_oauth_error')).toBeNull();
    unmount();
    renderScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders the password form and one button per advertised SSO provider', async () => {
    vi.mocked(fetchLoginProviders).mockResolvedValue({
      password: true,
      sso: [
        { key: 'oidc', label: 'Sign in with Okta', startPath: '/api/auth/oidc/login' },
        { key: 'microsoft', label: 'Sign in with Microsoft', startPath: '/api/auth/microsoft/login' },
      ],
    });
    renderScreen();
    expect(await screen.findByLabelText(/Email/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Password$/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sign in with Okta' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Sign in with Microsoft' })).toBeInTheDocument();
  });

  it('starts the provider flow when its button is clicked', async () => {
    const provider = { key: 'oidc', label: 'Sign in with Okta', startPath: '/api/auth/oidc/login' };
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, sso: [provider] });
    renderScreen();
    await waitFor(() => screen.getByRole('button', { name: 'Sign in with Okta' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with Okta' }));
    expect(startSsoLogin).toHaveBeenCalledWith(provider);
  });

  it('hides the password form when the probe disables it', async () => {
    vi.mocked(fetchLoginProviders).mockResolvedValue({
      password: false,
      sso: [{ key: 'oidc', label: 'Single sign-on', startPath: '/api/auth/oidc/login' }],
    });
    renderScreen();
    await waitFor(() => screen.getByRole('button', { name: 'Single sign-on' }));
    expect(screen.queryByLabelText(/Email/)).not.toBeInTheDocument();
  });

  it('submits email + password through the auth context', async () => {
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, sso: [] });
    renderScreen();
    await userEvent.type(await screen.findByLabelText(/Email/), 'alice@example.com');
    await userEvent.type(screen.getByLabelText(/^Password$/), 'alices-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(login).toHaveBeenCalledWith('alice@example.com', 'alices-password');
  });
});

describe('LoginScreen — a hidden password form', () => {
  const okta = { key: 'oidc', label: 'Sign in with Okta', startPath: '/api/auth/oidc/login' };

  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('leaves only the provider button', async () => {
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, passwordHidden: true, sso: [okta] });
    renderScreen();
    expect(await screen.findByRole('button', { name: 'Sign in with Okta' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Email/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.queryByText('or')).not.toBeInTheDocument();
  });

  it('does not flash the form before the probe answers', () => {
    vi.mocked(fetchLoginProviders).mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(screen.queryByLabelText(/Email/)).not.toBeInTheDocument();
  });

  it('shows the form beside the provider button at ?signin=password, on any page', async () => {
    window.history.replaceState(null, '', '/workspace/main/Notes.md?signin=password');
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, passwordHidden: true, sso: [okta] });
    renderScreen();
    expect(await screen.findByRole('button', { name: 'Sign in with Okta' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Email/), 'root@example.com');
    await userEvent.type(screen.getByLabelText(/^Password$/), 'sup3r-secret');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(login).toHaveBeenCalledWith('root@example.com', 'sup3r-secret');
  });

  it('shows the form at ?signin=password without waiting for a probe that hangs', () => {
    window.history.replaceState(null, '', '/?signin=password');
    vi.mocked(fetchLoginProviders).mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(screen.getByLabelText(/Email/)).toBeInTheDocument();
  });

  it('shows the form when no single sign-on is offered, so nobody is locked out', async () => {
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: true, passwordHidden: true, sso: [] });
    renderScreen();
    expect(await screen.findByLabelText(/Email/)).toBeInTheDocument();
  });

  it('ignores ?signin=password where password sign-in is off', async () => {
    window.history.replaceState(null, '', '/?signin=password');
    vi.mocked(fetchLoginProviders).mockResolvedValue({ password: false, sso: [okta] });
    renderScreen();
    await screen.findByRole('button', { name: 'Sign in with Okta' });
    expect(screen.queryByLabelText(/Email/)).not.toBeInTheDocument();
  });
});
