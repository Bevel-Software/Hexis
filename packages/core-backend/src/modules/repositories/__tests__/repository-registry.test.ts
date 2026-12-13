import { describe, it, expect, vi } from 'vitest';
import { RepositoryRegistry, gitUsernameForUrl } from '../repository-registry.js';
import type { RepositoryRecord } from '../repositories.contract.js';
import { testKbContext } from '../../../__tests__/kb-context.js';

const record = (over: Partial<RepositoryRecord> & { key: string }): RepositoryRecord => ({
  id: `id-${over.key}`,
  source: 'external',
  url: `https://github.com/acme/${over.key}.git`,
  credentialRef: `repository/${over.key}`,
  defaultBranch: 'main',
  syncDirection: 'hexis',
  crMirror: null,
  lastSyncCommit: null,
  lastSyncAt: null,
  lastSyncError: null,
  createdAt: new Date(0),
  createdBy: null,
  ...over,
});

const build = (rows: RepositoryRecord[], secrets: Record<string, string | null> = {}) => {
  const kb = testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
  const readSecret = vi.fn(async (ref: string) => secrets[ref] ?? null);
  const registry = new RepositoryRegistry({
    store: { list: async () => rows },
    kb,
    managedUrl: (key) => `/data/managed-repositories/${key}/knowledge-base.git`,
    readSecret,
  });
  return { kb, registry, readSecret, secrets };
};

describe('RepositoryRegistry', () => {
  it('knows every repository but the first, and tells the context their default branches', async () => {
    const { kb, registry } = build([record({ key: 'primary', source: 'primary' }), record({ key: 'docs', defaultBranch: 'trunk' })]);
    await registry.load();
    expect(registry.otherKeys()).toEqual(['docs']);
    expect(registry.byKey('primary')).toBeNull();
    expect(kb.isDefaultBranch('~docs~trunk')).toBe(true);
    expect(kb.isProtectedBranch('~docs~trunk')).toBe(true);
  });

  it('answers a host address for a mirrored repository and a folder for one Hexis keeps', async () => {
    const { registry } = build([record({ key: 'docs' }), record({ key: 'notes', source: 'managed', url: null, credentialRef: null })]);
    await registry.load();
    expect(registry.urlOf('docs')).toBe('https://github.com/acme/docs.git');
    expect(registry.urlOf('notes')).toBe('/data/managed-repositories/notes/knowledge-base.git');
    expect(registry.urlOf('gone')).toBe('');
  });

  it('reads a repository\'s token from the vault when a command is about to need it, and not again at once', async () => {
    const { registry, readSecret } = build([record({ key: 'docs' })], { 'repository/docs': 'tok-1' });
    await registry.load();
    const credentials = registry.credentialsOf('docs');
    expect(credentials.token()).toBeNull();
    await credentials.prepare!();
    await credentials.prepare!();
    expect(credentials.token()).toBe('tok-1');
    expect(readSecret).toHaveBeenCalledTimes(1);
    expect(registry.credentialsOf('docs')).toBe(credentials);
  });

  it('reads the token again when the host refused the one in hand', async () => {
    const { registry, secrets } = build([record({ key: 'docs' })], { 'repository/docs': 'tok-1' });
    await registry.load();
    const credentials = registry.credentialsOf('docs');
    await credentials.prepare!();
    secrets['repository/docs'] = 'tok-2';
    await credentials.prepare!({ refused: true });
    expect(credentials.token()).toBe('tok-2');
  });

  it('has no token for a repository that names none', async () => {
    const { registry, readSecret } = build([record({ key: 'notes', source: 'managed', url: null, credentialRef: null })]);
    await registry.load();
    const credentials = registry.credentialsOf('notes');
    await credentials.prepare!();
    expect(credentials.token()).toBeNull();
    expect(readSecret).not.toHaveBeenCalled();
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
