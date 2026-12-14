import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_KB_LAYOUT,
  UNCONFIGURED_BRANCH_MODEL,
  resolveBranchModel,
  type BranchModel,
} from '@bevel-software/platform-shared';
import { KbContext } from '../kb-context.js';
import { workspaceIdForBranch } from '../workspace-id.js';

/**
 * One map of default branches for every repository: the first repository's
 * entry comes from the settings' branch model, every other from
 * `applyRepositories`. A branch is protected exactly when it is the default
 * branch of its own repository; a protected-branches list in a model counts
 * for nothing beyond its default.
 */

const configured = (model: BranchModel): KbContext =>
  new KbContext('knowledge-base', resolveBranchModel(model), DEFAULT_KB_LAYOUT);

const unconfigured = (): KbContext =>
  new KbContext(
    'knowledge-base',
    KbContext.branchModelOrUnconfigured({ defaultBranch: '', protectedBranches: [] }),
    DEFAULT_KB_LAYOUT,
  );

describe('KbContext built with a branch model', () => {
  it('holds the first repository\'s default branch, protected, as a reference and in git names', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    expect(kb.isBranchModelConfigured()).toBe(true);
    expect(kb.defaultBranch).toBe('~primary~main');
    expect(kb.defaultBranchOfRepository('primary')).toBe('~primary~main');
    expect(kb.branchModel.defaultBranch).toBe('main');
    expect([...kb.branchModel.protectedBranches]).toEqual(['main']);
    expect([...kb.protectedBranches]).toEqual(['~primary~main']);
    expect(kb.defaultBranches()).toEqual(['~primary~main']);
    expect(kb.defaultWorkspaceId()).toBe(workspaceIdForBranch('~primary~main'));
  });

  it('ignores a second protected branch in the model: only the default is protected', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main', 'release'] });
    expect(kb.isProtectedBranch('~primary~main')).toBe(true);
    expect(kb.isProtectedBranch('~primary~release')).toBe(false);
    expect(kb.isDefaultBranch('~primary~release')).toBe(false);
    expect([...kb.branchModel.protectedBranches]).toEqual(['main']);
    expect([...kb.protectedBranches]).toEqual(['~primary~main']);
  });

  it('never protects a draft of the first repository, and always its default branch', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    expect(kb.isProtectedBranch('~primary~main')).toBe(true);
    for (const draft of ['~primary~alice/draft', '~primary~main-copy', '~primary~mai', '~primary~alice/main']) {
      expect(kb.isProtectedBranch(draft)).toBe(false);
    }
    // A name that says no repository is not the first repository's default branch.
    expect(kb.isProtectedBranch('main')).toBe(false);
    expect(kb.isProtectedBranch('')).toBe(false);
    expect(kb.isProtectedBranch(null)).toBe(false);
    expect(kb.isProtectedBranch(undefined)).toBe(false);
  });

  it('answers the default branch of a ref\'s own repository', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    expect(kb.defaultBranchOf('~primary~alice/draft')).toBe('~primary~main');
    expect(kb.isDefaultBranch('~primary~main')).toBe(true);
    expect(kb.isDefaultBranch('~primary~alice/draft')).toBe(false);
    expect(kb.isDefaultBranch(null)).toBe(false);
    expect(kb.defaultBranchOf('~docs~alice/draft')).toBe('');
    expect(kb.defaultBranchOfRepository('docs')).toBe('');
  });
});

describe('KbContext built unconfigured', () => {
  it('knows no default branch and protects nothing', () => {
    const kb = unconfigured();
    expect(kb.isBranchModelConfigured()).toBe(false);
    expect(kb.defaultBranch).toBe('');
    expect(kb.branchModel).toEqual(UNCONFIGURED_BRANCH_MODEL);
    expect([...kb.protectedBranches]).toEqual([]);
    expect(kb.defaultBranches()).toEqual([]);
    expect(kb.defaultBranchOf('~primary~alice/draft')).toBe('');
    expect(kb.isProtectedBranch('~primary~main')).toBe(false);
    expect(kb.isDefaultBranch('~primary~main')).toBe(false);
    expect(kb.defaultWorkspaceId()).toBe('');
  });

  it('applyBranchModel configures it, runs its listeners after the value is in place, and protects only the default', () => {
    const kb = unconfigured();
    const seen: string[] = [];
    kb.onBranchModelApplied(() => seen.push(kb.defaultBranch));
    kb.applyBranchModel({ defaultBranch: 'production', protectedBranches: ['production', 'staging'] });
    expect(seen).toEqual(['~primary~production']);
    expect(kb.isBranchModelConfigured()).toBe(true);
    expect(kb.branchModel.defaultBranch).toBe('production');
    expect([...kb.branchModel.protectedBranches]).toEqual(['production']);
    expect([...kb.protectedBranches]).toEqual(['~primary~production']);
    expect(kb.isProtectedBranch('~primary~production')).toBe(true);
    expect(kb.isProtectedBranch('~primary~staging')).toBe(false);
    expect(kb.defaultWorkspaceId()).toBe(workspaceIdForBranch('~primary~production'));
  });
});

