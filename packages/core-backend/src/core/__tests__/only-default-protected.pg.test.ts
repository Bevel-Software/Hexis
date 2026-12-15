import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, startPersonalPlatform, type Answer, type PersonalPlatform } from './personal-platform.js';

/**
 * Only the default branch is protected (D43, D124). A deployment whose
 * environment still names a second protected branch, as `PROTECTED_BRANCHES`
 * did, protects its default branch alone: the second is an ordinary branch.
 * Through the whole server, as an Admin over the agent tools.
 */
describe.skipIf(!PG_ADMIN_URL)('a deployment that had main and target protected', () => {
  let p: PersonalPlatform;

  beforeAll(async () => {
    p = await startPersonalPlatform({ branches: ['target'], env: { PROTECTED_BRANCHES: 'main,target' } });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ok = (res: Answer): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };

  it('protects main only', () => {
    expect([...p.core.kb.protectedBranches]).toEqual(['~primary~main']);
    expect(p.core.kb.isProtectedBranch('~primary~main')).toBe(true);
    expect(p.core.kb.isProtectedBranch('~primary~target')).toBe(false);
  });

  it('says target is not protected, and main is', async () => {
    expect(ok(await p.admin.tool('branch_status', { branch: 'target' }))).toMatchObject({ branch: 'target', isProtected: false });
    expect(ok(await p.admin.tool('branch_status', { branch: 'main' }))).toMatchObject({ branch: 'main', isProtected: true });
  }, PG_TEST_TIMEOUT);

  it('takes a direct write to target, with no change request asked for', async () => {
    const res = await p.admin.tool('write_file', { branch: 'target', path: `${KB}/KnowledgeBase/direct.md`, content: '# Direct\n', mode: 'create' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(ok(await p.admin.tool('read_file', { branch: 'target', path: `${KB}/KnowledgeBase/direct.md` }))).toMatchObject({ content: '# Direct\n' });
  }, PG_TEST_TIMEOUT);

  // Production (4fa0b2562): 'target' is no default branch, so a draft with no working copy; merging a change
  // request into it goes through its working copy (ChangeRequestReviewService.merge, change-request-review.service.ts:790,
  // then GitService.mergeChangeRequest) and answers 502 "Merge failed: \"target\" is a draft: it has no working copy on disk".
  it.fails('still lists and merges a change request into target', async () => {
    ok(await p.admin.tool('create_branch', { name: 'admin/into-target', branch: 'target' }));
    ok(await p.admin.tool('write_file', { branch: 'admin/into-target', path: `${KB}/KnowledgeBase/proposed.md`, content: '# Proposed\n', mode: 'create' }));
    const opened = ok(await p.admin.tool('open_change_request', { sourceBranch: 'admin/into-target', targetBranch: 'target', title: 'Into target' }));
    const number = (opened.number ?? (opened.changeRequest as { number?: number } | undefined)?.number) as number;
    expect(typeof number).toBe('number');

    const listed = ok(await p.admin.tool('list_change_requests', { base: 'target' })).changeRequests as Array<{ number: number; base?: string }>;
    expect(listed.map((cr) => cr.number)).toContain(number);

    const merged = ok(await p.admin.tool('merge_change_request', { number }));
    expect(merged).toMatchObject({ number, approved: ['KnowledgeBase/proposed.md'], outcome: { sha: expect.any(String) } });
    expect(ok(await p.admin.tool('read_file', { branch: 'target', path: `${KB}/KnowledgeBase/proposed.md` }))).toMatchObject({ content: '# Proposed\n' });
  }, PG_TEST_TIMEOUT);
});
