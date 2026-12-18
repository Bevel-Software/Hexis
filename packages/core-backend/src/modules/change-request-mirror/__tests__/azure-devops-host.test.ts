import { describe, expect, it } from 'vitest';
import { PullRequestHostError, pullRequestHostFor } from '../index.js';
import { TOKEN, scriptedHost, type HostReply } from './scripted-host.js';

const REPOSITORY = 'https://dev.azure.com/acme/Handbook/_git/docs';
const API = 'https://dev.azure.com/acme/Handbook/_apis/git/repositories/docs/pullrequests';
const HEADERS = {
  // An empty user name and the token, as Basic.
  Authorization: `Basic ${Buffer.from(`:${TOKEN}`).toString('base64')}`,
  Accept: 'application/json',
  'User-Agent': 'hexis',
};
const OPEN_INPUT = { head: 'alice/pricing', base: 'main', title: 'New pricing page', description: 'Adds the page.' };

function azure(replies: HostReply[], url = REPOSITORY) {
  const host = scriptedHost(replies);
  return { pulls: pullRequestHostFor({ host: 'azure-devops', url, token: TOKEN }, host.fetch), calls: host.calls };
}

async function failureOf(run: Promise<unknown>): Promise<PullRequestHostError> {
  const err = await run.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(err).toBeInstanceOf(PullRequestHostError);
  return err as PullRequestHostError;
}

