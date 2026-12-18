import type { HostPullRequest, IPullRequestHost, OpenPullRequestInput, PullRequestText } from './change-request-mirror.contract.js';
import { HostHttp, PullRequestHostError, recordOf, repositoryUrlOf, type HostAnswer } from './host-http.js';

/** Where a GitLab project's merge requests are in the API, read from the address git uses. */
function gitlabMergeRequestsApiOf(url: string): string {
  const parsed = repositoryUrlOf(url, 'GitLab');
  const parts = parsed.pathname.replace(/\.git$/i, '').split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new PullRequestHostError('refused', "The repository's address is not a GitLab project address: a group and a project are expected.");
  }
  // The project is named by its whole path, groups included, as one encoded segment.
  let project: string;
  try {
    project = encodeURIComponent(parts.map((part) => decodeURIComponent(part)).join('/'));
  } catch {
    throw new PullRequestHostError('refused', "The repository's address is not a GitLab project address: it has a percent sign that encodes nothing.");
  }
  return `https://${parsed.host}/api/v4/projects/${project}/merge_requests`;
}

/** Merge requests of one GitLab project, on gitlab.com or a GitLab of one's own. */
export class GitLabMergeRequests implements IPullRequestHost {
  private readonly http: HostHttp;
  private readonly mergeRequests: string;

  constructor(opts: { url: string; token: string; fetch: typeof fetch }) {
    this.mergeRequests = gitlabMergeRequestsApiOf(opts.url);
    this.http = new HostHttp({
      fetch: opts.fetch,
      hostName: 'GitLab',
      token: opts.token,
      // Bearer is taken for an OAuth token and for a personal, project or
      // group access token alike, which is what git's own `oauth2` user takes.
      headers: { Authorization: `Bearer ${opts.token}`, Accept: 'application/json', 'User-Agent': 'hexis' },
    });
  }

  async open(input: OpenPullRequestInput): Promise<HostPullRequest & { existed: boolean }> {
    const answer = await this.http.send('POST', this.mergeRequests, {
      source_branch: input.head,
      target_branch: input.base,
      title: input.title,
      description: input.description,
    });
    if (answer.ok) return { ...this.mergeRequestOf(answer), existed: false };
    // 409: the source branch already has an open merge request. Adopted when it is for this target.
    if (answer.status === 409) {
      const query = `state=opened&source_branch=${encodeURIComponent(input.head)}&target_branch=${encodeURIComponent(input.base)}`;
      const found = await this.http.send('GET', `${this.mergeRequests}?${query}`);
      const first = found.ok && Array.isArray(found.body) ? found.body[0] : undefined;
      if (first !== undefined) return { ...this.mergeRequestOf({ ...found, body: first }), existed: true };
    }
    throw this.http.failure(answer, saidBy(answer));
  }

  async update(id: string, text: PullRequestText): Promise<void> {
    const answer = await this.http.send('PUT', this.one(id), { title: text.title, description: text.description });
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
  }

  async close(id: string): Promise<void> {
    const answer = await this.http.send('PUT', this.one(id), { state_event: 'close' });
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
  }

  async read(id: string): Promise<HostPullRequest> {
    const answer = await this.http.send('GET', this.one(id));
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
    return this.mergeRequestOf(answer);
  }

  private one(id: string): string {
    return `${this.mergeRequests}/${encodeURIComponent(id)}`;
  }

  private mergeRequestOf(answer: HostAnswer): HostPullRequest {
    const body = recordOf(answer.body);
    if (typeof body.iid !== 'number') {
      throw new PullRequestHostError('unexpected', 'GitLab answered without the merge request.', answer.status);
    }
    const merged = body.state === 'merged';
    // A squashed merge names its commit under another field. A fast-forward names none.
    const commit = typeof body.merge_commit_sha === 'string' ? body.merge_commit_sha : body.squash_commit_sha;
    return {
      id: String(body.iid),
      url: typeof body.web_url === 'string' ? body.web_url : '',
      // `opened`, and `locked` while GitLab is merging it, are both still open.
      state: merged ? 'merged' : body.state === 'closed' ? 'closed' : 'open',
      mergeCommit: merged && typeof commit === 'string' ? commit : null,
    };
  }
}

/** GitLab's own words: `message` (a sentence, a list of them, or a map of field to list) or `error`. */
function saidBy(answer: HostAnswer): string | null {
  const body = recordOf(answer.body);
  const said = body.message ?? body.error;
  if (typeof said === 'string') return said || null;
  if (Array.isArray(said)) return said.filter((item) => typeof item === 'string').join('; ') || null;
  if (said !== null && typeof said === 'object') return JSON.stringify(said);
  return null;
}
