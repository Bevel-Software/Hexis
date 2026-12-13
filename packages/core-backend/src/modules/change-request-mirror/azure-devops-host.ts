import type { HostPullRequest, IPullRequestHost, OpenPullRequestInput, PullRequestText } from './change-request-mirror.contract.js';
import { HostHttp, PullRequestHostError, recordOf, repositoryUrlOf, type HostAnswer } from './host-http.js';

const API_VERSION = '7.1';
/** Azure DevOps refuses a longer description. */
const DESCRIPTION_MAX = 4000;

/**
 * Where an Azure DevOps repository's pull requests are, in the API and for a
 * person, read from the address git uses. Everything before `/_git/` is the
 * organisation and project (a collection too, on Azure DevOps Server), and
 * the API lives under the same prefix.
 */
function azureDevOpsPlacesOf(url: string): { api: string; web: string } {
  const parsed = repositoryUrlOf(url, 'Azure DevOps');
  const at = parsed.pathname.indexOf('/_git/');
  const prefix = at < 0 ? '' : parsed.pathname.slice(0, at);
  const repository = at < 0 ? '' : parsed.pathname.slice(at + '/_git/'.length).replace(/\/+$/, '');
  if (!prefix || !repository || repository.includes('/')) {
    throw new PullRequestHostError(
      'refused',
      "The repository's address is not an Azure DevOps repository address: https://dev.azure.com/<organisation>/<project>/_git/<repository> is expected.",
    );
  }
  // `origin` leaves out a user name written into the address (`https://org@dev.azure.com/…`).
  return {
    api: `${parsed.origin}${prefix}/_apis/git/repositories/${repository}/pullrequests`,
    web: `${parsed.origin}${prefix}/_git/${repository}/pullrequest`,
  };
}

/** Pull requests of one Azure DevOps repository. */
export class AzureDevOpsPullRequests implements IPullRequestHost {
  private readonly http: HostHttp;
  private readonly api: string;
  private readonly web: string;

  constructor(opts: { url: string; token: string; fetch: typeof fetch }) {
    ({ api: this.api, web: this.web } = azureDevOpsPlacesOf(opts.url));
    this.http = new HostHttp({
      fetch: opts.fetch,
      hostName: 'Azure DevOps',
      token: opts.token,
      headers: {
        // A personal access token is the password of a user with no name.
        Authorization: `Basic ${Buffer.from(`:${opts.token}`, 'utf8').toString('base64')}`,
        Accept: 'application/json',
        'User-Agent': 'hexis',
      },
      // A token it does not take is answered with its sign-in page, not with 401.
      signInStatuses: [203, 302],
    });
  }

  async open(input: OpenPullRequestInput): Promise<HostPullRequest & { existed: boolean }> {
    const sourceRefName = `refs/heads/${input.head}`;
    const targetRefName = `refs/heads/${input.base}`;
    const answer = await this.http.send('POST', this.all(), {
      sourceRefName,
      targetRefName,
      title: input.title,
      description: fitted(input.description),
    });
    if (answer.ok) return { ...this.pullRequestOf(answer), existed: false };
    // 409: an active pull request for the two branches already exists.
    if (answer.status === 409) {
      const query =
        `searchCriteria.sourceRefName=${encodeURIComponent(sourceRefName)}` +
        `&searchCriteria.targetRefName=${encodeURIComponent(targetRefName)}` +
        `&searchCriteria.status=active&api-version=${API_VERSION}`;
      const found = await this.http.send('GET', `${this.api}?${query}`);
      const list = recordOf(found.body).value;
      const first = found.ok && Array.isArray(list) ? list[0] : undefined;
      if (first !== undefined) return { ...this.pullRequestOf({ ...found, body: first }), existed: true };
    }
    throw this.http.failure(answer, saidBy(answer));
  }

  async update(id: string, text: PullRequestText): Promise<void> {
    const answer = await this.http.send('PATCH', this.one(id), { title: text.title, description: fitted(text.description) });
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
  }

  async close(id: string): Promise<void> {
    const answer = await this.http.send('PATCH', this.one(id), { status: 'abandoned' });
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
  }

  async read(id: string): Promise<HostPullRequest> {
    const answer = await this.http.send('GET', this.one(id));
    if (!answer.ok) throw this.http.failure(answer, saidBy(answer));
    return this.pullRequestOf(answer);
  }

  private all(): string {
    return `${this.api}?api-version=${API_VERSION}`;
  }

  private one(id: string): string {
    return `${this.api}/${encodeURIComponent(id)}?api-version=${API_VERSION}`;
  }

  private pullRequestOf(answer: HostAnswer): HostPullRequest {
    const body = recordOf(answer.body);
    if (typeof body.pullRequestId !== 'number') {
      throw new PullRequestHostError('unexpected', 'Azure DevOps answered without the pull request.', answer.status);
    }
    const merged = body.status === 'completed';
    const commit = recordOf(body.lastMergeCommit).commitId;
    return {
      id: String(body.pullRequestId),
      // The answer carries the API's address only, so the page's is built.
      url: `${this.web}/${body.pullRequestId}`,
      state: merged ? 'merged' : body.status === 'abandoned' ? 'closed' : 'open',
      mergeCommit: merged && typeof commit === 'string' ? commit : null,
    };
  }
}

function fitted(description: string): string {
  return description.length <= DESCRIPTION_MAX ? description : `${description.slice(0, DESCRIPTION_MAX - 1)}…`;
}

function saidBy(answer: HostAnswer): string | null {
  const message = recordOf(answer.body).message;
  return typeof message === 'string' && message ? message : null;
}
