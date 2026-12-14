import { describe, it, expect } from 'vitest';
import { gitArgsWithBranchNames, looksLikeBranchRefPrefix } from '../git-branch-args.js';
import { PRIMARY_REPOSITORY_KEY, branchRefFor } from '../workspace-id.js';

const docs = (branch: string) => branchRefFor('docs', branch);

describe('gitArgsWithBranchNames', () => {
  it('gives git the branch name wherever a reference can stand', () => {
    const cases: Array<[string[], string[]]> = [
      [['checkout', docs('main')], ['checkout', 'main']],
      [['rev-parse', `refs/remotes/origin/${docs('alice/x')}`], ['rev-parse', 'refs/remotes/origin/alice/x']],
      [['rev-parse', `origin/${docs('main')}^{commit}`], ['rev-parse', 'origin/main^{commit}']],
      [['push', 'origin', `HEAD:refs/heads/${docs('main')}`], ['push', 'origin', 'HEAD:refs/heads/main']],
      [['push', 'origin', `${docs('a')}:${docs('b')}`], ['push', 'origin', 'a:b']],
      [['fetch', 'origin', `+refs/heads/${docs('a')}:refs/remotes/origin/${docs('a')}`], ['fetch', 'origin', '+refs/heads/a:refs/remotes/origin/a']],
      [['log', `${docs('a')}..${docs('b')}`], ['log', 'a..b']],
      [['log', `${docs('a')}...origin/${docs('b')}`], ['log', 'a...origin/b']],
      [['rev-list', `^${docs('a')}`, docs('b')], ['rev-list', '^a', 'b']],
      [['worktree', 'add', '-B', docs('main'), '/w/x', `origin/${docs('main')}`], ['worktree', 'add', '-B', 'main', '/w/x', 'origin/main']],
      [['branch', `--set-upstream-to=origin/${docs('main')}`], ['branch', '--set-upstream-to=origin/main']],
      [['-c', 'core.quotepath=off', 'merge', '--no-ff', docs('alice/x')], ['-c', 'core.quotepath=off', 'merge', '--no-ff', 'alice/x']],
    ];
    for (const [given, expected] of cases) expect(gitArgsWithBranchNames('docs', given)).toEqual(expected);
  });

  it('still converts after -- for the commands whose -- does not start paths', () => {
    expect(gitArgsWithBranchNames('docs', ['branch', '-D', '--', docs('alice/x')])).toEqual(['branch', '-D', '--', 'alice/x']);
    expect(gitArgsWithBranchNames('docs', ['merge', '--no-ff', '--', docs('alice/x')])).toEqual(['merge', '--no-ff', '--', 'alice/x']);
  });

  it('leaves folders and addresses alone: a working copy is named by its workspace id', () => {
    const folders = [
      '/data/workspaces/~docs~main/knowledge-base',
      'C:/data/workspaces/~docs~main/knowledge-base',
      'C:\\data\\workspaces\\~docs~main\\knowledge-base',
      '../~docs~main/knowledge-base',
      './~docs~main',
      'file:///data/.kb-repositories/docs/~docs~x.git',
      'https://example.test/~docs~/repo.git',
    ];
    for (const folder of folders) {
      expect(gitArgsWithBranchNames('docs', ['worktree', 'add', '-B', docs('main'), folder, `origin/${docs('main')}`])).toEqual([
        'worktree', 'add', '-B', 'main', folder, 'origin/main',
      ]);
      expect(gitArgsWithBranchNames('docs', ['push', '--quiet', folder, `${docs('a')}:${docs('a')}`])).toEqual(['push', '--quiet', folder, 'a:a']);
      expect(gitArgsWithBranchNames('docs', ['rev-parse', `--git-dir=${folder}`, docs('a')])).toEqual(['rev-parse', `--git-dir=${folder}`, 'a']);
    }
  });

  it('leaves the values of global options alone', () => {
    expect(gitArgsWithBranchNames('docs', ['-C', '~docs~main', '-c', 'x.y=~docs~z', 'checkout', docs('main')])).toEqual([
      '-C', '~docs~main', '-c', 'x.y=~docs~z', 'checkout', 'main',
    ]);
  });

  it('leaves revision arithmetic alone', () => {
    const args = ['rev-parse', 'HEAD~2', 'main~1^2', 'HEAD~2~1', `${docs('main')}~3`];
    expect(gitArgsWithBranchNames('docs', args)).toEqual(['rev-parse', 'HEAD~2', 'main~1^2', 'HEAD~2~1', 'main~3']);
  });

  it('leaves paths alone: after --, and after the colon of a revision', () => {
    expect(gitArgsWithBranchNames('docs', ['log', docs('main'), '--', 'dir/~docs~notes.md'])).toEqual([
      'log',
      'main',
      '--',
      'dir/~docs~notes.md',
    ]);
    expect(gitArgsWithBranchNames('docs', ['show', `origin/${docs('main')}:dir/~docs~notes.md`])).toEqual([
      'show',
      'origin/main:dir/~docs~notes.md',
    ]);
  });

  it('leaves free text alone', () => {
    expect(gitArgsWithBranchNames('docs', ['commit', '-m', '~docs~ is a fine way to start a message'])).toEqual([
      'commit',
      '-m',
      '~docs~ is a fine way to start a message',
    ]);
    expect(gitArgsWithBranchNames('docs', ['merge', '-m', `Merge ${docs('a')}`, docs('a')])).toEqual(['merge', '-m', `Merge ${docs('a')}`, 'a']);
  });

  it('touches only the references of the repository the command runs in', () => {
    const args = ['rev-parse', branchRefFor('skills', 'main')];
    expect(gitArgsWithBranchNames('docs', args)).toEqual(args);
  });

  it('leaves another repository alone in the first repository and ignores an invalid key', () => {
    const args = ['checkout', docs('main')];
    expect(gitArgsWithBranchNames(PRIMARY_REPOSITORY_KEY, args)).toEqual(args);
    expect(gitArgsWithBranchNames('Not A Key', args)).toEqual(args);
  });

  it('strips the first repository prefix too', () => {
    const ref = branchRefFor(PRIMARY_REPOSITORY_KEY, 'alice/a');
    expect(gitArgsWithBranchNames(PRIMARY_REPOSITORY_KEY, ['checkout', ref])).toEqual(['checkout', 'alice/a']);
    expect(gitArgsWithBranchNames(PRIMARY_REPOSITORY_KEY, ['push', 'origin', `HEAD:refs/heads/${ref}`])).toEqual(['push', 'origin', 'HEAD:refs/heads/alice/a']);
  });

  it('does not change the list it was given', () => {
    const args = ['checkout', docs('main')];
    gitArgsWithBranchNames('docs', args);
    expect(args).toEqual(['checkout', docs('main')]);
  });
});

describe('looksLikeBranchRefPrefix', () => {
  it('recognises a path segment that starts like a reference', () => {
    for (const segment of ['~docs~notes.md', '~a~', '~docs-site~x']) expect(looksLikeBranchRefPrefix(segment)).toBe(true);
  });

  it('lets ordinary names through, tildes included', () => {
    for (const segment of ['notes.md', '~$report.docx', 'backup~', '~notes', '~Docs~x', 'a~docs~b', '~~x']) {
      expect(looksLikeBranchRefPrefix(segment)).toBe(false);
    }
  });
});
