import type { HostPullRequest, IPullRequestHost, OpenPullRequestInput, PullRequestText } from './change-request-mirror.contract.js';
import { HostHttp, PullRequestHostError, recordOf, repositoryUrlOf, type HostAnswer } from './host-http.js';

const API_VERSION = '2022-11-28';

/** Where a GitHub repository's pull requests are in the API, and who owns it, read from the address git uses. */
function githubPullsApiOf(url: string): { pulls: string; owner: string } {
  const parsed = repositoryUrlOf(url, 'GitHub');
  const parts = parsed.pathname.replace(/\.git$/i, '').split('/').filter(Boolean);
  if (parts.length !== 2) {
    throw new PullRequestHostError('refused', "The repository's address is not a GitHub repository address: an owner and a name are expected.");
  }
  // github.com has its API on a host of its own. GitHub Enterprise Server has it under `/api/v3`.
  const api = parsed.hostname.toLowerCase() === 'github.com' ? 'https://api.github.com' : `https://${parsed.host}/api/v3`;
  return { pulls: `${api}/repos/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}/pulls`, owner: parts[0] };
}

/** Pull requests of one GitHub repository, on github.com or GitHub Enterprise Server. */
export class GitHubPullRequests implements IPullRequestHost {
  private readonly http: HostHttp;
  private readonly pulls: string;
  private readonly owner: string;

  constructor(opts: { url: string; token: string; fetch: typeof fetch }) {
    ({ pulls: this.pulls, owner: this.owner } = githubPullsApiOf(opts.url));
    this.http = new HostHttp({
      fetch: opts.fetch,
      hostName: 'GitHub',
      token: opts.token,
      headers: {
        Authorization: `Bearer ${opts.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': API_VERSION,
        'User-Agent': 'hexis',
      },
    });
  }

  async open(input: OpenPullRequestInput): Promise<HostPullRequest & { existed: boolean }> {
    const answer = await this.http.send('POST', this.pulls, {
      title: input.title,
      head: input.head,
      base: input.base,
      body: input.description,
    });
    if (answer.ok) return { ...this.pullRequestOf(answer), existed: false };
    // 422 is GitHub's answer for a pair that already has an open pull
    // request, and for other refusals too (no such branch, nothing to
    // merge). So the pair is looked up, and the refusal stands when none is found.
    if (answer.status === 422) {
      const query = `head=${encodeURIComponent(`${this.owner}:${input.head}`)}&base=${encodeURIComponent(input.base)}&state=open`;
      const found = await this.http.send('GET', `${this.pulls}?${query}`);
      const first = found.ok && Array.isArray(found.body) ? found.body[0] : undefined;
      if (first !== undefined) return { ...this.pullRequestOf({ ...found, body: first }), existed: true };
    }
    throw this.http.failure(answer, saidBy(answer));
  }

  async update(id: string, text: PullRequestText): Promise<void> {
    const answer = await this.http.send('PATCH', this.one(id), { title: text.title, body: text.description });
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
  }

  async close(id: string): Promise<void> {
    const answer = await this.http.send('PATCH', this.one(id), { state: 'closed' });
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
  }

  async read(id: string): Promise<HostPullRequest> {
    const answer = await this.http.send('GET', this.one(id));
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
    return this.pullRequestOf(answer);
  }

  private one(id: string): string {
    return `${this.pulls}/${encodeURIComponent(id)}`;
  }

  private pullRequestOf(answer: HostAnswer): HostPullRequest {
    const body = recordOf(answer.body);
    if (typeof body.number !== 'number') {
      throw new PullRequestHostError('unexpected', 'GitHub answered without the pull request.', answer.status);
    }
    // A single pull request says `merged`. One from a list says only when (`merged_at`).
    const merged = body.merged === true || (typeof body.merged_at === 'string' && body.merged_at !== '');
    return {
      id: String(body.number),
      url: typeof body.html_url === 'string' ? body.html_url : '',
      state: merged ? 'merged' : body.state === 'closed' ? 'closed' : 'open',
      // On an open pull request this field is GitHub's trial merge, not a commit on the target.
      mergeCommit: merged && typeof body.merge_commit_sha === 'string' ? body.merge_commit_sha : null,
    };
  }
}

/** GitHub's own words: its message, and the first reason it lists under it. */
function saidBy(answer: HostAnswer): string | null {
  const body = recordOf(answer.body);
  const message = typeof body.message === 'string' ? body.message : '';
  const first = Array.isArray(body.errors) ? body.errors[0] : undefined;
  const reason = typeof first === 'string' ? first : recordOf(first).message;
  return [message, typeof reason === 'string' ? reason : ''].filter(Boolean).join(': ') || null;
}
