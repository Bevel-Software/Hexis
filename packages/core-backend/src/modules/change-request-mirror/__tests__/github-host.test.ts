import { describe, expect, it } from 'vitest';
import { PullRequestHostError, pullRequestHostFor } from '../index.js';
import { TOKEN, scriptedHost, type HostReply } from './scripted-host.js';

const REPOSITORY = 'https://github.com/acme/docs.git';
const PULLS = 'https://api.github.com/repos/acme/docs/pulls';
const HEADERS = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'hexis',
};
const OPEN_INPUT = { head: 'alice/pricing', base: 'main', title: 'New pricing page', description: 'Adds the page.' };

function github(replies: HostReply[], url = REPOSITORY) {
  const host = scriptedHost(replies);
  return { pulls: pullRequestHostFor({ host: 'github', url, token: TOKEN }, host.fetch), calls: host.calls };
}

async function failureOf(run: Promise<unknown>): Promise<PullRequestHostError> {
  const err = await run.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(err).toBeInstanceOf(PullRequestHostError);
  return err as PullRequestHostError;
}

describe('pull requests on GitHub', () => {
  it('opens a pull request with the title, description and branches it is given', async () => {
    const { pulls, calls } = github([
      { status: 201, body: { number: 12, html_url: 'https://github.com/acme/docs/pull/12', state: 'open', merged: false, merge_commit_sha: null } },
    ]);
    expect(await pulls.open(OPEN_INPUT)).toEqual({
      id: '12',
      url: 'https://github.com/acme/docs/pull/12',
      state: 'open',
      mergeCommit: null,
      existed: false,
    });
    expect(calls).toEqual([
      {
        method: 'POST',
        url: PULLS,
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: { title: 'New pricing page', head: 'alice/pricing', base: 'main', body: 'Adds the page.' },
        redirect: 'manual',
      },
    ]);
  });

  it('answers the pull request the pair already has, instead of failing', async () => {
    const { pulls, calls } = github([
      { status: 422, body: { message: 'Validation Failed', errors: [{ message: 'A pull request already exists for acme:alice/pricing.' }] } },
      { status: 200, body: [{ number: 7, html_url: 'https://github.com/acme/docs/pull/7', state: 'open', merged_at: null }] },
    ]);
    expect(await pulls.open(OPEN_INPUT)).toEqual({ id: '7', url: 'https://github.com/acme/docs/pull/7', state: 'open', mergeCommit: null, existed: true });
    expect(calls[1]).toMatchObject({ method: 'GET', url: `${PULLS}?head=acme%3Aalice%2Fpricing&base=main&state=open`, headers: HEADERS, body: undefined });
  });

  it('reports the refusal when 422 was about something else', async () => {
    const { pulls } = github([
      { status: 422, body: { message: 'Validation Failed', errors: [{ resource: 'PullRequest', field: 'head', code: 'invalid' }] } },
      { status: 200, body: [] },
    ]);
    const err = await failureOf(pulls.open(OPEN_INPUT));
    expect(err).toMatchObject({ kind: 'refused', status: 422 });
    expect(err.message).toBe('GitHub answered 422: Validation Failed');
  });

  it('replaces the title and description', async () => {
    const { pulls, calls } = github([{ status: 200, body: { number: 12 } }]);
    await pulls.update('12', { title: 'Pricing', description: 'Shorter.' });
    expect(calls).toEqual([
      {
        method: 'PATCH',
        url: `${PULLS}/12`,
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: { title: 'Pricing', body: 'Shorter.' },
        redirect: 'manual',
      },
    ]);
  });

  it('closes without merging', async () => {
    const { pulls, calls } = github([{ status: 200, body: { number: 12, state: 'closed' } }]);
    await pulls.close('12');
    expect(calls[0]).toMatchObject({ method: 'PATCH', url: `${PULLS}/12`, body: { state: 'closed' } });
  });

  it('reads open, merged and closed, and names the merge commit only of a merged one', async () => {
    const { pulls, calls } = github([
      { status: 200, body: { number: 12, html_url: 'u', state: 'open', merged: false, merge_commit_sha: 'trial' } },
      { status: 200, body: { number: 12, html_url: 'u', state: 'closed', merged: true, merge_commit_sha: 'abc123' } },
      { status: 200, body: { number: 12, html_url: 'u', state: 'closed', merged: false, merge_commit_sha: 'trial' } },
    ]);
    expect(await pulls.read('12')).toEqual({ id: '12', url: 'u', state: 'open', mergeCommit: null });
    expect(await pulls.read('12')).toEqual({ id: '12', url: 'u', state: 'merged', mergeCommit: 'abc123' });
    expect(await pulls.read('12')).toEqual({ id: '12', url: 'u', state: 'closed', mergeCommit: null });
    expect(calls[0]).toEqual({ method: 'GET', url: `${PULLS}/12`, headers: HEADERS, body: undefined, redirect: 'manual' });
  });

  it('names an expired or underpowered token as a credentials failure', async () => {
    for (const status of [401, 403]) {
      const { pulls } = github([{ status, body: { message: 'Bad credentials' } }]);
      const err = await failureOf(pulls.read('12'));
      expect(err).toMatchObject({ kind: 'credentials', status });
      expect(err.message).toContain('Bad credentials');
      expect(err.message).not.toContain(TOKEN);
    }
  });

  it('names a repository that is not there', async () => {
    const { pulls } = github([{ status: 404, body: { message: 'Not Found' } }]);
    expect(await failureOf(pulls.open(OPEN_INPUT))).toMatchObject({ kind: 'not-found', status: 404 });
  });

  it('names a host that gave no answer, and never repeats the token it was told', async () => {
    const { pulls } = github([new Error(`connect ECONNREFUSED while sending Bearer ${TOKEN}`)]);
    const err = await failureOf(pulls.read('12'));
    expect(err.kind).toBe('unreachable');
    expect(err.message).toContain('GitHub could not be reached');
    expect(err.message).not.toContain(TOKEN);
  });

  it('scrubs a token the host quotes back', async () => {
    const { pulls } = github([{ status: 500, body: { message: `boom with ${TOKEN}` } }]);
    const err = await failureOf(pulls.read('12'));
    expect(err).toMatchObject({ kind: 'unexpected', status: 500 });
    expect(err.message).not.toContain(TOKEN);
  });

  it('follows no redirect', async () => {
    const { pulls, calls } = github([{ status: 301, text: '' }]);
    const err = await failureOf(pulls.read('12'));
    expect(err).toMatchObject({ kind: 'unexpected', status: 301 });
    expect(calls).toHaveLength(1);
    expect(calls[0].redirect).toBe('manual');
  });

  it('reaches GitHub Enterprise Server under /api/v3 of its own host', async () => {
    const { pulls, calls } = github([{ status: 200, body: { number: 3, html_url: 'u', state: 'open' } }], 'https://github.acme.example/platform/handbook');
    await pulls.read('3');
    expect(calls[0].url).toBe('https://github.acme.example/api/v3/repos/platform/handbook/pulls/3');
  });

  it('refuses an address that is not a repository, before any call', async () => {
    const host = scriptedHost([]);
    expect(() => pullRequestHostFor({ host: 'github', url: 'https://github.com/acme', token: TOKEN }, host.fetch)).toThrow(PullRequestHostError);
    expect(() => pullRequestHostFor({ host: 'github', url: 'not an address', token: TOKEN }, host.fetch)).toThrow(PullRequestHostError);
    expect(host.calls).toEqual([]);
  });

  it('never calls an address inside a private network', async () => {
    for (const url of ['https://10.0.0.5/acme/docs', 'https://localhost/acme/docs', 'https://[::1]/acme/docs']) {
      const { pulls, calls } = github([], url);
      expect(await failureOf(pulls.read('1'))).toMatchObject({ kind: 'refused' });
      expect(calls).toEqual([]);
    }
  });
});
