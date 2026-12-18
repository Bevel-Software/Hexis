import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const api = vi.hoisted(() => ({
  listSkills: vi.fn(),
  getSkill: vi.fn(),
  listPendingSkills: vi.fn(),
  listToolSecrets: vi.fn(),
  listPendingTools: vi.fn(),
  fetchFileAccessBatch: vi.fn(),
  listOpenChangeRequests: vi.fn(),
  listMyChangeRequests: vi.fn(),
}));
vi.mock('../../services/library.api', () => ({
  listSkills: api.listSkills,
  getSkill: api.getSkill,
  listPendingSkills: api.listPendingSkills,
}));
vi.mock('../../../secrets-vault/services/tool-secrets.api', () => ({ listToolSecrets: api.listToolSecrets }));
vi.mock('../../services/tools.api', () => ({ listPendingTools: api.listPendingTools }));
vi.mock('../../../access/api', () => ({ fetchFileAccessBatch: api.fetchFileAccessBatch }));
vi.mock('../../../change-requests/services/change-requests.api', () => ({
  listOpenChangeRequests: api.listOpenChangeRequests,
  listMyChangeRequests: api.listMyChangeRequests,
}));

import { useLibraryData } from '../useLibraryData';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';

const SKILL = { name: 'deploy', description: '', path: 'Skills/Eng/deploy' };

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.listSkills.mockResolvedValue([SKILL]);
  api.getSkill.mockResolvedValue({ allowedTools: [] });
  api.listPendingSkills.mockResolvedValue([]);
  api.listToolSecrets.mockResolvedValue([]);
  api.listPendingTools.mockResolvedValue([]);
  api.fetchFileAccessBatch.mockResolvedValue({ results: {} });
  api.listOpenChangeRequests.mockResolvedValue([]);
  api.listMyChangeRequests.mockResolvedValue([]);
});

/**
 * The library is re-read after every access edit, credential save and
 * change-request event, and a load is many round trips. Only the FIRST load
 * is loud; a reload keeps what is on screen until the new answer lands —
 * closing a Manage access dialog that changed nothing used to blank the page
 * to "Loading the library…" for as long as the re-read took.
 */
describe('useLibraryData', () => {
  it('the first load is loud, a reload is quiet: the catalog stays until the new answer lands', async () => {
    const { result } = renderHook(() => useLibraryData());
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.skills).toEqual([SKILL]);

    // The reload's answer is held back.
    let answer!: (skills: typeof SKILL[]) => void;
    api.listSkills.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    act(() => result.current.reload());
    expect(result.current.loading).toBe(false);
    expect(result.current.refreshing).toBe(true);
    expect(result.current.skills).toEqual([SKILL]);

    await act(async () => answer([]));
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(result.current.skills).toEqual([]);
    expect(result.current.loading).toBe(false);
  });

  it('a retry after a FAILED first load is loud again: there is nothing on screen to keep', async () => {
    api.listSkills.mockRejectedValueOnce(new Error('network down'));
    const { result } = renderHook(() => useLibraryData());
    await waitFor(() => expect(result.current.error).toBe('network down'));
    expect(result.current.loading).toBe(false);
    act(() => result.current.reload());
    expect(result.current.loading).toBe(true);
    expect(result.current.error).toBeNull();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.skills).toEqual([SKILL]);
  });

  it('a reload that fails keeps the catalog and reports the error, without going loud', async () => {
    const { result } = renderHook(() => useLibraryData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    api.listSkills.mockRejectedValueOnce(new Error('network down'));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error).toBe('network down'));
    expect(result.current.loading).toBe(false);
    expect(result.current.refreshing).toBe(false);
    expect(result.current.skills).toEqual([SKILL]);
  });
});

/**
 * "Owned by me" and the write verdicts are asked where each item is kept: on
 * its space's default branch, at its path from that repository's root. Asked
 * of the first repository alone, a skill of a personal space (kept in the
 * database, in no repository) or of a space whose name is not its folder was
 * never the caller's: the shelf listed it and "Owned by me" counted none.
 */
