import { primaryBranch } from '../../../__tests__/branch-refs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PullRequestSummary } from '@bevel-software/platform-shared';

// `proposeChange`'s collaborators, mocked at the module boundary: what is
// pinned here is which change-request write each round makes.
vi.mock('../../git/services/git.api', () => ({
  createBranch: vi.fn(),
  handleApiResponse: vi.fn(),
}));
vi.mock('../../workspace/services/workspace.api', () => ({
  getOrCreateWorkspace: vi.fn(),
  writeFile: vi.fn(),
  deleteFile: vi.fn(),
}));
vi.mock('../../pr/services/pr-open.api', () => ({ openChangeRequest: vi.fn() }));
vi.mock('../../pr/services/pr-edit.api', () => ({ updateChangeRequest: vi.fn() }));
// A person's own space is on no branch: its calls are the spaces module's,
// mocked here, while the rest of that module (where a catalogue path is kept)
// runs as it is.
vi.mock('../../spaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../spaces')>()),
  ensurePersonalSpace: vi.fn(),
  readPersonalFile: vi.fn(),
  savePersonalFile: vi.fn(),
  removePersonalEntry: vi.fn(),
}));

import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { createEmptySkill, proposeChange, removeLibraryItem } from '../services/library.api';
import {
  configureSpaceAddresses,
  ensurePersonalSpace,
  readPersonalFile,
  removePersonalEntry,
  savePersonalFile,
  type SpaceSummary,
} from '../../spaces';
import { createBranch } from '../../git/services/git.api';
import { deleteFile, getOrCreateWorkspace, writeFile } from '../../workspace/services/workspace.api';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import { openChangeRequest } from '../../pr/services/pr-open.api';
import { updateChangeRequest } from '../../pr/services/pr-edit.api';

const existingCr = { number: 42, branch: primaryBranch('suggestions/alice/deploy') } as PullRequestSummary;

const base = {
  skillName: 'deploy',
  repoRelativePath: 'Skills/deploy/SKILL.md',
  content: 'new text',
  userEmail: 'alice@example.com',
  userName: 'Alice',
};

describe('proposeChange', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateWorkspace).mockResolvedValue({
      workspace: { id: 'ws-branch', kbDirName: 'kb' },
    } as Awaited<ReturnType<typeof getOrCreateWorkspace>>);
    vi.mocked(writeFile).mockResolvedValue({} as Awaited<ReturnType<typeof writeFile>>);
  });

  it("a later round's note is APPENDED to the open request's description, never a replacement", async () => {
    const result = await proposeChange({ ...base, existingCr, note: 'Also fix the example.' });

    expect(updateChangeRequest).toHaveBeenCalledTimes(1);
    expect(updateChangeRequest).toHaveBeenCalledWith(42, { appendDescription: 'Also fix the example.' });
    // The append is the whole edit: no title, no full description to overwrite
    // a note or edit that landed meanwhile.
    expect(vi.mocked(updateChangeRequest).mock.calls[0][1]).not.toHaveProperty('description');
    expect(openChangeRequest).not.toHaveBeenCalled();
    expect(createBranch).not.toHaveBeenCalled();
    // The text is committed to the existing request's own branch.
    expect(getOrCreateWorkspace).toHaveBeenCalledWith(primaryBranch('suggestions/alice/deploy'));
    expect(writeFile).toHaveBeenCalledWith('ws-branch', 'kb/Skills/deploy/SKILL.md', 'new text');
    expect(result.branch).toBe(primaryBranch('suggestions/alice/deploy'));
  });

  it('a later round without a note leaves the description alone', async () => {
    await proposeChange({ ...base, existingCr });

    expect(updateChangeRequest).not.toHaveBeenCalled();
    expect(openChangeRequest).not.toHaveBeenCalled();
  });

  it("a first round opens a request carrying the note, and edits nothing", async () => {
    await proposeChange({ ...base, existingCr: null, note: 'Why: the old step is wrong.' });

    expect(openChangeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'Why: the old step is wrong.' }),
    );
    expect(updateChangeRequest).not.toHaveBeenCalled();
  });

  it('a first round in a space of a second repository forks, writes and proposes in that repository', async () => {
    await proposeChange({ ...base, repoRelativePath: 'Kit/deploy/SKILL.md', existingCr: null, homeBranch: SECOND });

    // The suggestion branch is a sibling of the space's branch: in its repository.
    const branch = '~second~suggestions/alice/deploy';
    expect(createBranch).toHaveBeenCalledWith(encodeURIComponent(SECOND), branch, SECOND);
    expect(getOrCreateWorkspace).toHaveBeenCalledWith(branch);
    expect(writeFile).toHaveBeenCalledWith('ws-branch', 'kb/Kit/deploy/SKILL.md', 'new text');
    expect(openChangeRequest).toHaveBeenCalledWith(expect.objectContaining({ sourceBranch: branch, targetBranch: SECOND }));
  });

  it('a first round with no home branch forks the default branch, as before', async () => {
    await proposeChange({ ...base, existingCr: null });
    expect(createBranch).toHaveBeenCalledWith(encodeURIComponent(DEFAULT_BRANCH), primaryBranch('suggestions/alice/deploy'), DEFAULT_BRANCH);
    expect(openChangeRequest).toHaveBeenCalledWith(expect.objectContaining({ targetBranch: DEFAULT_BRANCH }));
  });
});

/** The second repository's default branch; its space `Kit` is its folder `Kit`. */
const SECOND = '~second~main';

