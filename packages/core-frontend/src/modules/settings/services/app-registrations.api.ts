import { authFetch } from '../../../lib/api';

/** A client that signs in with a client ID and secret, as `GET /api/admin/app-registrations` lists it. Never its secret. */
export interface AppRegistration {
  clientId: string;
  name: string | null;
  createdAt: string;
  secretExpiresAt: string | null;
  /** The different people with a live connection made through it. */
  people: number;
  lastUsedAt: string | null;
  /** Its redirect address is Microsoft's: the values go into Teams Developer Portal. */
  forCopilot: boolean;
}

/** What the agent's OAuth form asks for, besides the client ID and secret. */
export interface AppSetupValues {
  baseUrl: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  scope: string;
}

export interface AppRegistrationsList {
  registrations: AppRegistration[];
  setup: AppSetupValues;
}

/** A secret, as Register and New secret answer it: the one time it leaves the server. */
export interface IssuedSecret {
  registration: AppRegistration;
  secret: string;
}

/** A refusal or failure, with what the server said it was about. */
export class AppRegistrationsRequestError extends Error {
  readonly status: number;
  /** `no-encryption-key` when the deployment cannot keep a secret. */
  readonly kind?: string;
  /** The form field the refusal is about. */
  readonly field?: 'name' | 'redirectUrl';

  constructor(message: string, status: number, kind?: string, field?: 'name' | 'redirectUrl') {
    super(message);
    this.status = status;
    this.kind = kind;
    this.field = field;
  }
}

const BASE = '/api/admin/app-registrations';

async function send<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(`${BASE}${path}`, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  // A success without a readable body is a failure too: its parse error is
  // the caller's request error, never an empty answer read as a result.
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => ({}))) as { error?: string; kind?: string; field?: 'name' | 'redirectUrl' };
  throw new AppRegistrationsRequestError(body.error ?? `Request failed (${res.status})`, res.status, body.kind, body.field);
}

export const fetchAppRegistrations = () => send<AppRegistrationsList>('');

export const registerApp = (input: { name: string; redirectUrl?: string }) =>
  send<IssuedSecret>('', { method: 'POST', body: JSON.stringify(input) });

export const extendAppSecret = (clientId: string) =>
  send<{ registration: AppRegistration }>(`/${encodeURIComponent(clientId)}/extend`, { method: 'POST' });

export const replaceAppSecret = (clientId: string) =>
  send<IssuedSecret>(`/${encodeURIComponent(clientId)}/secret`, { method: 'POST' });

export const removeAppRegistration = (clientId: string) =>
  send<{ status: 'removed' }>(`/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
