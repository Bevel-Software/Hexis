import { useState, useEffect, type FormEvent } from 'react';
import { useAuth } from '../state/auth.context';
import { ProductName } from '../../../core/ProductName';
import { useAppRegistry } from '../../../core/registry';
import {
  startSsoLogin,
  fetchLoginProviders,
  OAUTH_ERROR_KEY,
  type SsoProvider,
} from '../services/sso';
import { askedForPasswordForm } from '../services/password-form';

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  state: 'Sign-in could not be verified. Please try again.',
  auth: 'Sign-in failed. Please try again.',
  start: 'Could not start sign-in. Please try again.',
  // The provider, or the person at its consent screen, refused (OAuth access_denied).
  denied: 'Your sign-in provider did not let you sign in. Check your account with the provider, or ask the admin of this workspace.',
  not_configured: 'Single sign-on is not configured on this deployment.',
  admission: 'This workspace has no seat available for your account. Ask its admin.',
  // On file, switched off until an admin switches the account on.
  waiting: 'This workspace has no seat left right now. Its admin can see you are waiting and can let you in.',
  deactivated: 'Your account on this workspace is switched off. Ask its admin to turn it back on.',
  // Who you are was proven; nobody has given that person an account here.
  not_invited: 'You do not have an account in this workspace yet. Ask its admin to invite you.',
  // The provider signed the person in but does not vouch for the address.
  unverified_email:
    'Your sign-in provider has not verified your email address, so it cannot be used to sign in here.',
};

/** The message for an error an SSO callback left for this screen (stored by useAuthState), if any. */
function storedOAuthError(): string | null {
  const code = sessionStorage.getItem(OAUTH_ERROR_KEY);
  return code ? (OAUTH_ERROR_MESSAGES[code] ?? 'Sign-in failed.') : null;
}

export function LoginScreen() {
  const { login } = useAuth();
  const { loginLinks } = useAppRegistry();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // An SSO callback's error is the screen's first message, read as the state
  // is made so it shows on the first render. StrictMode runs this twice,
  // which is why the stored error is cleared in the effect, not here.
  const [error, setError] = useState<string | null>(storedOAuthError);
  const [submitting, setSubmitting] = useState(false);
  // Until the probe answers, neither a button the backend can't service nor a
  // form the deployment hides is shown. A failed probe answers password-only
  // (see fetchLoginProviders), so the form still comes.
  const [probed, setProbed] = useState(false);
  const [passwordEnabled, setPasswordEnabled] = useState(true);
  const [passwordHidden, setPasswordHidden] = useState(false);
  const [askedForPassword] = useState(askedForPasswordForm);
  const [ssoProviders, setSsoProviders] = useState<SsoProvider[]>([]);

  // Clear the SSO callback's error once shown, so it is not shown again on a
  // later visit, and probe which login methods this deployment offers.
  useEffect(() => {
    let mounted = true;
    sessionStorage.removeItem(OAUTH_ERROR_KEY);
    // Capability probe: never set state after unmount.
    fetchLoginProviders()
      .then((providers) => {
        if (!mounted) return;
        setPasswordEnabled(providers.password);
        setPasswordHidden(providers.passwordHidden ?? false);
        setSsoProviders(providers.sso);
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setProbed(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Asked for by address, the form does not wait for the probe: it is the way
  // in when something is wrong. Hidden, it still shows when no single sign-on
  // is offered, so hiding it never leaves the screen with no way in.
  const showPasswordForm =
    passwordEnabled && (askedForPassword || (probed && (!passwordHidden || ssoProviders.length === 0)));

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  }

  // The page scrolls rather than the root (which never does): on a screen too
  // short for the card and its links, both stay reachable. The inner column is
  // at least the page's height, so a card that fits is still centred.
  return (
    <div className="h-full overflow-y-auto bg-white">
      <div className="flex flex-col items-center justify-center gap-4 min-h-full p-4">
        <form
          onSubmit={handleSubmit}
          className="bg-white p-8 rounded-xl border border-line w-full max-w-sm space-y-5"
        >
          <div className="text-center space-y-1">
            <h1 className="text-2xl font-semibold text-ink">
              <ProductName />
            </h1>
            <p className="text-sm text-ink-muted">Sign in to continue</p>
          </div>

          {showPasswordForm && (
            <>
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs text-ink-muted">Email</span>
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-md bg-sunken border border-line-strong px-3 py-2 text-sm text-ink focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-ink-muted">Password</span>
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-md bg-sunken border border-line-strong px-3 py-2 text-sm text-ink focus:outline-none focus:border-accent"
                  />
                </label>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-md bg-accent text-white text-sm font-medium py-2 hover:bg-accent-hover disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {submitting ? 'Signing in…' : 'Sign in'}
              </button>
            </>
          )}

          {error && (
            <div className="text-sm text-red-600" role="alert">
              {error}
            </div>
          )}

          {showPasswordForm && ssoProviders.length > 0 && (
            <div className="flex items-center gap-3 text-xs text-ink-faint">
              <span className="h-px flex-1 bg-line" />
              or
              <span className="h-px flex-1 bg-line" />
            </div>
          )}

          {ssoProviders.map((provider) => (
            <button
              key={provider.key}
              type="button"
              onClick={() => startSsoLogin(provider)}
              className="w-full rounded-md border border-line-strong bg-white text-ink text-sm font-medium py-2 hover:bg-hover"
            >
              {provider.label}
            </button>
          ))}
        </form>
        {loginLinks && loginLinks.length > 0 && (
          <nav aria-label="Legal">
            <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-ink-muted">
              {loginLinks.map((link) => (
                <li key={link.href}>
                  <a href={link.href} className="hover:underline">
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
    </div>
  );
}
