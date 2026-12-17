import { vi } from 'vitest';
import type { ConnectedRepositories, SpaceSummary } from '..';
import type { RepositoryContents } from '../services/spaces.api';

/** The spaces a deployment starts with, plus one kept by Hexis and one mirror. */
export const FIRST_KNOWLEDGE: SpaceSummary = {
  id: 'sp-kb',
  app: 'knowledge',
  name: 'KnowledgeBase',
  description: '',
  owned: false,
  kind: 'space',
  source: 'hexis',
  repositoryKey: 'primary',
  defaultBranch: 'target-company-state',
  folder: 'KnowledgeBase',
  mirror: null,
};

export const KEPT_BY_HEXIS: SpaceSummary = {
  id: 'sp-sales',
  app: 'knowledge',
  name: 'Sales Playbook',
  description: 'Pitch, pricing and objection handling.',
  owned: true,
  kind: 'space',
  source: 'hexis',
  repositoryKey: 'sales-playbook',
  defaultBranch: '~sales-playbook~main',
  folder: '',
  mirror: null,
};

export const MIRROR: SpaceSummary = {
  id: 'sp-docs',
  app: 'knowledge',
  name: 'Product Docs',
  description: '',
  owned: false,
  kind: 'space',
  source: 'mirror',
  repositoryKey: 'docs',
  defaultBranch: '~docs~main',
  folder: 'content',
  mirror: {
    url: 'https://github.com/example-org/docs.git',
    branch: 'main',
    hasToken: true,
    syncDirection: 'hexis',
    crMirror: null,
    lastSyncAt: '2026-12-01T10:00:00.000Z',
    lastSyncCommit: 'a41f9c2d07b5e3f1',
    lastSyncError: null,
  },
};

export const json = (body: unknown, status = 200): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export interface SentRequest {
  method: string;
  url: string;
  body: unknown;
}

/**
 * A stand-in for the spaces routes. `GET /api/spaces` answers `list`; every
 * other request is recorded in `sent` and answered by `answer`.
 */
export function spacesServer(opts: {
  list?: SpaceSummary[];
  mayManage?: boolean;
  /** What `GET /api/spaces/repositories` answers. */
  repositories?: ConnectedRepositories;
  /**
   * What `GET /api/spaces/repositories/<owner>/<name>` answers for a
   * repository (`owner/name`) on the branch asked for, or null when none was.
   * A `Response` is sent as it is. With none given, the route answers as a
   * server that does not have it yet.
   */
  contents?: (fullName: string, branch: string | null) => RepositoryContents | Response;
  answer?: (request: SentRequest) => Response;
}) {
  const sent: SentRequest[] = [];
  /** Each read of a repository's contents, as `<owner>/<name>@<branch asked for, or nothing>`. */
  const read: string[] = [];
  let list = opts.list ?? [];
  const fetch = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const contentsOf = method === 'GET' ? /^\/api\/spaces\/repositories\/([^/?]+)\/([^/?]+)(?:\?branch=(.*))?$/.exec(url) : null;
    if (contentsOf) {
      const fullName = `${decodeURIComponent(contentsOf[1]!)}/${decodeURIComponent(contentsOf[2]!)}`;
      const branch = contentsOf[3] === undefined ? null : decodeURIComponent(contentsOf[3]);
      read.push(`${fullName}@${branch ?? ''}`);
      if (!opts.contents) return json({ error: 'Not found' }, 404);
      const answer = opts.contents(fullName, branch);
      return answer instanceof Response ? answer : json(answer);
    }
    if (method === 'GET' && url === '/api/spaces') {
      return json({ spaces: list, mayManage: opts.mayManage ?? false });
    }
    if (method === 'GET' && url === '/api/spaces/repositories') {
      // With none given, the route answers as a server that does not have it yet.
      return opts.repositories ? json(opts.repositories) : json({ error: 'Not found' }, 404);
    }
    const request: SentRequest = { method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    sent.push(request);
    return opts.answer ? opts.answer(request) : json({ error: 'Not answered in this test.' }, 500);
  });
  return {
    fetch,
    sent,
    read,
    /** What the next read of the list answers. */
    setList: (next: SpaceSummary[]) => {
      list = next;
    },
  };
}