describe('useLibraryData: each verdict is asked in the space that holds the item', () => {
  const MINE = spaceFixture({
    id: 'sp-mine',
    app: 'skills',
    name: "Gus's Skills and Tools",
    kind: 'personal',
    source: 'database',
    repositoryKey: null,
    defaultBranch: '~~sp-mine',
    folder: '',
    owned: true,
  });
  const RENAMED = spaceFixture({ id: 'sp-team', app: 'skills', name: 'Team Skills', folder: 'team-skills' });
  const main = firstSpaces()[0]!.defaultBranch;

  const DEPLOY = { name: 'deploy', description: '', path: 'Skills/Eng/deploy' };
  const NOTES = { name: 'notes', description: '', path: "Gus's Skills and Tools/notes" };
  const REVIEW = { name: 'review', description: '', path: 'Team Skills/review' };
  const STRAY = { name: 'stray', description: '', path: 'Nowhere/stray' };
  const TOOL = { slug: 'crm', path: "Gus's Skills and Tools/crm.tool" };

  /** The server, as the batch route answers: the paths it was given, each judged in the workspace named. */
  const yes: Record<string, string[]> = {
    [main]: ['Skills/Eng/deploy/SKILL.md', 'team-skills/review/SKILL.md'],
    '~~sp-mine': ['notes/SKILL.md', 'crm.tool'],
  };
  const answerAsTheServer = () =>
    api.fetchFileAccessBatch.mockImplementation(async (workspaceId: string, paths: string[]) => ({
      results: Object.fromEntries(paths.map((p) => [p, (yes[decodeURIComponent(workspaceId)] ?? []).includes(p)])),
    }));

  beforeEach(() => {
    configureSpaces([...firstSpaces(), MINE, RENAMED]);
    api.listSkills.mockResolvedValue([DEPLOY, NOTES, REVIEW, STRAY]);
    api.listToolSecrets.mockResolvedValue([TOOL]);
    answerAsTheServer();
  });
  afterEach(() => configureSpaces(firstSpaces()));

  it("a personal space's skill and tool are the caller's own, like one of the first repository", async () => {
    const { result } = renderHook(() => useLibraryData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect([...result.current.ownedSkills].sort()).toEqual(['deploy', 'notes', 'review']);
    expect([...result.current.writableSkills].sort()).toEqual(['deploy', 'notes', 'review']);
    expect([...result.current.ownedTools]).toEqual(['crm']);
  });

  it('asks each workspace only about its own paths, from the repository root, and nothing about a path in no space', async () => {
    const { result } = renderHook(() => useLibraryData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const asked = api.fetchFileAccessBatch.mock.calls.map(([ws, paths, verb]) => [decodeURIComponent(ws as string), paths, verb]);
    expect(asked).toContainEqual([main, ['Skills/Eng/deploy/SKILL.md', 'team-skills/review/SKILL.md'], 'owner']);
    expect(asked).toContainEqual(['~~sp-mine', ['notes/SKILL.md', 'crm.tool'], 'owner']);
    expect(asked).toContainEqual([main, ['Skills/Eng/deploy/SKILL.md', 'team-skills/review/SKILL.md'], 'write']);
    expect(asked).toContainEqual(['~~sp-mine', ['notes/SKILL.md'], 'write']);
    expect(asked).toHaveLength(4);
    // In no space: no workspace to ask, and no verdict (fail closed).
    expect(result.current.ownedSkills.has('stray')).toBe(false);
    expect(result.current.writableSkills.has('stray')).toBe(false);
  });

  it('a workspace that cannot answer leaves its items closed and the others standing', async () => {
    api.fetchFileAccessBatch.mockImplementation(async (workspaceId: string, paths: string[]) => {
      if (decodeURIComponent(workspaceId) === main) throw new Error('not on this disk yet');
      return { results: Object.fromEntries(paths.map((p) => [p, true])) };
    });
    const { result } = renderHook(() => useLibraryData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect([...result.current.ownedSkills]).toEqual(['notes']);
    expect([...result.current.ownedTools]).toEqual(['crm']);
  });

  it('a space of more than 500 items is asked in slices of 500, one after another', async () => {
    const many = Array.from({ length: 501 }, (_, i) => ({ name: `s${i}`, description: '', path: `Skills/s${i}` }));
    api.listSkills.mockResolvedValue(many);
    api.listToolSecrets.mockResolvedValue([]);
    api.fetchFileAccessBatch.mockImplementation(async (_ws: string, paths: string[]) => ({
      results: Object.fromEntries(paths.map((p) => [p, true])),
    }));
    const { result } = renderHook(() => useLibraryData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const owner = api.fetchFileAccessBatch.mock.calls.filter(([, , verb]) => verb === 'owner');
    expect(owner.map(([, paths]) => (paths as string[]).length)).toEqual([500, 1]);
    expect(result.current.ownedSkills.size).toBe(501);
  });
});
