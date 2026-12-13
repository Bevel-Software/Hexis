import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

// Another module's implementation is never constructed here: the admin check
// and the account routes come from the root fixtures that stand in for the
// composition root, as the entries hold contracts only.
import { realAccountRoutes, realAdminAccess } from '../../../__tests__/account-admin.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import { MemorySignalHub } from '../../../__tests__/memory-signal-hub.js';
import { MemoryRolesGroupsStore, RolesGroups } from '../../roles-groups/index.js';
import { AccessControlService } from '../access-control.service.js';
import { RolesAdminService } from '../roles-admin.service.js';
import type { AuthService, IAccountErasureService } from '../../auth/index.js';
import type { AuthUser } from '@bevel-software/platform-shared';

/**
 * SECURITY: the revocation the tester could not reproduce.
 *
 * The report was "I removed an account from Admin and it kept every admin
 * screen" — true only because that account was the DEPLOYMENT ADMIN
 * (`ADMIN_EMAIL`), which the resolver admits ahead of the Admin role on
 * purpose (the rescue path for a deployment with no Admin left). For a
 * REGULAR account, removal must bite on the very next request, with no
 * sign-out and no cache to wait out.
 *
 * So this pins both halves end-to-end, against the real roles source, a real
 * resolver, and a real admin-only HTTP route (`GET /api/admin/accounts`,
 * gated by the same `AdminAccessService.isAdmin` every admin surface uses):
 *   1. remove a regular admin  → their next admin-only request is 403, on
 *      the server-worker that removed them and on another one;
 *   2. the deployment admin, whom no role names → still 200, because the
 *      server configuration, not a role, makes them an admin.
 */

const OWNER = 'owner@bevel.software';
const ACTOR: AuthUser = { id: 'u-actor', email: 'razvan@bevel.software', name: 'Razvan' } as AuthUser;
const ALICE = 'alice@bevel.software';
const SEED = { roles: { Admin: [ACTOR.email, ALICE], Sales: ['felix@example.com'] } };

function close(s: Server): Promise<void> {
  return new Promise((resolve, reject) => s.close((e) => (e ? reject(e) : resolve())));
}

describe('SECURITY: Admin-role removal takes effect on the next request', () => {
  let rolesGroups: RolesGroups;
  let rolesAdmin: RolesAdminService;
  let baseUrl: string;
  // Stays undefined until `beforeEach` gets that far. Vitest runs `afterEach`
  // even when setup threw, so tear-down must not throw over the top of the
  // real failure.
  let server: Server | undefined;

  /** The admin-only request under test, made AS `email`. */
  async function adminOnlyRequest(email: string): Promise<number> {
    const res = await fetch(`${baseUrl}/api/admin/accounts`, { headers: { 'x-test-email': email } });
    return res.status;
  }

  beforeEach(async () => {
    rolesGroups = await rolesGroupsOf(SEED);
    // ONE resolver instance shared by the mutation path and the gate — exactly
    // how the composition root wires it. A second instance would have its own
    // cache and could pass this test while production still served stale
    // verdicts, which is the failure mode worth guarding.
    const access = new AccessControlService({} as never, 'kb', {} as never, rolesGroups, [OWNER]);
    rolesAdmin = new RolesAdminService(rolesGroups, {} as never, access, {} as never, 'kb', () => '', undefined, [OWNER]);
    const adminAccess = realAdminAccess(access, [OWNER]);

    const authService = {
      listAccounts: async () => [],
    } as unknown as AuthService;
    const erasure = { eraseUser: async () => undefined } as unknown as Pick<
      IAccountErasureService,
      'eraseUser'
    >;

    const app = express();
    app.use(express.json());
    app.use('/api', (req, _res, next) => {
      (req as unknown as { userEmail?: string }).userEmail = req.header('x-test-email') ?? undefined;
      next();
    });
    app.use('/api', realAccountRoutes(authService, adminAccess, erasure, { runAccountInvited: async () => [], runAccountDeactivated: async () => [] }));
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    if (server) await close(server);
    server = undefined;
  });

  it('a regular account removed from Admin is denied its NEXT admin-only request', async () => {
    // Before: Alice holds Admin and the gate lets her in.
    expect(await adminOnlyRequest(ALICE)).toBe(200);

    await rolesAdmin.removeMember(ACTOR, 'admin', ALICE, false);
    // The save really landed: the gate is reading roles that no longer name
    // her, not a stubbed verdict.
    expect((await rolesGroups.current()).roles.find((r) => r.name === 'Admin')!.members).toEqual([ACTOR.email]);

    // After: denied immediately. No sign-out, no token refresh, no TTL wait —
    // this is the same process, the very next request.
    expect(await adminOnlyRequest(ALICE)).toBe(403);
    // And the removal is surgical: the remaining admin is untouched.
    expect(await adminOnlyRequest(ACTOR.email)).toBe(200);
  });

  it('another server-worker refuses her too, once the change has been announced', async () => {
    // Two workers over one store, each with its own copy of the roles and its own resolver.
    const hub = new MemorySignalHub();
    const store = new MemoryRolesGroupsStore();
    const here = new RolesGroups(store, hub.join());
    const there = new RolesGroups(store, hub.join());
    await here.edit({ id: null }, (draft) => void draft.roles.push({ name: 'Admin', members: [ACTOR.email, ALICE], groups: [] }));
    const accessThere = new AccessControlService({} as never, 'kb', {} as never, there, []);
    expect(await accessThere.isAdmin(ALICE)).toBe(true);

    const accessHere = new AccessControlService({} as never, 'kb', {} as never, here, []);
    await new RolesAdminService(here, {} as never, accessHere, {} as never, 'kb', () => '').removeMember(ACTOR, 'admin', ALICE, false);
    expect(await accessThere.isAdmin(ALICE)).toBe(false);
    expect(await accessThere.isAdmin(ACTOR.email)).toBe(true);
  });

  it('the deployment admin keeps access though no role names them', async () => {
    // The by-design half of the report. `owner@` is in no role, yet the
    // server configuration makes them an admin — this is the rescue path,
    // and it is why the page lists them as a fixed member.
    expect((await rolesGroups.current()).roles.flatMap((r) => r.members)).not.toContain(OWNER);
    expect(await adminOnlyRequest(OWNER)).toBe(200);

    // Changing who holds Admin changes nothing for them.
    await rolesAdmin.removeMember(ACTOR, 'admin', ALICE, false);
    expect(await adminOnlyRequest(OWNER)).toBe(200);
  });

  it('an account that never held Admin is refused throughout', async () => {
    expect(await adminOnlyRequest('felix@example.com')).toBe(403);
  });
});
