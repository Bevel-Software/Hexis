import { vi } from 'vitest';
import type { SpaceSummary } from '..';

/** The spaces a deployment starts with, plus one kept by Hexis and one mirror. */
export const FIRST_KNOWLEDGE: SpaceSummary = {
  id: 'sp-kb',
  app: 'knowledge',
  name: 'KnowledgeBase',
  kind: 'space',
  source: 'first',
  repositoryKey: 'primary',
  defaultBranch: 'target-company-state',
  folder: 'KnowledgeBase',
  mirror: null,
};

export const KEPT_BY_HEXIS: SpaceSummary = {
  id: 'sp-sales',
  app: 'knowledge',
  name: 'Sales Playbook',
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
  answer?: (request: SentRequest) => Response;
}) {
  const sent: SentRequest[] = [];
  let list = opts.list ?? [];
  const fetch = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    if (method === 'GET' && url === '/api/spaces') {
      return json({ spaces: list, mayManage: opts.mayManage ?? false });
    }
    const request: SentRequest = { method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    sent.push(request);
    return opts.answer ? opts.answer(request) : json({ error: 'Not answered in this test.' }, 500);
  });
  return {
    fetch,
    sent,
    /** What the next read of the list answers. */
    setList: (next: SpaceSummary[]) => {
      list = next;
    },
  };
}