describe('a skill made and removed in its own space', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configureSpaces([
      ...firstSpaces().filter((space) => space.name !== 'Skills'),
      spaceFixture({ id: 'sp-team', app: 'skills', name: 'Team Skills', folder: 'Skills' }),
      spaceFixture({ id: 'sp-kit', app: 'skills', name: 'Kit', folder: 'Kit', source: 'hexis', repositoryKey: 'second', defaultBranch: SECOND }),
    ]);
    vi.mocked(getOrCreateWorkspace).mockImplementation(
      async (branch?: string) => ({ workspace: { id: `ws:${branch}`, kbDirName: 'kb' } }) as Awaited<ReturnType<typeof getOrCreateWorkspace>>,
    );
    vi.mocked(writeFile).mockResolvedValue({} as Awaited<ReturnType<typeof writeFile>>);
  });

  const who = { userEmail: 'alice@example.com', userName: 'Alice' };

  it('lands a new skill in the folder of a space named unlike it, on the default branch', async () => {
    const made = await createEmptySkill({ name: 'deploy', parentPath: 'Team Skills/ops', canWrite: true, ...who });
    expect(made).toEqual({
      repoRelativePath: 'Skills/ops/deploy/SKILL.md',
      workspacePath: 'kb/Skills/ops/deploy/SKILL.md',
      branch: DEFAULT_BRANCH,
      direct: true,
    });
    expect(writeFile).toHaveBeenCalledWith(`ws:${DEFAULT_BRANCH}`, 'kb/Skills/ops/deploy/SKILL.md', expect.any(String), { ifAbsent: true });
  });

  it('lands a new skill of a second repository on its branch', async () => {
    const made = await createEmptySkill({ name: 'deploy', parentPath: 'Kit/ops', canWrite: true, ...who });
    expect(made).toMatchObject({ repoRelativePath: 'Kit/ops/deploy/SKILL.md', branch: SECOND, direct: true });
    expect(getOrCreateWorkspace).toHaveBeenCalledWith(SECOND);
  });

  it('proposes a new skill it may not write in its own repository', async () => {
    const made = await createEmptySkill({ name: 'deploy', parentPath: 'Kit/ops', canWrite: false, ...who });
    expect(made.direct).toBe(false);
    expect(made.branch).toBe('~second~suggestions/alice/deploy');
    expect(openChangeRequest).toHaveBeenCalledWith(expect.objectContaining({ targetBranch: SECOND }));
  });

  /** Alice's own Skills and Tools space (D121). */
  const OWN = { id: 'ps-alice', app: 'skills', name: "Alice's Skills and Tools" } as SpaceSummary;

  it('lands a personal skill in the person\'s own space, on no branch, opened at its /personal address', async () => {
    vi.mocked(ensurePersonalSpace).mockResolvedValue(OWN);
    vi.mocked(readPersonalFile).mockRejectedValue(new Error('not found'));
    vi.mocked(savePersonalFile).mockResolvedValue();
    const made = await createEmptySkill({ name: 'notes', personal: true, ...who });
    expect(made).toEqual({
      repoRelativePath: 'notes/SKILL.md',
      workspacePath: '',
      branch: '',
      direct: true,
      address: '/personal/skills/notes/SKILL.md',
    });
    expect(ensurePersonalSpace).toHaveBeenCalledWith('skills');
    expect(savePersonalFile).toHaveBeenCalledWith('ps-alice', 'notes/SKILL.md', expect.stringContaining('notes'));
    // Nothing goes through a workspace or a change request.
    expect(getOrCreateWorkspace).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(openChangeRequest).not.toHaveBeenCalled();
  });

  it('refuses a personal skill of a name the person already has, and writes nothing', async () => {
    vi.mocked(ensurePersonalSpace).mockResolvedValue(OWN);
    vi.mocked(readPersonalFile).mockResolvedValue({ content: '# notes\n', version: 1 });
    await expect(createEmptySkill({ name: 'notes', personal: true, ...who })).rejects.toThrow('You already have a skill named notes.');
    expect(savePersonalFile).not.toHaveBeenCalled();
  });

  it('refuses a folder that no space holds, writing nothing', async () => {
    await expect(createEmptySkill({ name: 'x', parentPath: 'Nowhere/ops', canWrite: true, ...who })).rejects.toThrow('in no space');
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('removes an item by its catalogue path, on its space branch', async () => {
    await removeLibraryItem('Kit/ops/deploy');
    expect(deleteFile).toHaveBeenCalledWith(`ws:${SECOND}`, 'kb/Kit/ops/deploy');
    await removeLibraryItem('Team Skills/ops/deploy');
    expect(deleteFile).toHaveBeenLastCalledWith(`ws:${DEFAULT_BRANCH}`, 'kb/Skills/ops/deploy');
    await expect(removeLibraryItem('Nowhere/x')).rejects.toThrow('in no space');
  });

  it('removes an item of the person\'s own space there, by its path inside it, with no workspace', async () => {
    configureSpaceAddresses({ personal: [OWN] });
    try {
      vi.mocked(removePersonalEntry).mockResolvedValue();
      await removeLibraryItem("Alice's Skills and Tools/notes");
      expect(removePersonalEntry).toHaveBeenCalledWith('ps-alice', 'notes');
      expect(getOrCreateWorkspace).not.toHaveBeenCalled();
      expect(deleteFile).not.toHaveBeenCalled();
    } finally {
      configureSpaceAddresses({ personal: [] });
    }
  });
});
