import { describe, expect, it } from 'vitest';
import { PullRequestHostError, pullRequestHostFor } from '../index.js';
import { TOKEN, scriptedHost, type HostReply } from './scripted-host.js';

const REPOSITORY = 'https://gitlab.com/acme/handbook/docs.git';
const MERGE_REQUESTS = 'https://gitlab.com/api/v4/projects/acme%2Fhandbook%2Fdocs/merge_requests';
const HEADERS = { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json', 'User-Agent': 'hexis' };
const OPEN_INPUT = { head: 'alice/pricing', base: 'main', title: 'New pricing page', description: 'Adds the page.' };

function gitlab(replies: HostReply[], url = REPOSITORY) {
  const host = scriptedHost(replies);
  return { mergeRequests: pullRequestHostFor({ host: 'gitlab', url, token: TOKEN }, host.fetch), calls: host.calls };
}

async function failureOf(run: Promise<unknown>): Promise<PullRequestHostError> {
  const err = await run.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(err).toBeInstanceOf(PullRequestHostError);
  return err as PullRequestHostError;
}

describe('merge requests on GitLab', () => {
  it('opens a merge request in the project named by its whole path', async () => {
    const { mergeRequests, calls } = gitlab([
      { status: 201, body: { iid: 5, web_url: 'https://gitlab.com/acme/handbook/docs/-/merge_requests/5', state: 'opened', merge_commit_sha: null } },
    ]);
    expect(await mergeRequests.open(OPEN_INPUT)).toEqual({
      id: '5',
      url: 'https://gitlab.com/acme/handbook/docs/-/merge_requests/5',
      state: 'open',
      mergeCommit: null,
      existed: false,
    });
    expect(calls).toEqual([
      {
        method: 'POST',
        url: MERGE_REQUESTS,
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: { source_branch: 'alice/pricing', target_branch: 'main', title: 'New pricing page', description: 'Adds the page.' },
        redirect: 'manual',
      },
    ]);
  });

  it('answers the merge request the pair already has, instead of failing', async () => {
    const { mergeRequests, calls } = gitlab([
      { status: 409, body: { message: ['Another open merge request already exists for this source branch: !4'] } },
      { status: 200, body: [{ iid: 4, web_url: 'w', state: 'opened' }] },
    ]);
    expect(await mergeRequests.open(OPEN_INPUT)).toEqual({ id: '4', url: 'w', state: 'open', mergeCommit: null, existed: true });
    expect(calls[1]).toMatchObject({
      method: 'GET',
      url: `${MERGE_REQUESTS}?state=opened&source_branch=alice%2Fpricing&target_branch=main`,
      headers: HEADERS,
      body: undefined,
    });
  });

  it('reports the refusal when the open one is for another target', async () => {
    const { mergeRequests } = gitlab([
      { status: 409, body: { message: ['Another open merge request already exists for this source branch: !4'] } },
      { status: 200, body: [] },
    ]);
    const err = await failureOf(mergeRequests.open(OPEN_INPUT));
    expect(err).toMatchObject({ kind: 'refused', status: 409 });
    expect(err.message).toContain('Another open merge request already exists');
  });

  it('replaces the title and description, and closes', async () => {
    const { mergeRequests, calls } = gitlab([
      { status: 200, body: { iid: 5 } },
      { status: 200, body: { iid: 5, state: 'closed' } },
    ]);
    await mergeRequests.update('5', { title: 'Pricing', description: 'Shorter.' });
    await mergeRequests.close('5');
    expect(calls).toEqual([
      {
        method: 'PUT',
        url: `${MERGE_REQUESTS}/5`,
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: { title: 'Pricing', description: 'Shorter.' },
        redirect: 'manual',
      },
      {
        method: 'PUT',
        url: `${MERGE_REQUESTS}/5`,
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: { state_event: 'close' },
        redirect: 'manual',
      },
    ]);
  });

  it('reads opened and locked as open, and merged and closed as they are', async () => {
    const { mergeRequests, calls } = gitlab([
      { status: 200, body: { iid: 5, web_url: 'w', state: 'opened' } },
      { status: 200, body: { iid: 5, web_url: 'w', state: 'locked' } },
      { status: 200, body: { iid: 5, web_url: 'w', state: 'merged', merge_commit_sha: 'abc123', squash_commit_sha: null } },
      { status: 200, body: { iid: 5, web_url: 'w', state: 'merged', merge_commit_sha: null, squash_commit_sha: 'def456' } },
      { status: 200, body: { iid: 5, web_url: 'w', state: 'closed' } },
    ]);
    expect((await mergeRequests.read('5')).state).toBe('open');
    expect((await mergeRequests.read('5')).state).toBe('open');
    expect(await mergeRequests.read('5')).toEqual({ id: '5', url: 'w', state: 'merged', mergeCommit: 'abc123' });
    expect(await mergeRequests.read('5')).toEqual({ id: '5', url: 'w', state: 'merged', mergeCommit: 'def456' });
    expect(await mergeRequests.read('5')).toEqual({ id: '5', url: 'w', state: 'closed', mergeCommit: null });
    expect(calls[0]).toEqual({ method: 'GET', url: `${MERGE_REQUESTS}/5`, headers: HEADERS, body: undefined, redirect: 'manual' });
  });

  it('names an expired token, a missing project and a host that gave no answer', async () => {
    const expired = await failureOf(gitlab([{ status: 401, body: { message: '401 Unauthorized' } }]).mergeRequests.read('5'));
    expect(expired).toMatchObject({ kind: 'credentials', status: 401 });
    expect(expired.message).not.toContain(TOKEN);

    const forbidden = await failureOf(gitlab([{ status: 403, body: { error: 'insufficient_scope' } }]).mergeRequests.open(OPEN_INPUT));
    expect(forbidden).toMatchObject({ kind: 'credentials', status: 403 });
    expect(forbidden.message).toContain('insufficient_scope');

    const missing = await failureOf(gitlab([{ status: 404, body: { message: '404 Project Not Found' } }]).mergeRequests.open(OPEN_INPUT));
    expect(missing).toMatchObject({ kind: 'not-found', status: 404 });

    const away = await failureOf(gitlab([new Error(`getaddrinfo ENOTFOUND gitlab.com (PRIVATE-TOKEN ${TOKEN})`)]).mergeRequests.read('5'));
    expect(away.kind).toBe('unreachable');
    expect(away.message).not.toContain(TOKEN);
  });

  it('reaches a GitLab of one\'s own under /api/v4 of its host, and follows no redirect', async () => {
    const { mergeRequests, calls } = gitlab([{ status: 302, text: '' }], 'https://git.acme.example:8443/platform/docs.git');
    const err = await failureOf(mergeRequests.read('9'));
    expect(err).toMatchObject({ kind: 'unexpected', status: 302 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: 'https://git.acme.example:8443/api/v4/projects/platform%2Fdocs/merge_requests/9', redirect: 'manual' });
  });

  it('refuses an address that names no project, before any call', () => {
    const host = scriptedHost([]);
    expect(() => pullRequestHostFor({ host: 'gitlab', url: 'https://gitlab.com/acme', token: TOKEN }, host.fetch)).toThrow(PullRequestHostError);
    expect(host.calls).toEqual([]);
  });

  it('never calls an address inside a private network', async () => {
    const { mergeRequests, calls } = gitlab([], 'https://192.168.1.20/acme/docs.git');
    expect(await failureOf(mergeRequests.read('1'))).toMatchObject({ kind: 'refused' });
    expect(calls).toEqual([]);
  });
});