describe('pull requests on Azure DevOps', () => {
  it('opens a pull request between the two branches, named as refs', async () => {
    const { pulls, calls } = azure([{ status: 201, body: { pullRequestId: 31, status: 'active' } }]);
    expect(await pulls.open(OPEN_INPUT)).toEqual({
      id: '31',
      url: 'https://dev.azure.com/acme/Handbook/_git/docs/pullrequest/31',
      state: 'open',
      mergeCommit: null,
      existed: false,
    });
    expect(calls).toEqual([
      {
        method: 'POST',
        url: `${API}?api-version=7.1`,
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: {
          sourceRefName: 'refs/heads/alice/pricing',
          targetRefName: 'refs/heads/main',
          title: 'New pricing page',
          description: 'Adds the page.',
        },
        redirect: 'manual',
      },
    ]);
  });

  it('answers the active pull request the pair already has, instead of failing', async () => {
    const { pulls, calls } = azure([
      { status: 409, body: { message: 'TF401179: An active pull request for the source and target branch already exists.' } },
      { status: 200, body: { count: 1, value: [{ pullRequestId: 30, status: 'active' }] } },
    ]);
    expect(await pulls.open(OPEN_INPUT)).toMatchObject({ id: '30', state: 'open', existed: true });
    expect(calls[1]).toMatchObject({
      method: 'GET',
      url:
        `${API}?searchCriteria.sourceRefName=refs%2Fheads%2Falice%2Fpricing` +
        '&searchCriteria.targetRefName=refs%2Fheads%2Fmain&searchCriteria.status=active&api-version=7.1',
      headers: HEADERS,
      body: undefined,
    });
  });

  it('reports the refusal when no active pull request is found for the pair', async () => {
    const { pulls } = azure([
      { status: 409, body: { message: 'TF401179: An active pull request for the source and target branch already exists.' } },
      { status: 200, body: { count: 0, value: [] } },
    ]);
    expect(await failureOf(pulls.open(OPEN_INPUT))).toMatchObject({ kind: 'refused', status: 409 });
  });

  it('replaces the title and description, and abandons to close', async () => {
    const { pulls, calls } = azure([
      { status: 200, body: { pullRequestId: 31 } },
      { status: 200, body: { pullRequestId: 31, status: 'abandoned' } },
    ]);
    await pulls.update('31', { title: 'Pricing', description: 'Shorter.' });
    await pulls.close('31');
    expect(calls).toEqual([
      {
        method: 'PATCH',
        url: `${API}/31?api-version=7.1`,
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: { title: 'Pricing', description: 'Shorter.' },
        redirect: 'manual',
      },
      {
        method: 'PATCH',
        url: `${API}/31?api-version=7.1`,
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: { status: 'abandoned' },
        redirect: 'manual',
      },
    ]);
  });

  it('cuts a description to what Azure DevOps accepts', async () => {
    const { pulls, calls } = azure([{ status: 201, body: { pullRequestId: 31, status: 'active' } }]);
    await pulls.open({ ...OPEN_INPUT, description: 'x'.repeat(5000) });
    const sent = (calls[0].body as { description: string }).description;
    expect(sent).toHaveLength(4000);
    expect(sent.endsWith('…')).toBe(true);
  });

  it('reads active as open, completed as merged with its commit, abandoned as closed', async () => {
    const { pulls, calls } = azure([
      { status: 200, body: { pullRequestId: 31, status: 'active', lastMergeCommit: { commitId: 'trial' } } },
      { status: 200, body: { pullRequestId: 31, status: 'completed', lastMergeCommit: { commitId: 'abc123' } } },
      { status: 200, body: { pullRequestId: 31, status: 'abandoned' } },
    ]);
    const url = 'https://dev.azure.com/acme/Handbook/_git/docs/pullrequest/31';
    expect(await pulls.read('31')).toEqual({ id: '31', url, state: 'open', mergeCommit: null });
    expect(await pulls.read('31')).toEqual({ id: '31', url, state: 'merged', mergeCommit: 'abc123' });
    expect(await pulls.read('31')).toEqual({ id: '31', url, state: 'closed', mergeCommit: null });
    expect(calls[0]).toEqual({ method: 'GET', url: `${API}/31?api-version=7.1`, headers: HEADERS, body: undefined, redirect: 'manual' });
  });

  it('names a refused token, whether said with 401 or with the sign-in page', async () => {
    for (const reply of [
      { status: 401, text: '' },
      { status: 203, text: '<html>Sign in</html>' },
      { status: 302, text: '' },
    ]) {
      const { pulls, calls } = azure([reply]);
      const err = await failureOf(pulls.read('31'));
      expect(err).toMatchObject({ kind: 'credentials', status: reply.status });
      expect(err.message).not.toContain(TOKEN);
      // The redirect to the sign-in page is not followed.
      expect(calls).toHaveLength(1);
    }
  });

  it('names a missing repository and a host that gave no answer', async () => {
    const missing = await failureOf(azure([{ status: 404, body: { message: 'TF401019: The Git repository does not exist.' } }]).pulls.open(OPEN_INPUT));
    expect(missing).toMatchObject({ kind: 'not-found', status: 404 });
    const away = await failureOf(azure([new Error('fetch failed')]).pulls.read('31'));
    expect(away.kind).toBe('unreachable');
  });

  it('reads the address forms Azure DevOps hands out', async () => {
    const withUser = azure([{ status: 200, body: { pullRequestId: 1, status: 'active' } }], 'https://acme@dev.azure.com/acme/Handbook/_git/docs');
    await withUser.pulls.read('1');
    expect(withUser.calls[0].url).toBe(`${API}/1?api-version=7.1`);

    const older = azure([{ status: 200, body: { pullRequestId: 1, status: 'active' } }], 'https://acme.visualstudio.com/Handbook/_git/docs');
    expect((await older.pulls.read('1')).url).toBe('https://acme.visualstudio.com/Handbook/_git/docs/pullrequest/1');
    expect(older.calls[0].url).toBe('https://acme.visualstudio.com/Handbook/_apis/git/repositories/docs/pullrequests/1?api-version=7.1');

    const spaced = azure([{ status: 200, body: { pullRequestId: 1, status: 'active' } }], 'https://dev.azure.com/acme/Team%20Handbook/_git/docs');
    await spaced.pulls.read('1');
    expect(spaced.calls[0].url).toBe('https://dev.azure.com/acme/Team%20Handbook/_apis/git/repositories/docs/pullrequests/1?api-version=7.1');
  });

  it('refuses an address with no repository in it, before any call', () => {
    const host = scriptedHost([]);
    expect(() => pullRequestHostFor({ host: 'azure-devops', url: 'https://dev.azure.com/acme/Handbook', token: TOKEN }, host.fetch)).toThrow(
      PullRequestHostError,
    );
    expect(host.calls).toEqual([]);
  });

  it('never calls an address inside a private network, or one that is not https', async () => {
    for (const url of ['https://10.1.2.3/tfs/Main/Handbook/_git/docs', 'http://tfs.acme.example/tfs/Main/Handbook/_git/docs']) {
      const { pulls, calls } = azure([], url);
      expect(await failureOf(pulls.read('1'))).toMatchObject({ kind: 'refused' });
      expect(calls).toEqual([]);
    }
  });
});