describe('KbContext.applyBranchModel', () => {
  it('moves the first repository\'s default: the old one is an ordinary branch now', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    kb.applyBranchModel({ defaultBranch: 'trunk', protectedBranches: ['trunk'] });
    expect(kb.isProtectedBranch('~primary~trunk')).toBe(true);
    expect(kb.isProtectedBranch('~primary~main')).toBe(false);
    expect(kb.defaultBranches()).toEqual(['~primary~trunk']);
  });

  it('keeps every other repository', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    kb.applyRepositories(new Map([['docs', 'trunk']]));
    kb.applyBranchModel({ defaultBranch: 'live', protectedBranches: ['live'] });
    expect(kb.defaultBranchOfRepository('docs')).toBe('~docs~trunk');
    expect(kb.isProtectedBranch('~docs~trunk')).toBe(true);
    expect(kb.defaultBranches()).toEqual(['~primary~live', '~docs~trunk']);
  });

  it('throws on an invalid model and changes nothing, nor runs its listeners', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    kb.applyRepositories(new Map([['docs', 'trunk']]));
    const listener = vi.fn();
    kb.onBranchModelApplied(listener);
    const invalid: BranchModel[] = [
      { defaultBranch: '', protectedBranches: ['main'] },
      { defaultBranch: 'other', protectedBranches: [] },
      { defaultBranch: 'other', protectedBranches: ['main'] },
    ];
    for (const model of invalid) expect(() => kb.applyBranchModel(model)).toThrow();
    expect(listener).not.toHaveBeenCalled();
    expect(kb.defaultBranch).toBe('~primary~main');
    expect(kb.isProtectedBranch('~primary~main')).toBe(true);
    expect(kb.isProtectedBranch('~primary~other')).toBe(false);
    expect(kb.defaultBranches()).toEqual(['~primary~main', '~docs~trunk']);
  });

  it('throws on an invalid model while unconfigured and stays unconfigured', () => {
    const kb = unconfigured();
    const listener = vi.fn();
    kb.onBranchModelApplied(listener);
    expect(() => kb.applyBranchModel({ defaultBranch: 'main', protectedBranches: ['release'] })).toThrow();
    expect(listener).not.toHaveBeenCalled();
    expect(kb.isBranchModelConfigured()).toBe(false);
    expect(kb.branchModel).toEqual(UNCONFIGURED_BRANCH_MODEL);
  });
});

