import { describe, expect, it } from 'vitest';
import { GitHubAppClient, GitHubAppError } from '../github-app.client.js';

/** GitHub, answering each address from a table; anything else is a 404. */
function github(answers: Record<string, { status?: number; body: unknown }>) {
  const asked: Array<{ url: string; authorization: string | null }> = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, authorization: new Headers(init?.headers).get('authorization') });
    const answer = answers[url] ?? { status: 404, body: { message: 'Not Found' } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { client: new GitHubAppClient(impl, Date.now, 500), asked };
}

describe('what GitHub says is inside a repository', () => {
  it('lists its branches by name, asked with the token it was given', async () => {
    const { client, asked } = github({
      'https://api.github.com/repos/acme/docs/branches?per_page=100': { body: [{ name: 'main' }, { name: 'release' }, { nothing: true }] },
    });
    expect(await client.branchesOf('tok', 'acme/docs')).toEqual(['main', 'release']);
    expect(asked).toEqual([{ url: 'https://api.github.com/repos/acme/docs/branches?per_page=100', authorization: 'Bearer tok' }]);
  });

  it('lists the folders at the root of a branch, and not its files', async () => {
    const { client } = github({
      'https://api.github.com/repos/acme/docs/contents?ref=release%2F2': {
        body: [
          { name: 'skills', type: 'dir' },
          { name: 'README.md', type: 'file' },
          { name: 'Guides', type: 'dir' },
          { name: 'linked', type: 'symlink' },
        ],
      },
    });
    expect(await client.rootFoldersOf('tok', 'acme/docs', 'release/2')).toEqual(['Guides', 'skills']);
  });

  it('answers no folders for a repository with nothing in it, which GitHub answers as not found', async () => {
    const { client } = github({});
    expect(await client.rootFoldersOf('tok', 'acme/empty', 'main')).toEqual([]);
  });

  it('says so when GitHub refuses, and never treats that as an empty repository', async () => {
    const { client } = github({
      'https://api.github.com/repos/acme/docs/contents?ref=main': { status: 403, body: { message: 'Resource not accessible by integration' } },
    });
    await expect(client.rootFoldersOf('tok', 'acme/docs', 'main')).rejects.toBeInstanceOf(GitHubAppError);
  });

  it('keeps a repository name inside its two path segments', async () => {
    const { client, asked } = github({});
    await client.branchesOf('tok', 'acme/docs?x=1#y').catch(() => undefined);
    expect(asked[0]!.url).toBe('https://api.github.com/repos/acme/docs%3Fx%3D1%23y/branches?per_page=100');
  });
});
