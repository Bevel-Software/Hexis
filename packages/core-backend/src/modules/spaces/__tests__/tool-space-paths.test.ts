import { describe, expect, it } from 'vitest';
import { resolveSpacePath, spacePathOf, type DefaultBranches, type SpaceView } from '../space-paths.js';
import { toWorkspaceArgs, withOutwardPaths } from '../tool-space-paths.js';

/**
 * What an agent passes to a file tool, and what the handler is given: the
 * first spaces unchanged, a space with its own repository on that
 * repository's branch at a path from its root, and back.
 */

const space = (over: Partial<SpaceView>): SpaceView => ({
  id: over.name ?? 'id',
  app: 'knowledge',
  name: 'KnowledgeBase',
  kind: 'space',
  repositoryKey: 'primary',
  folder: 'KnowledgeBase',
  formerNames: [],
  ...over,
});

const MINE_ID = '0b6c2a6e-6d3f-4c9a-9a4e-3f1f2f0c7d11';

const SPACES: SpaceView[] = [
  space({}),
  space({ name: 'Handbook', repositoryKey: 'handbook', folder: '' }),
  space({ name: 'Guides', repositoryKey: 'docs', folder: 'guides' }),
  space({ name: 'Reference', repositoryKey: 'docs', folder: 'reference/v2' }),
  space({ id: MINE_ID, name: 'Mine', kind: 'personal', repositoryKey: null, folder: '' }),
];

const defaults: DefaultBranches = {
  defaultBranchName: 'main',
  defaultBranchOfRepository: (key) => (key === 'docs' ? '~docs~trunk' : key === 'handbook' ? '~handbook~main' : ''),
};

const directory = {
  resolve: (branch: string, path: string) => resolveSpacePath(SPACES, defaults, branch, path),
  spacePathOf: (repositoryKey: string, path: string) => spacePathOf(SPACES, repositoryKey, path),
};

const KB = 'knowledge-base';
const run = (args: Record<string, unknown>, skip?: (value: string) => boolean) => toWorkspaceArgs(directory, KB, args, { skip });

