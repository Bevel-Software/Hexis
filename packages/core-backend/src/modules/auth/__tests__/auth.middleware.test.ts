import { afterEach, describe, it, expect, vi } from 'vitest';
import express, { type Request, type Response, type NextFunction, type RequestHandler } from 'express';
import type { Server } from 'node:http';
import jwt from 'jsonwebtoken';
import { authCookieSecure, createAuthMiddleware, AUTH_COOKIE_NAME } from '../auth.middleware.js';
import { AccountDeactivatedError, AuthBackendError, SessionEndedError } from '../account-admission.js';
import { AuthService } from '../auth.service.js';
import type { Database } from '../../database/index.js';
import { noBotAddresses } from '../../../__tests__/real-auth.js';

/**
 * The cookie fallback is the whole reason a markdown image can be a plain
 * `<img>`: the tag sends no Authorization header, only the `bevel_token`
 * cookie the login route set. Nothing else in the suite exercised that path
 * (the route harnesses inject `userId` directly), so this pins it.
 */

const GOOD_TOKEN = 'good-token';
const OFF_TOKEN = 'switched-off-token';
const DOWN_TOKEN = 'database-down-token';
const ENDED_TOKEN = 'password-changed-since-token';
const IDENTITY = { userId: 'user-1', email: 'alice@example.com' };

async function run(headers: Record<string, string>) {
  const resolveSession = vi.fn(async (token: string) => {
    if (token === OFF_TOKEN) throw new AccountDeactivatedError();
    if (token === ENDED_TOKEN) throw new SessionEndedError();
    if (token === DOWN_TOKEN) throw new AuthBackendError(new Error('db down'));
    if (token !== GOOD_TOKEN) throw new Error('bad token');
    return IDENTITY;
  });
  const authService = { resolveSession } as unknown as AuthService;
  const req = { headers } as unknown as Request;
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const res = { status } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  await createAuthMiddleware(authService)(req, res, next);
  return { req, next, status, json, resolveSession };
}

