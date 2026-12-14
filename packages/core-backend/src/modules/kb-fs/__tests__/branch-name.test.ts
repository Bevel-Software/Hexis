import { describe, it, expect } from 'vitest';
import { currentBranchModel, isProtectedBranch } from '@bevel-software/platform-shared';
import {
  assertValidBranchName,
  assertValidRelativePath,
} from '../branch-name.js';
import { BranchNameError, VersionControlValidationError } from '../../../shared/domain-errors.js';

describe('assertValidBranchName', () => {
  it.each([
    'ali-raza/add-owner',
    'feature/x',
    'fix_123',
    'v1.2.3',
    'main',
    'release-2026.04',
  ])('accepts %s', (name) => {
    expect(() => assertValidBranchName(name)).not.toThrow();
  });

  it.each([
    ['empty', ''],
    ['leading dash', '-dangerous'],
    ['semicolon', 'foo;rm -rf /'],
    ['backtick', 'foo`whoami`'],
    ['space', 'foo bar'],
    ['double dot', 'foo..bar'],
    ['trailing slash', 'foo/'],
    ['trailing dot', 'foo.'],
    ['trailing .lock', 'foo.lock'],
    ['double slash', 'foo//bar'],
    ['ref expansion', 'HEAD@{0}'],
    ['null byte', 'foo\x00bar'],
    ['newline', 'foo\nbar'],
    ['path traversal', '../../etc/passwd'],
  ])('rejects %s (%s)', (_label, name) => {
    expect(() => assertValidBranchName(name)).toThrow(BranchNameError);
  });

  it.each(['~docs~main', '~docs~alice/x', '~my-skills-2~release-2026.04'])(
    'accepts %s, a branch of another repository',
    (ref) => {
      expect(() => assertValidBranchName(ref)).not.toThrow();
    },
  );

  it.each([
    ['no branch after the key', '~docs~'],
    ['a key that is none', '~Docs~main'],
    ['an unclosed key', '~docs'],
    ['a tilde in the branch', '~docs~ma~in'],
    ['a bad branch after the key', '~docs~foo..bar'],
    ['a tilde in a plain name', 'main~1'],
  ])('rejects %s (%s)', (_label, ref) => {
    expect(() => assertValidBranchName(ref)).toThrow(BranchNameError);
  });
});

describe('assertValidRelativePath and names that look like a branch of another repository', () => {
  it.each(['~docs~notes.md', 'Docs/~docs~notes.md', '~a~/x.md'])('rejects %s', (p) => {
    expect(() => assertValidRelativePath(p)).toThrow(VersionControlValidationError);
  });

  it.each(['~$report.docx', 'Docs/backup~', 'Docs/~notes.md', 'a~docs~b.md'])('accepts %s', (p) => {
    expect(() => assertValidRelativePath(p)).not.toThrow();
  });
});

describe('assertValidRelativePath', () => {
  it.each([
    'Knowledge/Foo.md',
    'NodeTypes/Process.md',
    'scripts/generate-mermaid.js',
    'a/b/c/d.md',
    'file-with-dash.md',
    // Pathspec glob characters used to be rejected here, but `GitService.git()`
    // now sets `GIT_LITERAL_PATHSPECS=1` on every git subprocess, so KB files
    // arriving with bracketed prefixes (`[Approved]`, `[New]`, `[Updated …]`)
    // or other glob metacharacters round-trip through commit cleanly.
    '[Approved] Handbook_Order archive.docx',
    'Handbook/[New] Handbook_E-Invoicing DE.docx',
    'Handbook/[Updated 03.09.2025] Handbook_How to search_Detail page.docx',
    'docs/wildcard*name.md',
    'docs/question?name.md',
    'docs/bang!name.md',
  ])('accepts %s', (p) => {
    expect(() => assertValidRelativePath(p)).not.toThrow();
  });

  it.each([
    ['empty', ''],
    ['absolute unix', '/etc/passwd'],
    ['windows drive', 'C:/Users/a'],
    ['parent segment', '../etc/passwd'],
    ['nested parent', 'a/../b'],
    ['current segment', 'a/./b'],
    ['null byte', 'a\x00b'],
    // A line break is not merely an unwritable name: git's `cat-file --batch`
    // reads one `<ref>:<path>` object name per LINE, so a path carrying one
    // is two specs and git answers about the first — under the gates that were
    // asked about the whole string. Every other control character goes with
    // them, matching what the shared `validateFilename` has always refused.
    ['line feed', 'Docs/secret.md\nzzz'],
    ['carriage return', 'Docs/secret.md\rzzz'],
    ['tab', 'Docs/a\tb.md'],
    ['escape', 'Docs/a\u001Bb.md'],
    ['delete', 'Docs/a\u007Fb.md'],
    ['leading dash', '-afile'],
  ])('rejects %s (%s)', (_label, p) => {
    expect(() => assertValidRelativePath(p)).toThrow(VersionControlValidationError);
  });
});

describe('isProtectedBranch', () => {
  it('protects the default branch, target-company-state, and no other long-lived branch', () => {
    expect(isProtectedBranch(currentBranchModel(), 'target-company-state')).toBe(true);
    // Only the default branch is protected (D124).
    expect(isProtectedBranch(currentBranchModel(), 'current-company-state')).toBe(false);
  });
  it('does not protect user branches', () => {
    expect(isProtectedBranch(currentBranchModel(), 'ali-raza/add-owner')).toBe(false);
    expect(isProtectedBranch(currentBranchModel(), 'main')).toBe(false);
    expect(isProtectedBranch(currentBranchModel(), 'develop')).toBe(false);
  });
});
