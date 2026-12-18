import { describe, it, expect, vi } from 'vitest';
import { RepositoryRegistry, gitUsernameForUrl } from '../repository-registry.js';
import type { RepositoryRecord } from '../repositories.contract.js';
import { testKbContext } from '../../../__tests__/kb-context.js';

const record = (over: Partial<RepositoryRecord> & { key: string }): RepositoryRecord => ({
  id: `id-${over.key}`,
  source: 'external',
  url: `https://github.com/acme/${over.key}.git`,
  credentialSealed: `sealed:tok-${over.key}`,
  username: null,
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
    // The first repository is a row like the others: left out of `others` only.
    expect(registry.byKey('primary')).toMatchObject({ key: 'primary', source: 'external' });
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

  describe('the first repository (`primary`), a row like any other', () => {
    const connected = (url: string) =>
      url.startsWith('https://github.com/')
        ? { username: () => 'app-user', token: () => 'app-token', prepare: async () => {} }
        : null;
    const buildWith = (rows: RepositoryRecord[]) => {
      const kb = testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
      return new RepositoryRegistry({
        store: { list: async () => rows },
        kb,
        managedUrl: (key) => `/backups/managed-repository/${key}/knowledge-base.git`,
        unseal,
        connectedCredentials: connected,
      });
    };

    it('answers a managed first repository by the folder it is kept in, with no token', async () => {
      const registry = buildWith([record({ key: 'primary', source: 'managed', url: null, credentialSealed: null })]);
      await registry.load();
      expect(registry.byKey('primary')).toMatchObject({ key: 'primary', source: 'managed' });
      expect(registry.urlOf('primary')).toBe('/backups/managed-repository/primary/knowledge-base.git');
      expect(registry.credentialsOf('primary').token()).toBeNull();
      expect(registry.otherKeys()).toEqual([]);
    });

    it('answers an external first repository by its address, its sealed token and its own username', async () => {
      const registry = buildWith([
        record({ key: 'primary', url: 'https://git.example/acme/kb.git', credentialSealed: 'sealed:tok-first', username: 'deploy-bot' }),
      ]);
      await registry.load();
      expect(registry.urlOf('primary')).toBe('https://git.example/acme/kb.git');
      const credentials = registry.credentialsOf('primary');
      expect(credentials.token()).toBe('tok-first');
      expect(credentials.username()).toBe('deploy-bot');
    });

    it('falls back to the username the address implies when the row has none', async () => {
      const registry = buildWith([record({ key: 'primary', url: 'https://gitlab.com/acme/kb.git', credentialSealed: 'sealed:tok-first', username: null })]);
      await registry.load();
      expect(registry.credentialsOf('primary').username()).toBe('oauth2');
    });

    it("gives an external first repository with no token the GitHub connection's, where it reaches it", async () => {
      const registry = buildWith([record({ key: 'primary', url: 'https://github.com/acme/kb.git', credentialSealed: null })]);
      await registry.load();
      const credentials = registry.credentialsOf('primary');
      expect(credentials.token()).toBe('app-token');
      expect(credentials.username()).toBe('app-user');
    });

    it('has nothing to give an external first repository with no token that the connection does not reach', async () => {
      const registry = buildWith([record({ key: 'primary', url: 'https://git.example/acme/kb.git', credentialSealed: null })]);
      await registry.load();
      expect(registry.credentialsOf('primary').token()).toBeNull();
    });

    it('a token in the row wins over the GitHub connection', async () => {
      const registry = buildWith([
        record({ key: 'primary', url: 'https://github.com/acme/kb.git', credentialSealed: 'sealed:tok-first', username: 'deploy-bot' }),
      ]);
      await registry.load();
      expect(registry.credentialsOf('primary').token()).toBe('tok-first');
      expect(registry.credentialsOf('primary').username()).toBe('deploy-bot');
    });

    it('takes the token the row gains at the next read, through credentials already handed out', async () => {
      const rows = [record({ key: 'primary', url: 'https://git.example/acme/kb.git', credentialSealed: null })];
      const registry = buildWith(rows);
      await registry.load();
      const credentials = registry.credentialsOf('primary');
      expect(credentials.token()).toBeNull();
      rows[0] = { ...rows[0], credentialSealed: 'sealed:tok-later', username: 'later-bot' };
      await registry.changed();
      expect(credentials.token()).toBe('tok-later');
      expect(credentials.username()).toBe('later-bot');
    });
  });
});