describe('toWorkspaceArgs', () => {
  it('leaves a call in a first space exactly as it is, and answers the root on no branch', () => {
    const inSpace = `${KB}/KnowledgeBase/a.md`;
    const call = run({ branch: '~primary~main', path: inSpace });
    expect(call).toMatchObject({ args: { branch: '~primary~main', path: inSpace }, branch: '~primary~main', same: true });
    expect(call.outward(inSpace)).toBe(inSpace);
    // The root is in no repository: its answer is the spaces, on no branch.
    const root = run({ branch: '~primary~main', path: KB });
    expect(root).toMatchObject({ args: { branch: '', path: KB }, branch: '', same: false });
    expect(root.outward(KB)).toBe(KB);
  });

  it('refuses a path in no space, on the default branch and on a draft of any repository, in every path input', () => {
    const refusal = 'There is no space named "roles.yaml". A path starts with the name of a space; list the root to see the spaces.';
    for (const branch of ['~primary~main', 'main', 'alice/x', '~primary~alice/x', '~docs~alice/x']) {
      expect(() => run({ branch, path: `${KB}/roles.yaml` })).toThrow(refusal);
      expect(() => run({ branch, path: `${KB}/Agents/x.md` })).toThrow('There is no space named "Agents".');
      // A space path before it on a branch of another repository is refused for that first.
      if (!branch.startsWith('~docs~')) expect(() => run({ branch, src: `${KB}/KnowledgeBase/a.md`, dest: `${KB}/roles.yaml` })).toThrow(refusal);
      expect(() => run({ branch, src: `${KB}/roles.yaml`, dest: `${KB}/KnowledgeBase/a.md` })).toThrow(refusal);
      expect(() => run({ branch, destination: `${KB}/roles.yaml` })).toThrow(refusal);
      expect(() => run({ branch, files: [{ path: `${KB}/roles.yaml` }, { path: `${KB}/KnowledgeBase/a.md` }] })).toThrow(refusal);
    }
  });

  it('leaves a tmp ref it is told to skip, and a node address, to the caller', () => {
    const skip = (value: string) => value.startsWith('__tmp__/') || value.startsWith(`${KB}/Nodes/`);
    expect(run({ branch: 'main', src: '__tmp__/x.bin', dest: `${KB}/KnowledgeBase/x.bin` }, skip).args.src).toBe('__tmp__/x.bin');
    expect(run({ branch: 'main', path: `${KB}/Nodes/Person/p1` }, skip)).toMatchObject({ args: { path: `${KB}/Nodes/Person/p1` }, same: true });
  });

  it('turns no answered path of the first repository that is in no space', () => {
    const { outward } = run({ branch: '~primary~main', path: `${KB}/KnowledgeBase/a.md` });
    expect(outward(`${KB}/roles.yaml`)).toBe(`${KB}/roles.yaml`);
    expect(outward(`${KB}/KnowledgeBase/a.md`)).toBe(`${KB}/KnowledgeBase/a.md`);
  });

  it('runs a call in a space with its own repository on that repository, at the path from its root', () => {
    const call = run({ branch: 'main', path: `${KB}/Handbook/Onboarding/day-1.md`, sessionId: 's' });
    expect(call.args).toEqual({ branch: '~handbook~main', path: `${KB}/Onboarding/day-1.md`, sessionId: 's' });
    expect(call).toMatchObject({ branch: '~handbook~main', same: false });
    // The space itself is the root of its repository.
    expect(run({ branch: 'main', path: `${KB}/Handbook` }).args.path).toBe(KB);
  });

  it('reads the default branch as the default branch of the space, whatever it is called there, and a draft by its name', () => {
    expect(run({ branch: 'main', path: `${KB}/Guides/a.md` }).args).toEqual({ branch: '~docs~trunk', path: `${KB}/guides/a.md` });
    expect(run({ branch: 'alice/fix', path: `${KB}/Guides/a.md` }).args.branch).toBe('~docs~alice/fix');
    expect(run({ branch: '~docs~alice/fix', path: `${KB}/Reference/api.md` }).args).toEqual({
      branch: '~docs~alice/fix',
      path: `${KB}/reference/v2/api.md`,
    });
  });

  it('answers the paths a handler reports as the agent would pass them', () => {
    const { outward } = run({ branch: 'main', path: `${KB}/Guides` });
    expect(outward(`${KB}/guides/a.md`)).toBe(`${KB}/Guides/a.md`);
    expect(outward(`${KB}/reference/v2/api.md`)).toBe(`${KB}/Reference/api.md`);
    expect(outward(`${KB}/guides`)).toBe(`${KB}/Guides`);
    // In that repository but in no space, and not a workspace path at all: as they came.
    expect(outward(`${KB}/README.md`)).toBe(`${KB}/README.md`);
    expect(outward('__tmp__/upload.bin')).toBe('__tmp__/upload.bin');
  });

  it('turns every path input: source and destination, and each file of a batch', () => {
    expect(run({ branch: 'main', src: `${KB}/Guides/a.md`, dest: `${KB}/Reference/a.md` }).args).toEqual({
      branch: '~docs~trunk',
      src: `${KB}/guides/a.md`,
      dest: `${KB}/reference/v2/a.md`,
    });
    const batch = run({ branch: 'main', files: [{ path: `${KB}/Handbook/a.md`, content: 'a' }, { path: `${KB}/Handbook/b.md`, content: 'b' }, 'odd'] });
    expect(batch.args.files).toEqual([{ path: `${KB}/a.md`, content: 'a' }, { path: `${KB}/b.md`, content: 'b' }, 'odd']);
  });

  it('refuses one call across two repositories, and a branch of another repository', () => {
    expect(() => run({ branch: 'main', src: `${KB}/Handbook/a.md`, dest: `${KB}/Guides/a.md` })).toThrowError(/two different repositories/);
    expect(() => run({ branch: 'main', src: `${KB}/KnowledgeBase/a.md`, dest: `${KB}/Guides/a.md` })).toThrowError(/two different repositories/);
    expect(() => run({ branch: '~docs~alice/fix', path: `${KB}/Handbook/a.md` })).toThrowError(/belongs to another space/);
  });

  it('runs a call in a space that has no repository on the one branch it has, whatever branch is named', () => {
    for (const branch of ['main', 'alice/fix']) {
      const call = run({ branch, path: `${KB}/Mine/notes.md` });
      expect(call.args).toEqual({ branch: `~~${MINE_ID}`, path: `${KB}/notes.md` });
      expect(call.outward(`${KB}/notes.md`)).toBe(`${KB}/Mine/notes.md`);
    }
  });

  it('passes on what is not a path: a skipped value, an empty one, and a call that names no branch', () => {
    const tmp = (value: string) => value.startsWith('__tmp__/');
    expect(run({ branch: 'main', src: '__tmp__/x.bin', dest: `${KB}/Handbook/x.bin` }, tmp).args).toEqual({
      branch: '~handbook~main',
      src: '__tmp__/x.bin',
      dest: `${KB}/x.bin`,
    });
    expect(run({ branch: 'main', path: '' }).args).toEqual({ branch: 'main', path: '' });
    const none = { path: `${KB}/Handbook/a.md` };
    expect(run(none)).toMatchObject({ args: none, branch: null, same: true });
  });

  it('keeps a branch reference as it is when the call names no path', () => {
    expect(run({ branch: '~docs~alice/fix' })).toMatchObject({ args: { branch: '~docs~alice/fix' }, same: true });
  });
});

describe('withOutwardPaths', () => {
  it('turns the values under the named keys, at any depth, and nothing else', () => {
    const outward = (path: string) => path.toUpperCase();
    const when = new Date(0);
    const result = withOutwardPaths(
      { path: 'a/b', content: 'a/b', entries: [{ path: 'c', name: 'c' }, { from: 'd', to: ['e', 'f'] }], count: 2, when, nothing: null },
      new Set(['path', 'from', 'to']),
      outward,
    );
    expect(result).toEqual({ path: 'A/B', content: 'a/b', entries: [{ path: 'C', name: 'c' }, { from: 'D', to: ['E', 'F'] }], count: 2, when, nothing: null });
    expect(result.when).toBe(when);
  });
});
