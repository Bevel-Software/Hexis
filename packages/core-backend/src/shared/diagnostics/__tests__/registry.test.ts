import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiagnosticsRegistry, describeGitArgs, workspaceLabel } from '../registry.js';

describe('git entries', () => {
  it('drops the credential helper and every argument after --', () => {
    const shown = describeGitArgs([
      '-c', 'credential.helper=!f() { echo password=hunter2; }; f',
      'add', '--pathspec-from-file=-', '--', 'secret/path.md', 'other.md',
    ]);
    expect(shown).toEqual({ subcommand: 'add', flags: ['--pathspec-from-file'] });
    expect(JSON.stringify(shown)).not.toMatch(/hunter2|credential|secret|path\.md/);
  });

  it('keeps no bare word after the subcommand, so a URL with credentials cannot show', () => {
    const shown = describeGitArgs(['fetch', '--prune', 'https://user:pw@host/repo.git', 'refs/heads/*:refs/x']);
    expect(shown).toEqual({ subcommand: 'fetch', flags: ['--prune'] });
  });

  it('keeps only the first letter of a short flag, so an attached value cannot show', () => {
    const shown = describeGitArgs(['clone', '-uhttps://user:pw@host/x', 'refs/heads/main']);
    expect(shown).toEqual({ subcommand: 'clone', flags: ['-u'] });
    expect(JSON.stringify(shown)).not.toMatch(/user:pw|host/);
  });

  it('skips a leading -C directory pair, so the option is not the subcommand', () => {
    const shown = describeGitArgs(['-C', '/repos/main', 'status', '--porcelain']);
    expect(shown).toEqual({ subcommand: 'status', flags: ['--porcelain'] });
  });

  it('adds on start and removes on end, and counts the finished call for 60 s', () => {
    let t = 0;
    const reg = new DiagnosticsRegistry(() => t);
    const end = reg.trackGit('ws1/kb', ['status', '--porcelain']);
    t = 250;
    expect(reg.gitRunning()).toEqual([{ subcommand: 'status', flags: ['--porcelain'], workspace: 'ws1/kb', ageMs: 250 }]);
    end();
    end(); // a second end changes nothing
    expect(reg.gitRunning()).toEqual([]);
    expect(reg.gitStats()).toEqual([{ subcommand: 'status', count: 1, totalMs: 250 }]);
    t = 250 + 60_001;
    expect(reg.gitStats()).toEqual([]);
  });

  it('keeps the 60 s window under a hard cap, so a storm cannot grow it without bound', () => {
    const reg = new DiagnosticsRegistry();
    for (let i = 0; i < 25_000; i++) reg.trackGit('ws', ['status'])();
    const count = reg.gitStats()[0]?.count ?? 0;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(20_000);
  });

  it('labels a workspace by the last two path segments', () => {
    expect(workspaceLabel(join('data', 'workspaces', 'main', 'kb'))).toBe('main/kb');
  });
});

describe('cache builds', () => {
  it('adds an entry while the build runs and keeps the last 50 finished builds', () => {
    const reg = new DiagnosticsRegistry();
    const endFirst = reg.trackCacheBuild(1, { cache: 'skills', workspaceId: 'main', generation: 3 });
    expect(reg.buildsInFlight()).toMatchObject([{ cache: 'skills', workspaceId: 'main', generation: 3, build: 1 }]);
    expect(reg.nextBuildNumber()).toBe(1); // its own sequence, for a caller that has no build number

    endFirst(true);
    expect(reg.buildsInFlight()).toEqual([]);
    expect(reg.recentBuilds()).toMatchObject([{ cache: 'skills', generation: 3, ok: true }]);

    reg.trackCacheBuild(2, { cache: 'tools', generation: 1 })(false);
    expect(reg.buildsInFlight()).toEqual([]);
    expect(reg.recentBuilds()[0]).toMatchObject({ cache: 'tools', ok: false });

    for (let i = 0; i < 60; i++) reg.trackCacheBuild(10 + i, { cache: 'plugins', generation: i })(true);
    const recent = reg.recentBuilds();
    expect(recent).toHaveLength(50);
    expect(recent[0]?.generation).toBe(59);
  });

  it('keeps two builds apart when a caller reuses a build number', () => {
    const reg = new DiagnosticsRegistry();
    const endFirst = reg.trackCacheBuild(7, { cache: 'skills', generation: 1 });
    const endSecond = reg.trackCacheBuild(7, { cache: 'tools', generation: 2 });
    expect(reg.buildsInFlight()).toHaveLength(2);

    endFirst(true);
    expect(reg.recentBuilds()).toMatchObject([{ cache: 'skills', build: 7, ok: true }]);
    expect(reg.buildsInFlight()).toMatchObject([{ cache: 'tools', build: 7 }]);

    endSecond(false);
    expect(reg.buildsInFlight()).toEqual([]);
    expect(reg.recentBuilds()[0]).toMatchObject({ cache: 'tools', build: 7, ok: false });
  });
});

