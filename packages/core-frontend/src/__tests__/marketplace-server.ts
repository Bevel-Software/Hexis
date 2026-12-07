import type { authFetch } from '../lib/api';

type AuthFetch = typeof authFetch;

/**
 * The server's Marketplace routes, answered at the network layer.
 *
 * The Deployment form holds the Marketplace row, which is the settings
 * module's: it asks whether the deployment is registered with Claude when it
 * mounts, and for the Claude connection's credentials only once its drawer
 * opens. A suite of another module (setup's) that renders the form answers
 * those requests here, at `authFetch`, the way the server would, instead of
 * mocking the settings module's files. Wrap the suite's own `authFetch` (the
 * real one, or the suite's transport double) with `answeringMarketplace`;
 * every other request passes through to it untouched.
 */
export const marketplaceServer = {
  /** What the registration route answers, and what a PUT to it sets. */
  registered: false,
  /** Each Marketplace request the page made, as `METHOD path`. */
  requests: [] as string[],
  reset(): void {
    this.registered = false;
    this.requests.length = 0;
  },
};

const CREDENTIALS = {
  host: 'kb.test',
  appId: '123456',
  clientId: 'Iv1.x',
  clientSecret: 's',
  webhookSecret: 'w',
  privateKeyPem: 'p',
  marketplaceUrl: 'https://kb.test/git/marketplace.git',
  createdAt: 0,
  rotatedAt: null,
};

function pathOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.pathname : new URL(input.url, 'http://localhost').pathname;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** `next`, with the Marketplace routes answered by {@link marketplaceServer}. */
export function answeringMarketplace(next: AuthFetch): AuthFetch {
  return async (input, init, opts) => {
    const path = pathOf(input);
    if (!path.startsWith('/api/github-facade') && !path.startsWith('/api/admin/github-facade')) {
      return next(input, init, opts);
    }
    const method = (init?.method ?? 'GET').toUpperCase();
    marketplaceServer.requests.push(`${method} ${path}`);
    if (path.endsWith('/registration')) {
      if (method === 'PUT') {
        marketplaceServer.registered = (JSON.parse(String(init?.body)) as { registered?: unknown }).registered === true;
      }
      return json({ registered: marketplaceServer.registered });
    }
    // The connection's credentials: read, or rotated.
    return json(CREDENTIALS);
  };
}
