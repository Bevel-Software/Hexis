import { describe, it, expect, vi } from 'vitest';
import { RepositoryRegistry, gitUsernameForUrl } from '../repository-registry.js';
import type { RepositoryRecord } from '../repositories.contract.js';
import { testKbContext } from '../../../__tests__/kb-context.js';

const record = (over: Partial<RepositoryRecord> & { key: string }): RepositoryRecord => ({
  id: `id-${over.key}`,
  source: 'external',
  url: `https://github.com/acme/${over.key}.git`,
  credentialSealed: `sealed:tok-${over.key}`,
  defaultBranch: 'main',
  syncDirection: 'hexis',
  crMirror: null,
  lastSyncCommit: null,
  lastSyncAt: null,
  lastSyncError: null, lastSyncErrorKind: null,
  createdAt: new Date(0),
  createdBy: null,
  ...over,
});

/** A seal that is only a prefix: what this suite needs of the encryption is that the registry goes through it. */
const unseal = (sealed: string): string | null => {
  if (!sealed.startsWith('sealed:')) throw new Error('not sealed with this key');
  return sealed.slice('sealed:'.length);
};

const build = (rows: RepositoryRecord[]) => {
  const kb = testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
  const registry = new RepositoryRegistry({
    store: { list: async () => rows },
    kb,
    managedUrl: (key) => `/data/managed-repositories/${key}/knowledge-base.git`,
    unseal,
  });
  return { kb, registry };
};

describe('RepositoryRegistry', () => {
  it('knows every repository but the first, and tells the context their default branches', async () => {
    const { kb, registry } = build([record({ key: 'primary', source: 'external' }), record({ key: 'docs', defaultBranch: 'trunk' })]);
    await registry.load();
    expect(registry.otherKeys()).toEqual(['docs']);
    expect(registry.byKey('primary')).toBeNull();
    expect(kb.isDefaultBranch('~docs~trunk')).toBe(true);
    expect(kb.isProtectedBranch('~docs~trunk')).toBe(true);
  });

  it('answers a host address for a mirrored repository and a folder for one Hexis keeps', async () => {
    const { registry } = build([record({ key: 'docs' }), record({ key: 'notes', source: 'managed', url: null, credentialSealed: null })]);
    await registry.load();
    expect(registry.urlOf('docs')).toBe('https://github.com/acme/docs.git');
    expect(registry.urlOf('notes')).toBe('/data/managed-repositories/notes/knowledge-base.git');
    expect(registry.urlOf('gone')).toBe('');
  });

  it('gives git the token of a repository\'s own row, and the username its host expects', async () => {
    const { registry } = build([record({ key: 'docs' }), record({ key: 'lab', url: 'https://gitlab.com/acme/lab.git' })]);
    await registry.load();
    expect(registry.credentialsOf('docs').token()).toBe('tok-docs');
    expect(registry.credentialsOf('docs').username()).toBe('x-access-token');
    expect(registry.credentialsOf('lab').token()).toBe('tok-lab');
    expect(registry.credentialsOf('lab').username()).toBe('oauth2');
  });

  it('gives git the deployment\'s own connection for a mirror with no token, where that connection reaches it', async () => {
    const prepared: unknown[] = [];
    const kb = testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
    const registry = new RepositoryRegistry({
      store: {
        list: async () => [
          record({ key: 'picked', credentialSealed: null }),
          record({ key: 'elsewhere', url: 'https://gitlab.com/acme/elsewhere.git', credentialSealed: null }),
          record({ key: 'typed' }),
          record({ key: 'kept', source: 'managed', url: null, credentialSealed: null }),
        ],
      },
      kb,
      managedUrl: (key) => `/data/managed-repositories/${key}/knowledge-base.git`,
      unseal,
      connectedCredentials: (url) =>
        url.startsWith('https://github.com/')
          ? { username: () => 'x-access-token', token: () => 'app-token', prepare: async (opts) => void prepared.push(opts ?? null) }
          : null,
    });
    await registry.load();
    const picked = registry.credentialsOf('picked');
    expect(picked.token()).toBe('app-token');
    // Renewed before a call, as the runner asks of every credential.
    await picked.prepare?.({ refused: true });
    expect(prepared).toEqual([{ refused: true }]);
    // Not reached by the connection: nothing to give.
    expect(registry.credentialsOf('elsewhere').token()).toBeNull();
    // A token of its own wins, and a repository Hexis keeps needs none.
    expect(registry.credentialsOf('typed').token()).toBe('tok-typed');
    expect(registry.credentialsOf('kept').token()).toBeNull();
    await registry.credentialsOf('typed').prepare?.();
    expect(prepared).toHaveLength(1);
  });

  it('uses a replaced token from the next read of the table on', async () => {
    const rows = [record({ key: 'docs' })];
    const { registry } = build(rows);
    await registry.load();
    const credentials = registry.credentialsOf('docs');
    rows[0] = record({ key: 'docs', credentialSealed: 'sealed:tok-2' });
    expect(credentials.token()).toBe('tok-docs');
    await registry.changed();
    expect(credentials.token()).toBe('tok-2');
  });

  it('has no token for a repository that holds none, is not there, or whose token cannot be read', async () => {
    const { registry } = build([
      record({ key: 'notes', source: 'managed', url: null, credentialSealed: null }),
      record({ key: 'old', credentialSealed: 'written-with-another-key' }),
    ]);
    await registry.load();
    expect(registry.credentialsOf('notes').token()).toBeNull();
    expect(registry.credentialsOf('old').token()).toBeNull();
    expect(registry.credentialsOf('gone').token()).toBeNull();
  });

  it('follows the table when told it changed', async () => {
    const rows = [record({ key: 'docs' })];
    const { kb, registry } = build(rows);
    await registry.load();
    const loaded = vi.fn();
    registry.onLoaded(loaded);
    rows.push(record({ key: 'skills', defaultBranch: 'release' }));
    rows.shift();
    await registry.changed();
    expect(registry.otherKeys()).toEqual(['skills']);
    expect(kb.isDefaultBranch('~skills~release')).toBe(true);
    expect(kb.defaultBranchOfRepository('docs')).toBe('');
    expect(loaded).toHaveBeenCalledTimes(1);
  });
});

describe('gitUsernameForUrl', () => {
  it('names the username each host expects beside a token', () => {
    expect(gitUsernameForUrl('https://github.com/acme/docs.git')).toBe('x-access-token');
    expect(gitUsernameForUrl('https://gitlab.com/acme/docs.git')).toBe('oauth2');
    expect(gitUsernameForUrl('https://gitlab.acme.test/acme/docs.git')).toBe('oauth2');
    expect(gitUsernameForUrl('https://bitbucket.org/acme/docs.git')).toBe('x-token-auth');
    expect(gitUsernameForUrl('https://dev.azure.com/acme/_git/docs')).toBe('x-access-token');
    expect(gitUsernameForUrl(null)).toBe('x-access-token');
    expect(gitUsernameForUrl('/data/x.git')).toBe('x-access-token');
  });
});