describe('requests', () => {
  it('lists a request in flight by route pattern and user id, then moves a slow one to the recent list', () => {
    let t = 0;
    const reg = new DiagnosticsRegistry(() => t);
    const probe = {
      method: 'GET',
      route: () => '/api/things/:id',
      userId: () => 'user-7',
      startedAt: 0,
      steps: () => [['model', { ms: 80.4, count: 1 }]] as Array<[string, { ms: number; count: number }]>,
    };
    const end = reg.trackRequest(probe);
    t = 40;
    const inFlight = reg.requestsInFlight();
    expect(inFlight).toHaveLength(1);
    expect(inFlight[0]).toMatchObject({ method: 'GET', route: '/api/things/:id', userId: 'user-7' });
    expect(inFlight[0]?.steps).toEqual({ model: { ms: 80, count: 1 } });
    end({ status: 200, slow: true });
    expect(reg.requestsInFlight()).toEqual([]);
    const slow = reg.recentSlowRequests();
    expect(slow).toHaveLength(1);
    expect(slow[0]).toMatchObject({ route: '/api/things/:id', status: 200, userId: 'user-7' });
    expect(slow[0]?.steps.model?.count).toBe(1);
  });

  it('does not list a fast request as slow, and the age read stays cheap on an empty map', () => {
    let t = 0;
    const reg = new DiagnosticsRegistry(() => t);
    const probe = { method: 'GET', route: () => '/api/fast', userId: () => null, startedAt: 0, steps: () => [] };
    const end = reg.trackRequest(probe);
    t = 5;
    expect(reg.requestsInFlight()).toHaveLength(1);
    expect(reg.oldestRequestAgeMs()).toBe(5);
    end({ status: 200, slow: false });
    expect(reg.requestsInFlight()).toEqual([]);
    expect(reg.oldestRequestAgeMs()).toBe(0);
    expect(reg.recentSlowRequests()).toEqual([]);
  });

  it('keeps only the last 50 slow requests, newest first', () => {
    const reg = new DiagnosticsRegistry(() => 0);
    for (let i = 0; i < 60; i++) {
      const probe = { method: 'GET', route: () => `/api/r/${i}`, userId: () => null, startedAt: 0, steps: () => [] };
      reg.trackRequest(probe)({ status: 200, slow: true });
    }
    const slow = reg.recentSlowRequests();
    expect(slow).toHaveLength(50);
    expect(slow[0]?.route).toBe('/api/r/59');
  });
});

describe('SSE sessions', () => {
  it('sums the registered sources and drops a removed one', () => {
    const reg = new DiagnosticsRegistry();
    const remove = reg.addSseSessionSource(() => 3);
    reg.addSseSessionSource(() => 4);
    expect(reg.sseSessions()).toBe(7);
    remove();
    expect(reg.sseSessions()).toBe(4);
  });

  it('skips a source that throws, so one bad source cannot break the snapshot', () => {
    const reg = new DiagnosticsRegistry();
    reg.addSseSessionSource(() => {
      throw new Error('boom');
    });
    reg.addSseSessionSource(() => 4);
    expect(reg.sseSessions()).toBe(4);
  });
});

describe('reset', () => {
  it('drops every counter', () => {
    const reg = new DiagnosticsRegistry(() => 0);
    reg.trackGit('ws', ['status']);
    reg.trackCacheBuild(1, { cache: 'skills', generation: 1 });
    reg.trackRequest({ method: 'GET', route: () => '/api/x', userId: () => null, startedAt: 0, steps: () => [] })({ status: 500, slow: true });
    reg.addSseSessionSource(() => 2);
    reg.reset();
    expect(reg.gitRunning()).toEqual([]);
    expect(reg.gitStats()).toEqual([]);
    expect(reg.buildsInFlight()).toEqual([]);
    expect(reg.recentBuilds()).toEqual([]);
    expect(reg.requestsInFlight()).toEqual([]);
    expect(reg.recentSlowRequests()).toEqual([]);
    expect(reg.sseSessions()).toBe(0);
  });
});
