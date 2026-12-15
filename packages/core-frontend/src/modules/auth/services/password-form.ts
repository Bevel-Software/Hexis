/**
 * The way to the password form on a deployment that hides it
 * (`LOGIN_PASSWORD=hidden`): `?signin=password` on any page of the app.
 */
const PARAM = 'signin';
const VALUE = 'password';

/** Whether this page was opened asking for the password form. */
export function askedForPasswordForm(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get(PARAM) === VALUE;
}

/** The sign-in address that shows the password form. */
export function passwordFormUrl(origin: string): string {
  return `${origin}/?${PARAM}=${VALUE}`;
}