describe('createAuthMiddleware', async () => {
  it('authenticates a request that carries only the auth cookie (an <img>, an EventSource)', async () => {
    const { req, next, status } = await run({ cookie: `${AUTH_COOKIE_NAME}=${GOOD_TOKEN}` });
    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
    expect(req.userId).toBe(IDENTITY.userId);
    expect(req.userEmail).toBe(IDENTITY.email);
  });

  it('finds the cookie among others, and decodes a percent-encoded value', async () => {
    const { next, resolveSession } = await run({
      cookie: `theme=dark; ${AUTH_COOKIE_NAME}=${encodeURIComponent(GOOD_TOKEN)}; seen=1`,
    });
    expect(resolveSession).toHaveBeenCalledWith(GOOD_TOKEN);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('prefers the Bearer header when both are present', async () => {
    const { next, resolveSession } = await run({
      authorization: `Bearer ${GOOD_TOKEN}`,
      cookie: `${AUTH_COOKIE_NAME}=stale-cookie`,
    });
    expect(resolveSession).toHaveBeenCalledTimes(1);
    expect(resolveSession).toHaveBeenCalledWith(GOOD_TOKEN);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('refuses a request with neither', async () => {
    const { next, status, json } = await run({});
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json.mock.calls[0][0].error).toContain('auth cookie');
  });

  it('refuses an empty cookie value as missing, not as a token to verify', async () => {
    const { next, status, resolveSession } = await run({ cookie: `${AUTH_COOKIE_NAME}=` });
    expect(resolveSession).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it('refuses a cookie the auth service rejects', async () => {
    const { next, status, json } = await run({ cookie: `${AUTH_COOKIE_NAME}=forged` });
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json.mock.calls[0][0].error).toBe('Invalid or expired token');
  });
});

describe('createAuthMiddleware — a switched-off account', () => {
  it('refuses a valid session whose account an admin switched off, and says why', async () => {
    const { next, status, json } = await run({ authorization: `Bearer ${OFF_TOKEN}` });
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json.mock.calls[0][0].error).toContain('switched off');
  });
});

describe('createAuthMiddleware across /api mounts', () => {
  const jwtSecret = 'test-jwt-secret';
  const alice = jwt.sign(IDENTITY, jwtSecret);
  const bobIdentity = { userId: 'user-2', email: 'bob@example.com' };
  const bob = jwt.sign(bobIdentity, jwtSecret);
  let server: Server | undefined;

  afterEach(async () => {
    const listener = server;
    if (listener) await new Promise<void>((resolve) => listener.close(() => resolve()));
  });

  function sessionAuth() {
    const account = {
      id: IDENTITY.userId,
      email: IDENTITY.email,
      deactivatedAt: null as Date | null,
      sessionVersion: 0,
      botId: null,
    };
    const readAccountState = vi.fn(async () => [account]);
    const db = { select: () => ({ from: () => ({ where: () => ({ limit: readAccountState }) }) }) } as unknown as Database;
    const auth = new AuthService(db, { jwtSecret, adminEmail: '', adminPassword: '', allowedEmailDomains: [] }, undefined, noBotAddresses);
    return { account, auth, readAccountState };
  }

  async function mount(auth: AuthService, ...between: RequestHandler[]) {
    const app = express();
    app.use('/api', createAuthMiddleware(auth), express.Router());
    app.use('/api', ...between, createAuthMiddleware(auth));
    app.get('/api/session', (req, res) => res.json({ userId: req.userId, email: req.userEmail }));
    const listener = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    server = listener;
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('No HTTP port');
    return (token: string) =>
      fetch(`http://127.0.0.1:${address.port}/api/session`, { headers: { authorization: `Bearer ${token}` } });
  }

  it('reads account state once per request even when two mounts use the same verifier', async () => {
    const { auth, readAccountState } = sessionAuth();
    const request = await mount(auth);
    for (let count = 1; count <= 2; count++) {
      const response = await request(alice);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(IDENTITY);
      expect(readAccountState).toHaveBeenCalledTimes(count);
    }
  });

  it.each([
    { change: { sessionVersion: 1 }, message: 'password was changed' },
    { change: { deactivatedAt: new Date() }, message: 'switched off' },
  ])('refuses the same credential on the next request if the account row changes: $change', async ({ change, message }) => {
    const { account, auth, readAccountState } = sessionAuth();
    const request = await mount(auth);
    const allowed = await request(alice);
    expect(allowed.status).toBe(200);
    await allowed.json();
    Object.assign(account, change);
    const denied = await request(alice);
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ error: expect.stringContaining(message) });
    expect(readAccountState).toHaveBeenCalledTimes(2);
  });

  it('keeps the identities of concurrent requests with different credentials separate', async () => {
    const { auth, readAccountState } = sessionAuth();
    const request = await mount(auth);
    const [first, second] = await Promise.all([request(alice), request(bob)]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await first.json()).toMatchObject(IDENTITY);
    expect(await second.json()).toMatchObject(bobIdentity);
    expect(readAccountState).toHaveBeenCalledTimes(2);
  });

  it('does not reuse a session if the credential changes between mounts', async () => {
    const { auth, readAccountState } = sessionAuth();
    const request = await mount(auth, (req, _res, next) => {
      req.headers.authorization = `Bearer ${bob}`;
      next();
    });
    expect(await (await request(alice)).json()).toMatchObject(bobIdentity);
    expect(readAccountState).toHaveBeenCalledTimes(2);
  });

  it('does not reuse a session with a different verifier', async () => {
    const { auth } = sessionAuth();
    const otherVerifier = { resolveSession: vi.fn().mockRejectedValue(new Error('bad token')) };
    const request = await mount(auth, createAuthMiddleware(otherVerifier));
    const denied = await request(alice);
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ error: 'Invalid or expired token' });
    expect(otherVerifier.resolveSession).toHaveBeenCalledWith(alice);
  });
});

describe('authCookieSecure', () => {
  it('marks the cookie Secure for an https deployment, whatever the case of the scheme', () => {
    expect(authCookieSecure('https://kb.example.com')).toBe(true);
    expect(authCookieSecure('HTTPS://kb.example.com/')).toBe(true);
    expect(authCookieSecure('Https://kb.example.com:8443/base')).toBe(true);
  });

  it('leaves it off for a deployment reached over plain http', () => {
    expect(authCookieSecure('http://localhost:3001')).toBe(false);
    expect(authCookieSecure('HTTP://10.0.0.5')).toBe(false);
  });

  it('refuses a public URL that is not one, as the rest of the boot does', () => {
    expect(() => authCookieSecure('kb.example.com')).toThrow();
  });
});

describe('createAuthMiddleware — a session a password change ended', () => {
  it('refuses it with a 401 that says the password was changed, so the sign-in form can', async () => {
    const { next, status, json } = await run({ cookie: `${AUTH_COOKIE_NAME}=${ENDED_TOKEN}` });
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json.mock.calls[0][0].error).toMatch(/password was changed after this session was opened/);
  });
});

describe('createAuthMiddleware — the account cannot be looked up', () => {
  it('500s rather than signing a valid session out during an outage', async () => {
    const { next, status, json } = await run({ authorization: `Bearer ${DOWN_TOKEN}` });
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(500);
    expect(json.mock.calls[0][0].error).toBe('Authentication backend unavailable');
  });
});