describe('KbContext.applyRepositories', () => {
  it('protects the default branch of every other repository, and nothing else of it', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    kb.applyRepositories(new Map([['docs', 'trunk'], ['skills', 'main']]));
    expect(kb.isProtectedBranch('~docs~trunk')).toBe(true);
    expect(kb.isProtectedBranch('~docs~main')).toBe(false);
    expect(kb.isProtectedBranch('~docs~alice/x')).toBe(false);
    expect(kb.isProtectedBranch('~skills~main')).toBe(true);
    // Each repository's default is its own: another repository's name protects nothing here.
    expect(kb.isProtectedBranch('~primary~trunk')).toBe(false);
    expect(kb.defaultBranchOf('~docs~alice/x')).toBe('~docs~trunk');
    expect(kb.isDefaultBranch('~skills~main')).toBe(true);
    // The first repository's model and its protected set stay its own.
    expect([...kb.protectedBranches]).toEqual(['~primary~main']);
    expect(kb.branchModel.defaultBranch).toBe('main');
  });

  it('lists the first repository first, then the others sorted by key', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    kb.applyRepositories(new Map([['zeta', 'z'], ['alpha', 'a'], ['docs', 'trunk']]));
    expect(kb.defaultBranches()).toEqual(['~primary~main', '~alpha~a', '~docs~trunk', '~zeta~z']);
  });

  it('before applyBranchModel: the others are known, the first repository stays unconfigured until the model comes', () => {
    const kb = unconfigured();
    kb.applyRepositories(new Map([['docs', 'trunk']]));
    expect(kb.isBranchModelConfigured()).toBe(false);
    expect(kb.defaultBranch).toBe('');
    expect(kb.branchModel).toEqual(UNCONFIGURED_BRANCH_MODEL);
    expect([...kb.protectedBranches]).toEqual([]);
    expect(kb.isProtectedBranch('~docs~trunk')).toBe(true);
    expect(kb.defaultBranches()).toEqual(['~docs~trunk']);

    kb.applyBranchModel({ defaultBranch: 'main', protectedBranches: ['main'] });
    expect(kb.isBranchModelConfigured()).toBe(true);
    expect(kb.defaultBranches()).toEqual(['~primary~main', '~docs~trunk']);
    expect(kb.isProtectedBranch('~docs~trunk')).toBe(true);
  });

  it('after applyBranchModel: keeps the first repository\'s entry', () => {
    const kb = unconfigured();
    kb.applyBranchModel({ defaultBranch: 'main', protectedBranches: ['main'] });
    kb.applyRepositories(new Map([['docs', 'trunk']]));
    kb.applyRepositories(new Map());
    expect(kb.isBranchModelConfigured()).toBe(true);
    expect(kb.defaultBranch).toBe('~primary~main');
    expect(kb.isProtectedBranch('~primary~main')).toBe(true);
    expect(kb.defaultBranches()).toEqual(['~primary~main']);
  });

  it('ignores an entry for the first repository in the map it is given', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    kb.applyRepositories(new Map([['primary', 'hijack'], ['docs', 'trunk']]));
    expect(kb.defaultBranch).toBe('~primary~main');
    expect(kb.isProtectedBranch('~primary~main')).toBe(true);
    expect(kb.isProtectedBranch('~primary~hijack')).toBe(false);
    expect(kb.branchModel.defaultBranch).toBe('main');
    expect(kb.defaultBranches()).toEqual(['~primary~main', '~docs~trunk']);
  });

  it('ignores an entry for the first repository while unconfigured, too', () => {
    const kb = unconfigured();
    kb.applyRepositories(new Map([['primary', 'main']]));
    expect(kb.isBranchModelConfigured()).toBe(false);
    expect(kb.isProtectedBranch('~primary~main')).toBe(false);
    expect(kb.defaultBranches()).toEqual([]);
  });

  it('replaces the others: a repository left out of the map is no longer known', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    kb.applyRepositories(new Map([['docs', 'trunk'], ['skills', 'main']]));
    kb.applyRepositories(new Map([['docs', 'next']]));
    expect(kb.defaultBranchOfRepository('skills')).toBe('');
    expect(kb.defaultBranchOf('~skills~alice/x')).toBe('');
    expect(kb.isProtectedBranch('~skills~main')).toBe(false);
    expect(kb.isDefaultBranch('~skills~main')).toBe(false);
    expect(kb.isProtectedBranch('~docs~trunk')).toBe(false);
    expect(kb.isProtectedBranch('~docs~next')).toBe(true);
    expect(kb.defaultBranches()).toEqual(['~primary~main', '~docs~next']);
  });

  it('leaves out an invalid repository key or an empty branch', () => {
    const kb = configured({ defaultBranch: 'main', protectedBranches: ['main'] });
    const tooLong = 'a'.repeat(41);
    kb.applyRepositories(
      new Map([
        ['Docs', 'trunk'],
        ['has space', 'trunk'],
        ['-lead', 'trunk'],
        ['trail-', 'trunk'],
        [tooLong, 'trunk'],
        ['', 'trunk'],
        ['empty', ''],
        ['ok', 'trunk'],
      ]),
    );
    expect(kb.defaultBranches()).toEqual(['~primary~main', '~ok~trunk']);
    for (const key of ['Docs', 'has space', '-lead', 'trail-', tooLong, '', 'empty']) {
      expect(kb.defaultBranchOfRepository(key)).toBe('');
    }
    expect(kb.isProtectedBranch('~empty~')).toBe(false);
    expect(kb.isProtectedBranch(`~${tooLong}~trunk`)).toBe(false);
  });
});

describe('KbContext statics', () => {
  it('modelOf makes the model of one default branch, protected alone', () => {
    expect(KbContext.modelOf('main')).toEqual({ defaultBranch: 'main', protectedBranches: 'main' });
  });

  it('branchModelOrUnconfigured resolves a valid model and answers unconfigured for an invalid one', () => {
    expect(KbContext.branchModelOrUnconfigured({ defaultBranch: '', protectedBranches: [] })).toBe(UNCONFIGURED_BRANCH_MODEL);
    expect(KbContext.branchModelOrUnconfigured({ defaultBranch: 'main', protectedBranches: ['main'] }).defaultBranch).toBe('main');
  });
});
