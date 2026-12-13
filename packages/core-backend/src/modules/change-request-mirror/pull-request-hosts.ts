import type { RepositoryCrMirror } from '../repositories/index.js';
import { AzureDevOpsPullRequests } from './azure-devops-host.js';
import type { IPullRequestHost } from './change-request-mirror.contract.js';
import { GitHubPullRequests } from './github-host.js';
import { GitLabMergeRequests } from './gitlab-host.js';

/** One repository on one host, and the token its git uses. */
export interface PullRequestHostTarget {
  host: RepositoryCrMirror;
  /** The repository's address, as git is given it. */
  url: string;
  token: string;
}

/** The pull requests of one repository on its host. `fetchImpl` is injected so suites answer for the host. */
export function pullRequestHostFor(target: PullRequestHostTarget, fetchImpl: typeof fetch = fetch): IPullRequestHost {
  const opts = { url: target.url, token: target.token, fetch: fetchImpl };
  switch (target.host) {
    case 'github':
      return new GitHubPullRequests(opts);
    case 'gitlab':
      return new GitLabMergeRequests(opts);
    case 'azure-devops':
      return new AzureDevOpsPullRequests(opts);
  }
}
