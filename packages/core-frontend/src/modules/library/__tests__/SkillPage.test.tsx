import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { useContext } from 'react';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { PageToolsContext, WorkspaceContext, type WorkspaceContextValue } from '../../workspace';
import { AuthContext, type AuthContextValue } from '../../auth';
import { GitContext, type GitContextValue } from '../../git';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import type { PullRequestSummary, VersionControlEvent } from '@bevel-software/platform-shared';
import type { useEventBus } from '../../version-control';
import type { ToolSecrets } from '../../secrets-vault';
import type { LibraryContextValue } from '../state/library-data';

// The page's data loading goes through the module's api service (which wraps
// authFetch), so the mocks sit there — same pattern as the other modules.
const apiMock = vi.hoisted(() => ({
  getSkill: vi.fn(),
  getSkillFile: vi.fn(),
  proposeChange: vi.fn(),
  mergePullRequest: vi.fn(),
  cancelPullRequest: vi.fn(),
  fetchPrDetail: vi.fn(),
  approvePrFile: vi.fn(),
  getOrCreateWorkspace: vi.fn(),
  writeFile: vi.fn(),
  listSkillAccessRequests: vi.fn(async (): Promise<unknown[]> => []),
}));
/**
 * The props the page last handed its reading pane — so a test can drive a
 * callback the pane only reaches through an HTML page's frame (Open in the
 * platform). The pane itself renders as it always does.
 */
const paneProps = vi.hoisted(() => ({
  last: null as null | { onOpenInPlatform?: () => void; linkHome?: { path: string; branch: string } },
}));
vi.mock('../components/skill-page/SkillFilePane', async (importOriginal) => {
  const real = await importOriginal<typeof import('../components/skill-page/SkillFilePane')>();
  return {
    SkillFilePane: (props: Parameters<typeof real.SkillFilePane>[0]) => {
      paneProps.last = props;
      return real.SkillFilePane(props);
    },
  };
});

vi.mock('../services/library.api', () => ({
  defaultWorkspaceId: () => 'target-company-state',
  getSkill: apiMock.getSkill,
  getSkillFile: apiMock.getSkillFile,
  proposeChange: apiMock.proposeChange,
  listSkills: vi.fn(),
  // The write-access request surface: nothing pending, nothing asked — unless
  // a test puts a request on it.
  listSkillAccessRequests: apiMock.listSkillAccessRequests,
  reconcileSkillAccessRequest: vi.fn(async () => false),
  requestSkillAccess: vi.fn(async () => ({ number: 1 })),
  // Real behaviour, not a stub: the page resolves the caller's own request by
  // this branch name, so a `vi.fn()` returning undefined would quietly disable
  // the very lookup these tests are checking.
  suggestionBranchFor: (email: string, skill: string) =>
    `suggestions/${email.split('@')[0]}/${skill}`,
}));
/**
 * What the page takes from the workspace module, at its entry; everything
 * else the entry offers stays its own: the write path a writer's in-place
 * Save goes through, and the workspace a branch opens to, which a read of a
 * file on a branch goes through as well.
 */
vi.mock('../../workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../workspace')>()),
  getOrCreateWorkspace: apiMock.getOrCreateWorkspace,
  writeFile: apiMock.writeFile,
}));
/**
 * The reading pane's two renderers, at the component files the pane imports
 * them from.
 *
 *  - The markdown view: the pipeline (mermaid etc.) stays out of this test.
 *    The stand-in renders the raw source so assertions can see the body
 *    text, plus probes for the wiring the page hands the view: a click on a
 *    link (another file, and a section of this one), where the page says
 *    such a link leads, and what the image resolver answers for a picture
 *    beside the file.
 *  - The HTML renderer: its frame and cards are its own suite's business.
 *    The stand-in shows what the page hands it: the page-tool bridge, and
 *    the path a page's calls would be recorded under.
 */
vi.mock('../../workspace/components/renderers/KbMarkdownView', () => ({
  KbMarkdownView: ({
    source,
    onOpenFile,
    fileLinkTarget,
    onOpenNodeId,
    nodeIdLinkTarget,
    resolveImage,
  }: {
    source: string;
    onOpenFile: (href: string) => void;
    fileLinkTarget?: (href: string) => unknown;
    onOpenNodeId?: (id: string) => void;
    nodeIdLinkTarget?: (id: string) => unknown;
    resolveImage?: (src: string) => unknown;
  }) => (
    <div data-testid="md-view">
      {source}
      <h2 id="steps">Steps</h2>
      <button type="button" onClick={() => onOpenFile('Some%20File.md')}>
        link-probe
      </button>
      <button type="button" onClick={() => onOpenFile('SKILL.md#steps')}>
        section-probe
      </button>
      <button type="button" onClick={() => onOpenNodeId?.('newsletter#steps')}>
        self-id-probe
      </button>
      <button type="button" onClick={() => onOpenNodeId?.('plan-node#goal')}>
        other-id-probe
      </button>
      <span data-testid="other-id-target-probe">
        {JSON.stringify(nodeIdLinkTarget ? nodeIdLinkTarget('plan-node#goal') : 'no-target')}
      </span>
      <span data-testid="self-id-target-probe">
        {JSON.stringify(nodeIdLinkTarget ? nodeIdLinkTarget('newsletter#steps') : 'no-target')}
      </span>
      <span data-testid="link-target-probe">
        {JSON.stringify(fileLinkTarget ? fileLinkTarget('Some%20File.md') : 'no-target')}
      </span>
      <span data-testid="section-target-probe">
        {JSON.stringify(fileLinkTarget ? fileLinkTarget('SKILL.md#steps') : 'no-target')}
      </span>
      <span data-testid="image-probe">
        {JSON.stringify(resolveImage ? resolveImage('./assets/shot.png') : 'no-resolver')}
      </span>
    </div>
  ),
}));
vi.mock('../../workspace/components/renderers/HtmlRenderer', () => ({
  HtmlRenderer: ({ filePath }: { filePath: string }) => {
    const tools = useContext(PageToolsContext);
    return (
      <div data-testid="html-view" data-file={filePath}>
        {tools ? tools.pagePath : 'no tools'}
      </div>
    );
  },
}));
// The pull-request calls, at the pr module's entry, where the page and the
// change boxes import them from. Approving is a step of its own before the
// merge — the gate refuses to merge a markdown file with owners until an
// eligible approver has approved this head.
vi.mock('../../pr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../pr')>()),
  mergePullRequest: apiMock.mergePullRequest,
  cancelPullRequest: apiMock.cancelPullRequest,
  fetchPrDetail: apiMock.fetchPrDetail,
  approvePrFile: apiMock.approvePrFile,
}));

// The file bar's Edit-or-Propose decision asks the per-file access resolver.
// Default here is the READER's answer (`canWrite: false`) so the proposing
// suites below exercise the propose path; the Edit test flips it.
const accessMock = vi.hoisted(() => ({
  result: {
    canWrite: false,
    eligible: { roles: [], users: [] },
    owners: { roles: [], users: [] },
  },
  fetchFileAccess: vi.fn(),
  fetchFileAccessBatch: vi.fn<(workspaceId: string, paths: string[], verb: string) => Promise<unknown>>(
    async () => ({ results: {} }),
  ),
  // The Manage-access dialog's own calls — Share opens the real dialog.
  grantAccess: vi.fn(),
  suggestPrincipals: vi.fn(),
}));
accessMock.fetchFileAccess.mockImplementation(async () => accessMock.result);

/**
 * The access module's server, answered where the module meets it: its HTTP
 * endpoints. Each request is handed to the matching recorder above with the
 * arguments it carries on the wire (`kind` included, defaulted or not), and
 * its answer goes back as the endpoint's JSON; a recorder that throws is a
 * refused request. `null` for any other address.
 */
async function answerAccess(url: URL, init?: RequestInit): Promise<Response | null> {
  const route = /^\/api\/workspace\/([^/]+)\/access(\/batch|\/grant|\/suggest)?$/.exec(url.pathname);
  if (!route) return null;
  const workspaceId = decodeURIComponent(route[1]);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const q = url.searchParams;
  try {
    const answer =
      route[2] === undefined
        ? await accessMock.fetchFileAccess(workspaceId, q.get('path'), q.get('kind'))
        : route[2] === '/batch'
          ? await accessMock.fetchFileAccessBatch(workspaceId, body.paths, body.verb ?? 'write')
          : route[2] === '/grant'
            ? await accessMock.grantAccess(workspaceId, body)
            : await accessMock.suggestPrincipals(workspaceId, q.get('q'));
    return new Response(JSON.stringify(answer ?? null), { status: 200 });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), { status: 403 });
  }
}

// The server's event bus, as version control's entry offers it: the double
// the current `harness` was handed. Everything else the entry offers stays.
const busSeam = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../version-control', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../version-control')>()),
  useEventBus: () => busSeam.current,
}));

// The page reads the catalog through `useLibrary()`. Mocking the hook rather
// than mounting `LibraryProvider` keeps the provider's real fetch (and its N+1
// `getSkill`) out of a test about one page.
const libraryMock = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('../state/library-data', () => ({
  useLibrary: () => libraryMock.value,
}));

import { SkillPage } from '../components/skill-page/SkillPage';
import { LibraryToastProvider } from '../state/toast';
import { expectTitleRowSpansTheDocumentColumn } from './title-row-actions';
import { PAGE_HEADER_TESTID } from '../../../shared/theme/header';
import { expectTitleKeepsItsInk } from '../../../__tests__/title-ink-room';

const workspace = {
  workspaceId: 'target-company-state',
  kbDirName: 'knowledge-base',
} as unknown as WorkspaceContextValue;

const auth = {
  user: { id: 'u1', email: 'razvan@bevel.software', name: 'Razvan' },
  token: 't',
  isLoading: false,
  login: async () => {},
  logout: () => {},
} as AuthContextValue;

// The page's id-link resolver (`useNodeIdNav`) reads the current branch off
// this context; the id-link tests need only that branch, so a minimal stub is
// all the provider needs to be.
const git = {
  status: { branch: 'main', hasUpstream: true, unmergedFromUpstream: false },
  branches: [],
  availability: 'ready',
  lastError: null,
  refreshStatus: async () => null,
  refreshBranches: async () => {},
  createBranch: async () => {},
  deleteBranch: async () => {},
  pull: async () => {},
  fetchForkBase: async () => null,
  fetchFileHistory: async () => [],
  fetchFileDiff: async () => '',
  fetchFileAtChange: async () => ({ baseline: null, current: null }),
  fetchFileComparison: async () => '',
} as GitContextValue;

const skillSummary = {
  name: 'newsletter',
  description: 'Drafts the Friday newsletter for review.',
  path: 'Skills/newsletter',
};

const skillDetail = {
  ...skillSummary,
  body: '# Newsletter drafter\nCollect the news and draft the letter.',
  allowedTools: ['slack_post_message'],
  files: ['Skills/newsletter/sources.yaml'],
};

const slackTool: ToolSecrets = {
  slug: 'slack',
  name: 'slack',
  path: 'Tools/slack.tool',
  type: 'http',
  setup: null,
  canWrite: false,
  variables: [
    {
      name: 'SIGNIN',
      scope: 'user',
      label: 'Slack sign-in',
      key: 'slack_SIGNIN',
      adminConfigured: true,
      userConfigured: false,
      oauth: true,
      authorized: false,
    },
  ],
};

/** An open change request from someone else, touching SKILL.md. */
const foreignCr = {
  number: 7,
  title: 'Changes from Olga. Newsletter',
  author: { login: 'bevel-bot', name: 'Bevel Bot' },
  appAuthor: { name: 'Olga Martin' },
  branch: 'suggestions/olga/newsletter',
  base: 'main',
  state: 'open',
  createdAt: new Date().toISOString(),
  touchedNodePaths: ['Skills/newsletter/SKILL.md'],
  review: {},
  url: '',
} as unknown as PullRequestSummary;

function libraryValue(
  owned: boolean,
  crs: PullRequestSummary[] = [],
  mine: number[] = [],
  /** Write on SKILL.md — defaults to `owned`: an owner writes. */
  canWrite: boolean = owned,
): LibraryContextValue {
  return {
    crs,
    myCrNumbers: new Set(mine),
    items: [
      {
        kind: 'skill',
        id: 'newsletter',
        name: 'newsletter',
        description: skillSummary.description,
        owned,
        canWrite,
        plugin: null,
        path: skillSummary.path,
        status: { state: 'ok', text: '' },
      },
    ],
    skills: [skillSummary],
    tools: [slackTool],
    allowedToolsBySkill: new Map([['newsletter', ['slack_post_message']]]),
    ownedSkills: owned ? new Set(['newsletter']) : new Set<string>(),
    writableSkills: canWrite ? new Set(['newsletter']) : new Set<string>(),
    ownedTools: new Set<string>(),
    loading: false,
    error: null,
    reload: () => {},
    pluginSummaries: [],
    pluginsLoading: false,
    pluginsError: null,
    reloadPlugins: () => {},
  } as unknown as LibraryContextValue;
}

type Bus = NonNullable<ReturnType<typeof useEventBus>>;

/**
 * A test double for the event bus. The merge outcome reaches the page this way,
 * with a state poll behind it in case an event is lost: the POST that starts it
 * acks 202 and returns long before git has run. So a test that never emits, and
 * shows that poll no merged or closed request, is a test of an apply that never
 * finished, which is itself worth asserting. The page and the change boxes
 * read it through version control's entry (`useEventBus`); `harness` hands it
 * there.
 */
function makeFakeBus() {
  const handlers: Record<string, ((e: VersionControlEvent) => void)[]> = {};
  const bus: Bus & { emit(e: VersionControlEvent): void } = {
    subscribe(kind, handler) {
      (handlers[kind] ??= []).push(handler as (e: VersionControlEvent) => void);
      return () => {
        handlers[kind] = (handlers[kind] ?? []).filter((h) => h !== handler);
      };
    },
    setFocus() {},
    watchWorkspace() {
      return () => {};
    },
    emit(e) {
      (handlers[e.kind] ?? []).forEach((h) => h(e));
    },
  };
  return bus;
}

function renderPage(
  owned: boolean,
  crs: PullRequestSummary[] = [],
  mine: number[] = [],
  bus: Bus = makeFakeBus(),
  routerState?: Record<string, unknown>,
  /** Catalog-state overrides — e.g. `{ loading: true }` for the early case. */
  library?: Partial<LibraryContextValue>,
  /** Props the canonical /workspace mount passes; the legacy route passes none. */
  pageProps?: { provisional?: boolean },
  /** Git state — overridden to test what the page does when there is no log. */
  gitValue: GitContextValue = git,
  /** Workspace state — overridden to test the page before the KB dir is known. */
  workspaceValue: WorkspaceContextValue = workspace,
) {
  libraryMock.value = { ...libraryValue(owned, crs, mine), ...library };
  return render(harness(bus, gitValue, routerState, pageProps, workspaceValue));
}

/** Where a link out of the page took the router: the Knowledge app's path. */
function NavigatedTo() {
  const location = useLocation();
  return (
    <>
      <div data-testid="navigated-to">{location.pathname}</div>
      <div data-testid="navigated-raw-file">
        {String((location.state as { rawFile?: boolean } | null)?.rawFile === true)}
      </div>
    </>
  );
}

/**
 * Wait for the page to stop loading before driving it.
 *
 * The reading pane is the LAST thing to arrive: it needs the skill detail
 * (which is also what puts the second tab on screen) and then the file's bytes
 * off the default branch. Waiting on a TAB instead can resolve earlier —
 * `findByRole('tab', …)` is satisfied by the SKILL.md tab, which renders
 * before either of those lands.
 *
 * Why the keyboard tests use it: `jumps to the first and last file with Home
 * and End` was seen failing in full-suite runs on a loaded machine, never in
 * isolation (0 in 20 runs). The cause was NOT established — a deliberately
 * delayed detail load does not reproduce it, and the same runs on the
 * unmodified file were too few to tell the two versions apart. What is certain
 * is that both keyboard tests were driving the tablist while several requests
 * were still in flight, and they are about arrow keys, not about loading. So
 * they start from a settled page. If the flake outlives this, the cause is
 * somewhere else and this at least stops the tablist tests from being where it
 * is hunted.
 */
async function settled() {
  await screen.findByTestId('md-view');
}

/**
 * The provider tree `renderPage` mounts, as a value — so a test can hand the
 * SAME tree back to `rerender` with a different git state and watch the page
 * react WITHOUT remounting it. Remounting would reset the very state
 * (`historyOpen`) those tests are about, and pass whatever the page did.
 */
function harness(
  bus: Bus,
  gitValue: GitContextValue,
  routerState?: Record<string, unknown>,
  pageProps?: { provisional?: boolean },
  workspaceValue: WorkspaceContextValue = workspace,
  /** The fragment the page's address arrives with, e.g. `#steps`. */
  hash = '',
) {
  busSeam.current = bus;
  return (
    <MemoryRouter
      initialEntries={[
        { pathname: '/skills-and-tools/skills/newsletter', hash, state: routerState ?? null },
      ]}
    >
      <AuthContext.Provider value={auth}>
        <WorkspaceContext.Provider value={workspaceValue}>
          <GitContext.Provider value={gitValue}>
            {/* The real toast provider: the success message IS the page's
                report that the merge landed, so a stubbed-out toast would
                leave the one assertion that matters unmakeable. */}
            <LibraryToastProvider>
              <Routes>
                <Route
                  path="/skills-and-tools/skills/:name"
                  element={<SkillPage {...(pageProps ?? {})} />}
                />
                <Route path="/workspace/*" element={<NavigatedTo />} />
                <Route path="/skills-and-tools/connect" element={<NavigatedTo />} />
                <Route path="/skills-and-tools" element={<NavigatedTo />} />
              </Routes>
            </LibraryToastProvider>
          </GitContext.Provider>
        </WorkspaceContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

/**
 * SKILL.md as it sits in git — frontmatter and all. The skills API strips the
 * frontmatter off `skill.body`, so the difference between these two is exactly
 * the bug the raw-vs-raw rule exists to prevent.
 */
const RAW_MAIN = `---
name: newsletter
allowed-tools: [slack_post_message]
---
# Newsletter drafter
Collect the news and draft the letter.`;
const RAW_BRANCH = RAW_MAIN.replace('draft the letter', 'ship the letter');

/**
 * A file's text on a branch, as the server holds it: what the page reads for
 * the editor's base and for each change request's diff.
 */
const serverMock = vi.hoisted(() => ({
  fileOnBranch: vi.fn<(branch: string, repoRelativePath: string) => Promise<string>>(),
}));

/**
 * The workspace each branch opens to. The default branch's is the page's own
 * workspace; any other branch gets an id that names it, so a file read in
 * that workspace can be answered from the branch.
 */
function workspaceIdOf(branch: string): string {
  return branch === DEFAULT_BRANCH ? 'target-company-state' : `branch-${encodeURIComponent(branch)}`;
}
function branchOfWorkspace(workspaceId: string): string {
  return workspaceId.startsWith('branch-')
    ? decodeURIComponent(workspaceId.slice('branch-'.length))
    : DEFAULT_BRANCH;
}

/**
 * The change-request reads, answered where change requests' own service
 * meets the server: the open and own request lists (empty: the page's
 * requests come from the library), the fork point (none, so the boxes diff
 * against the default branch), and a file read in a branch's workspace,
 * from `serverMock.fileOnBranch`; a read it refuses is a 404. `null` for any
 * other address.
 */
async function answerChangeRequestReads(url: URL): Promise<Response | null> {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  if (/^\/api\/workflow\/change-requests(\/mine)?$/.test(url.pathname)) return json([]);
  if (/^\/api\/workflow\/change-requests\/\d+\/fork-point-file$/.test(url.pathname)) {
    return json({ content: null, forkSha: null });
  }
  const read = /^\/api\/workspace\/([^/]+)\/file$/.exec(url.pathname);
  if (!read) return null;
  const path = url.searchParams.get('path') ?? '';
  const repoRelativePath = path.replace(/^knowledge-base\//, '');
  try {
    return json({ content: await serverMock.fileOnBranch(branchOfWorkspace(read[1]), repoRelativePath) });
  } catch (err) {
    // The read's own status, when the rejection names one (a refusal stays a
    // refusal); everything else is the 404 a missing file answers. The
    // message is derived safely, so even a nullish rejection answers instead
    // of crashing the mock.
    const status = (err as { status?: unknown } | null)?.status;
    const code = typeof status === 'number' ? status : 404;
    const message = err instanceof Error ? err.message : String(err ?? '');
    return new Response(JSON.stringify({ error: message }), { status: code });
  }
}

/**
 * The server, where the page's modules meet it. The node id of the file in
 * the pane, as the backend answers it for the default branch
 * (`resolve-path`): SKILL.md is the node `newsletter`, and no other file of
 * the skill is a node. The access endpoints go to `answerAccess`, the
 * change-request reads to `answerChangeRequestReads`. Every other request
 * goes to the real fetch, as it always has.
 */
let resolvePathSpy: MockInstance<typeof fetch>;
beforeEach(() => {
  const realFetch = globalThis.fetch;
  resolvePathSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const parsed = new URL(url, 'http://app.test');
    const access = (await answerAccess(parsed, init)) ?? (await answerChangeRequestReads(parsed));
    if (access) return access;
    if (!url.includes('/resolve-path?')) return realFetch(input, init);
    return url.includes(encodeURIComponent('knowledge-base/Skills/newsletter/SKILL.md'))
      ? new Response(JSON.stringify({ id: 'newsletter' }), { status: 200 })
      : new Response('{}', { status: 404 });
  });
});
afterEach(() => {
  resolvePathSpy.mockRestore();
});

beforeEach(() => {
  apiMock.getSkill.mockReset().mockResolvedValue(skillDetail);
  apiMock.getSkillFile.mockReset().mockResolvedValue('watchlist:\n  - topic: AI');
  serverMock.fileOnBranch
    .mockReset()
    .mockImplementation((branch: string) =>
      Promise.resolve(branch.startsWith('suggestions/') ? RAW_BRANCH : RAW_MAIN),
    );
  apiMock.getOrCreateWorkspace.mockReset().mockImplementation(async (branch: string) => ({
    workspace: { id: workspaceIdOf(branch), kbDirName: 'knowledge-base' },
  }));
  apiMock.proposeChange.mockReset().mockResolvedValue({ branch: 'b' });
  // 202 ack, which is all the endpoint ever returns — the merge itself runs
  // server-side afterwards and reports over the bus.
  apiMock.mergePullRequest.mockReset().mockResolvedValue({ status: 'merging', number: 7 });
  apiMock.cancelPullRequest.mockReset().mockResolvedValue(undefined);
  // SKILL.md is markdown with owners, so the gate counts it: unapproved, it
  // blocks the merge. This is the shape the real detail endpoint returns.
  apiMock.fetchPrDetail.mockReset().mockResolvedValue({
    number: 7,
    state: 'open',
    approvals: [
      {
        path: 'Skills/newsletter/SKILL.md',
        isApproved: false,
        approvedBy: [],
        eligibleApprovers: { roles: ['Newsroom'], users: [] },
        inMergeGate: true,
      },
    ],
  });
  apiMock.approvePrFile.mockReset().mockResolvedValue([]);
  accessMock.result = {
    canWrite: false,
    eligible: { roles: [], users: [] },
    owners: { roles: [], users: [] },
  };
});

describe('SkillPage direct read', () => {
  // What the skills API adds to a current skill: the workspace its files read
  // from, so the page can read them without opening a workspace first.
  const location = { id: encodeURIComponent(DEFAULT_BRANCH), kbDirName: 'knowledge-base' };

  beforeEach(() => {
    apiMock.getSkill.mockResolvedValue({ ...skillDetail, workspace: location });
    apiMock.getOrCreateWorkspace.mockClear();
  });

  it('uses the supplied workspace to show the full file without opening the workspace again', async () => {
    renderPage(false);
    expect((await screen.findByTestId('md-view')).textContent).toContain('name: newsletter');
    expect(apiMock.getOrCreateWorkspace).not.toHaveBeenCalled();
    // The read itself went to the workspace the skill payload named, not to
    // whatever default workspace a fallback might pick.
    expect(
      resolvePathSpy.mock.calls.some(([input]) => String(input).includes(`/api/workspace/${location.id}/file?path=`)),
    ).toBe(true);
    expect(screen.getByRole('tabpanel')).not.toHaveAttribute('aria-busy');
  });

  it.each([
    [403, 'You do not have access to this file.'],
    [404, 'HTTP 404'],
    [500, 'HTTP 500'],
  ] as const)('ends the busy state and reports a %i read failure', async (status, expected) => {
    // The client wraps the failed read as `HTTP <status>`; a 403 is described
    // as the access decision it is.
    serverMock.fileOnBranch.mockRejectedValue(Object.assign(new Error('read failed'), { status }));
    renderPage(false);
    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.getByRole('tabpanel')).not.toHaveAttribute('aria-busy');
    expect(screen.queryByTestId('md-view')).toBeNull();
  });

  it('a broken read offers Try again, and a good retry shows the file', async () => {
    serverMock.fileOnBranch
      .mockRejectedValueOnce(Object.assign(new Error('read failed'), { status: 500 }))
      .mockResolvedValueOnce(RAW_MAIN);
    renderPage(false);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('HTTP 500');
    // The alert announces the message alone; the retry stays reachable as its
    // sibling, since an alert role is not meant to hold focusable content.
    expect(within(alert).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('md-view')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('SkillPage', () => {
  // Straight to the page's address inside Skills & Tools — `/connect` is only
  // the redirect kept for links the server hands out.
  it('opens Connect your tools at its own address from the integrations section', async () => {
    renderPage(false);
    expect(await screen.findByText('slack')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Connect/ }));
    expect(await screen.findByTestId('navigated-to')).toHaveTextContent(/^\/skills-and-tools\/connect$/);
  });

  it("opens a page of the skill on the Knowledge file page in a new tab, not back on this page, for Open in the platform", async () => {
    const open = vi
      .spyOn(window, 'open')
      .mockImplementation(() => ({ opener: window }) as unknown as Window);
    try {
      renderPage(true);
      await settled();
      expect(paneProps.last?.onOpenInPlatform).toBeTypeOf('function');
      act(() => paneProps.last!.onOpenInPlatform!());
      // The file page's own address on the default branch — the query is what
      // makes the item route show the file route rather than this skill page
      // again, since a new tab carries no router state.
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith(
        `/workspace/${encodeURIComponent(DEFAULT_BRANCH)}/knowledge-base/Skills/newsletter/SKILL.md?as=file`,
        '_blank',
      );
      // And this tab stayed on the skill page.
      expect(screen.queryByTestId('navigated-to')).toBeNull();
      expect(screen.getByRole('heading', { name: 'newsletter' })).toBeInTheDocument();
    } finally {
      open.mockRestore();
    }
  });

  /**
   * The skill page is the platform: a page of the skill gets its tools here,
   * as on its file page, and under the path the file page would record —
   * the knowledge-base path, never the skill-relative tab name.
   */
  it.each([
    ['the Skills/ root', 'Skills/newsletter'],
    ['a plugin', 'Plugins/Engineering/skills/newsletter'],
  ])('answers an HTML page’s tools under its knowledge-base path, for a skill under %s', async (_, path) => {
    apiMock.getSkill.mockResolvedValue({ ...skillDetail, path, files: [`${path}/view.html`] });
    apiMock.getSkillFile.mockResolvedValue('<script>bevel.tools.requireTools()</script>');
    renderPage(false);
    fireEvent.click(await screen.findByRole('tab', { name: /view\.html/ }));
    const page = await screen.findByTestId('html-view');
    expect(page).toHaveAttribute('data-file', 'view.html');
    expect(page).toHaveTextContent(new RegExp(`^${path}/view\\.html$`));
  });

  it('loads the skill and shows its name, needed integrations and files', async () => {
    renderPage(false);

    expect(await screen.findByRole('heading', { name: 'newsletter' })).toBeInTheDocument();
    expect(apiMock.getSkill).toHaveBeenCalledWith('newsletter');

    // Needed integration derived from allowed-tools, with its connection state.
    // Its own load, not the heading's: awaited, or a slow runner sees the
    // heading before the integrations have resolved.
    expect(await screen.findByText('slack')).toBeInTheDocument();
    expect(screen.getByText('Needs your sign-in')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Connect/ })).toBeInTheDocument();

    // The files are TABS now, not a stacked list.
    expect(screen.getByRole('tab', { name: /SKILL\.md/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /sources\.yaml/ })).toBeInTheDocument();

    // SKILL.md renders through the markdown view from its RAW default-branch
    // bytes — frontmatter included, so the renderer's frontmatter panel (not a
    // header paragraph) is what says what the skill is for. The stripped
    // `skill.body` copy must NOT be the source anymore.
    await waitFor(() =>
      expect(screen.getByTestId('md-view').textContent).toContain('Collect the news'),
    );
    expect(screen.getByTestId('md-view').textContent).toContain('name: newsletter');
    // The description is no longer repeated above the pane.
    expect(screen.queryByText('Drafts the Friday newsletter for review.')).toBeNull();
  });

  /**
   * The third page in the comparison. The criterion names the plugin page and
   * this one as the two controls the tool page's title row is measured
   * against, and they agree only because neither wraps its band in a column
   * narrower than the layout's — which is exactly what the tool page did.
   * Asserted here so the day this page grows its own `max-w`, it is this test
   * that says the row it holds is a control no longer.
   */
  it('runs its title row to the shared document column', async () => {
    renderPage(false);
    await screen.findByRole('heading', { name: 'newsletter' });
    expectTitleRowSpansTheDocumentColumn();
  });

  it('keeps the tails of its title: it truncates, with room for its ink', async () => {
    renderPage(false);
    await screen.findByRole('heading', { name: 'newsletter' });
    expectTitleKeepsItsInk(screen.getByTestId(PAGE_HEADER_TESTID));
  });

  it('marks the open tab selected and loads a bundled file on click', async () => {
    renderPage(false);
    const tab = await screen.findByRole('tab', { name: /sources\.yaml/ });

    expect(screen.getByRole('tab', { name: /SKILL\.md/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    fireEvent.click(tab);
    await waitFor(() =>
      expect(apiMock.getSkillFile).toHaveBeenCalledWith('newsletter', 'sources.yaml'),
    );
    expect(await screen.findByText(/topic: AI/)).toBeInTheDocument();
    expect(tab).toHaveAttribute('aria-selected', 'true');
  });

  /**
   * `role="tablist"` promises a screen-reader user that arrows work. Selection
   * alone is not enough: the roving tabindex moves the tab stop, so focus has
   * to move with it or the ring is left on a tab that is no longer selected.
   */
  it('moves selection AND focus with the arrow keys', async () => {
    renderPage(false);
    await settled();
    const skillTab = screen.getByRole('tab', { name: /SKILL\.md/ });
    const sourcesTab = screen.getByRole('tab', { name: /sources\.yaml/ });

    skillTab.focus();
    fireEvent.keyDown(skillTab, { key: 'ArrowRight' });

    expect(sourcesTab).toHaveAttribute('aria-selected', 'true');
    expect(sourcesTab).toHaveFocus();

    fireEvent.keyDown(sourcesTab, { key: 'ArrowLeft' });
    expect(skillTab).toHaveAttribute('aria-selected', 'true');
    expect(skillTab).toHaveFocus();
  });

  it('jumps to the first and last file with Home and End', async () => {
    renderPage(false);
    await settled();
    const skillTab = screen.getByRole('tab', { name: /SKILL\.md/ });
    const sourcesTab = screen.getByRole('tab', { name: /sources\.yaml/ });

    skillTab.focus();
    fireEvent.keyDown(skillTab, { key: 'End' });
    expect(sourcesTab).toHaveAttribute('aria-selected', 'true');
    expect(sourcesTab).toHaveFocus();

    fireEvent.keyDown(sourcesTab, { key: 'Home' });
    expect(skillTab).toHaveAttribute('aria-selected', 'true');
    expect(skillTab).toHaveFocus();
  });

  it('wires each tab to a real panel, labelled by the open tab', async () => {
    renderPage(false);
    const skillTab = await screen.findByRole('tab', { name: /SKILL\.md/ });
    const panel = screen.getByRole('tabpanel');

    // Every tab points at a panel that actually exists…
    for (const tab of screen.getAllByRole('tab')) {
      expect(tab.getAttribute('aria-controls')).toBe(panel.id);
      expect(document.getElementById(tab.getAttribute('aria-controls')!)).not.toBeNull();
    }
    // …and the panel names the tab that is open.
    expect(panel.getAttribute('aria-labelledby')).toBe(skillTab.id);
  });

  /**
   * `aria-labelledby` is a space-separated IDREF list, so an unencoded
   * `notes draft.md` would reference two ids that do not exist and the panel
   * would lose its name. KB paths with spaces are ordinary here.
   */
  it('keeps a filename with a space as one valid IDREF', async () => {
    apiMock.getSkill.mockResolvedValue({
      ...skillDetail,
      files: ['Skills/newsletter/notes draft.md'],
    });
    renderPage(false);

    const tab = await screen.findByRole('tab', { name: /notes draft\.md/ });
    expect(tab.id).toContain('notes%20draft.md');
    expect(tab.id).not.toMatch(/\s/);

    fireEvent.click(tab);

    // One token, and it resolves to this tab.
    const labelledBy = screen.getByRole('tabpanel').getAttribute('aria-labelledby')!;
    expect(labelledBy).not.toMatch(/\s/);
    expect(labelledBy.split(' ')).toHaveLength(1);
    expect(document.getElementById(labelledBy)).toBe(tab);
  });

  it('keeps the panel wired while the editor replaces the reading pane', async () => {
    renderPage(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose changes' }));
    await screen.findByRole('textbox', { name: /Propose changes to SKILL\.md/ });

    // aria-controls must not dangle just because the panel's contents swapped.
    const panel = screen.getByRole('tabpanel');
    expect(screen.getByRole('tab', { name: /SKILL\.md/ })).toHaveAttribute(
      'aria-controls',
      panel.id,
    );
  });

  it('shows the Owner badge to an owner', async () => {
    renderPage(true);
    await screen.findByRole('heading', { name: 'newsletter' });

    expect(screen.getByText('Owner')).toBeInTheDocument();
  });

  it('hides the Owner badge from non-owners', async () => {
    renderPage(false);
    await screen.findByRole('heading', { name: 'newsletter' });

    expect(screen.queryByText('Owner')).toBeNull();
  });

  /**
   * The pill is ownership; the editor-side verbs are write. A writer who is
   * not in the `owner:` grant — an Admin by role — loses the pill and keeps
   * every one of them: the dock, and the verdict on someone else's change.
   */
  it('hides the Owner badge from a writer who is not an owner, and keeps their editor affordances', async () => {
    const writer = libraryValue(false, [foreignCr], [], true);
    accessMock.result = { ...accessMock.result, canWrite: true };
    renderPage(false, [foreignCr], [], makeFakeBus(), undefined, {
      items: writer.items,
      writableSkills: writer.writableSkills,
    });

    expect(
      await screen.findByRole('complementary', { name: 'Change requests for this skill' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.queryByText('Owner')).toBeNull();
  });

  /**
   * One way to change a skill, for everyone. A direct-to-`main` `Edit` used to
   * sit beside Propose; it bypassed review and, on a protected branch, usually
   * ended in an AccessDenied after the user had already navigated away.
   */
  it('offers exactly ONE way to change the file: Propose for a caller who may not write it', async () => {
    renderPage(true);
    // Propose appears once the file's raw text is in hand, so wait for it —
    // asserting Edit's absence before the bar has rendered proves nothing.
    expect(await screen.findByRole('button', { name: 'Propose changes' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  /**
   * …and Edit for a caller who MAY. The old direct-edit escape hatch was cut
   * because it was offered to everyone and ended in AccessDenied for most;
   * gated by the real per-file ACL it is the honest button again. Exactly one
   * of the two shows, never both.
   */
  it('offers Edit instead of Propose when the ACL says the caller may write the file', async () => {
    accessMock.result = {
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    };
    renderPage(true);
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Propose changes' })).toBeNull();
    // Resolved against the file on the DEFAULT branch, kbDirName stripped.
    expect(accessMock.fetchFileAccess).toHaveBeenCalledWith(
      'target-company-state',
      'Skills/newsletter/SKILL.md',
      'file',
    );
  });

  it('Edit opens the editor IN PLACE, and Save writes straight to the default branch', async () => {
    // The page must never bounce a writer to the Knowledge app: the same
    // inline editor the propose flow uses opens over the rendered file, and
    // submitting is a plain default-branch write — no change request.
    accessMock.result = {
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    };
    apiMock.getOrCreateWorkspace.mockResolvedValue({
      workspace: { id: 'target-company-state', kbDirName: 'knowledge-base' },
    });
    apiMock.writeFile.mockResolvedValue(undefined);
    renderPage(true);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const box = await screen.findByRole('textbox', { name: 'Edit SKILL.md' });
    fireEvent.change(box, { target: { value: 'rewritten body' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // The write targets the DEFAULT branch's workspace by name — the branch
    // is the contract, the workspace id merely derives from it.
    await waitFor(() =>
      expect(apiMock.getOrCreateWorkspace).toHaveBeenCalledWith(DEFAULT_BRANCH),
    );
    await waitFor(() =>
      expect(apiMock.writeFile).toHaveBeenCalledWith(
        'target-company-state',
        'knowledge-base/Skills/newsletter/SKILL.md',
        'rewritten body',
      ),
    );
    expect(await screen.findByText(/Saved: the skill now reads with your change/)).toBeInTheDocument();
    // Direct means DIRECT: nothing rode the proposal path.
    expect(apiMock.proposeChange).not.toHaveBeenCalled();
  });

  it('a save whose allowed-tools name unknown platform tools lands, and says so in the status area', async () => {
    accessMock.result = {
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    };
    apiMock.getOrCreateWorkspace.mockResolvedValue({
      workspace: { id: 'target-company-state', kbDirName: 'knowledge-base' },
    });
    apiMock.writeFile.mockResolvedValue({
      warnings: [
        {
          entry: 'hubspot.serch',
          message: '"hubspot.serch" in allowed-tools is not a tool you can use here. Did you mean "hubspot.search"?',
          suggestion: 'hubspot.search',
        },
      ],
    });
    renderPage(true);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const box = await screen.findByRole('textbox', { name: 'Edit SKILL.md' });
    fireEvent.change(box, { target: { value: '---\nallowed-tools: Bash hubspot.serch\n---\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // Never a block: the save still closes the editor and confirms.
    expect(await screen.findByText(/Saved: the skill now reads with your change/)).toBeInTheDocument();
    const status = (await screen.findByText('Some tools this skill lists are not available')).closest('[role="status"]');
    expect(status).not.toBeNull();
    expect(within(status as HTMLElement).getByText(/Did you mean "hubspot.search"/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Edit SKILL.md' })).toBeNull();
  });

  it('warnings the skill already carries show on open, before any save', async () => {
    // A manual retired after the skill was written: nobody saved anything, so
    // the only way the page can know is from the skill it loads.
    apiMock.getSkill.mockResolvedValue({
      ...skillDetail,
      warnings: [{ entry: 'legacy_crm', message: '"legacy_crm" in allowed-tools is not a tool you can use here.' }],
    });
    renderPage(true);

    const status = (await screen.findByText('Some tools this skill lists are not available')).closest('[role="status"]');
    expect(status).not.toBeNull();
    expect(within(status as HTMLElement).getByText(/"legacy_crm" in allowed-tools/)).toBeInTheDocument();
  });

  it('saving a bundled file leaves the loaded warnings in place', async () => {
    // Only a SKILL.md save has an answer about allowed-tools. A bundled file's
    // save answers with none, and taking that for "none" would clear a banner
    // that is about the skill, not about sources.yaml.
    accessMock.result = {
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    };
    apiMock.getOrCreateWorkspace.mockResolvedValue({
      workspace: { id: 'target-company-state', kbDirName: 'knowledge-base' },
    });
    apiMock.writeFile.mockResolvedValue({});
    apiMock.getSkill.mockResolvedValue({
      ...skillDetail,
      warnings: [{ entry: 'legacy_crm', message: '"legacy_crm" in allowed-tools is not a tool you can use here.' }],
    });
    renderPage(true);
    await screen.findByText('Some tools this skill lists are not available');

    fireEvent.click(screen.getByRole('tab', { name: 'sources.yaml' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const box = await screen.findByRole('textbox', { name: 'Edit sources.yaml' });
    fireEvent.change(box, { target: { value: 'watchlist:\n  - topic: robotics\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/Saved: the skill now reads with your change/)).toBeInTheDocument();
    expect(screen.getByText('Some tools this skill lists are not available')).toBeInTheDocument();
  });

  it('arriving with startEditing in router state opens the editor without a click', async () => {
    // The creation hand-off: NewSkillPanel navigates here with the flag, so
    // the person who just made an empty skill lands with the cursor in it.
    accessMock.result = {
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    };
    renderPage(true, [], [], makeFakeBus(), { startEditing: true });
    expect(await screen.findByRole('textbox', { name: 'Edit SKILL.md' })).toBeInTheDocument();
  });

  it('shows NO action while the write verdict is still unresolved', async () => {
    // A lookup that never answers models "in flight": an Edit shown on a
    // guess could open the wrong editor mode — a writer's text must never
    // ride the proposal path. The bar simply carries nothing until the ACL
    // answers.
    accessMock.fetchFileAccess.mockImplementation(() => new Promise(() => {}));
    try {
      renderPage(true);
      await screen.findByRole('heading', { name: 'newsletter' });
      expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Propose changes' })).toBeNull();
    } finally {
      accessMock.fetchFileAccess.mockImplementation(async () => accessMock.result);
    }
  });

  /**
   * Creation navigates before the first detail read settles. The route already
   * carries enough identity to paint the skill page, so that interval must not
   * be a blank column with a loading word floating in it.
   */
  it('renders the new skill shell immediately while its first load is pending', async () => {
    let resolveSkill!: (skill: typeof skillDetail) => void;
    const pendingSkill = new Promise<typeof skillDetail>((resolve) => {
      resolveSkill = resolve;
    });
    apiMock.getSkill.mockReturnValueOnce(pendingSkill);
    accessMock.result = {
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    };
    renderPage(true, [], [], makeFakeBus(), { startEditing: true });

    const heading = await screen.findByRole('heading', { name: 'newsletter' });
    const skillTab = screen.getByRole('tab', { name: 'SKILL.md' });
    const panel = screen.getByRole('tabpanel');
    expect(skillTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('file-pane-card')).toBeInTheDocument();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(panel).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: /Everything/ })).toBeInTheDocument();

    await act(async () => {
      resolveSkill(skillDetail);
      await pendingSkill;
    });
    expect(await screen.findByRole('textbox', { name: 'Edit SKILL.md' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'newsletter' })).toBe(heading);
    expect(screen.getByRole('tab', { name: 'SKILL.md' })).toBe(skillTab);
    expect(screen.getByRole('tabpanel')).toBe(panel);
    expect(panel).not.toHaveAttribute('aria-busy');
  });

  it('says so plainly when the skill cannot be loaded', async () => {
    apiMock.getSkill.mockRejectedValueOnce(new Error('nope'));
    renderPage(false);

    expect(
      await screen.findByText(/doesn't exist, or you don't have access to it/),
    ).toBeInTheDocument();
  });

  /**
   * The name can be PROVISIONAL. A URL the catalog hasn't answered for is
   * resolved by reading the folder name, which is the skill's id only when no
   * frontmatter declares one — so a failed fetch under a loading catalog is
   * not evidence the skill is missing, just that we asked with the wrong name.
   * PluginPage already refuses to decide this early; this is the same call.
   */
  describe('a PROVISIONAL name — one the route guessed from the URL', () => {
    // The route reads the folder name when the catalog can't resolve a URL,
    // and that is the id only when no frontmatter declares one. So a failed
    // lookup may just mean we asked with the wrong name.
    const early = { loading: true, items: [] };
    const failed = { loading: false, error: "Couldn't load the catalog.", items: [] };

    it.each([
      ['still loading', early],
      // `loading: false` also describes a catalog that FAILED — "we couldn't
      // ask" is not "there is no such skill", so absence stays unconcluded and
      // a valid declared-id skill never turns into a permanent error page.
      ['failed to load', failed],
    ])('holds the "doesn\'t exist" verdict while the catalog %s', async (_label, lib) => {
      apiMock.getSkill.mockRejectedValueOnce(new Error('nope'));
      renderPage(false, [], [], makeFakeBus(), undefined, lib, { provisional: true });

      await waitFor(() => expect(apiMock.getSkill).toHaveBeenCalled());
      expect(
        screen.queryByText(/doesn't exist, or you don't have access to it/),
      ).not.toBeInTheDocument();
      // …and says so as a LOADING state, not a blank page: an empty render
      // would satisfy the assertion above while telling the reader nothing.
      expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'true');
    });

    it('does conclude absence once the catalog has answered', async () => {
      apiMock.getSkill.mockRejectedValueOnce(new Error('nope'));
      renderPage(false, [], [], makeFakeBus(), undefined, { loading: false, error: null }, {
        provisional: true,
      });

      expect(
        await screen.findByText(/doesn't exist, or you don't have access to it/),
      ).toBeInTheDocument();
    });

    it('never holds it for a name the catalog confirmed', async () => {
      // A confirmed name's detail error is real — report it immediately, even
      // mid-refresh. Suppressing it would hide a genuine access failure.
      apiMock.getSkill.mockRejectedValueOnce(new Error('nope'));
      renderPage(false, [], [], makeFakeBus(), undefined, early);

      expect(
        await screen.findByText(/doesn't exist, or you don't have access to it/),
      ).toBeInTheDocument();
    });
  });
});

describe('SkillPage: proposing a change', () => {
  it('seeds the editor from the RAW file, so frontmatter survives a proposal', async () => {
    renderPage(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose changes' }));

    const box = await screen.findByRole('textbox', { name: /Propose changes to SKILL\.md/ });
    // Not `skill.body` — that has had the frontmatter parsed off, and the
    // editor's text is written back as the WHOLE file.
    await waitFor(() => expect(box).toHaveValue(RAW_MAIN));
    expect((box as HTMLTextAreaElement).value).toContain('allowed-tools:');
    // The reassurance sits where the fear is.
    expect(screen.getByText(/Nothing changes until .* approves it/)).toBeInTheDocument();
  });

  it('sends the whole new text', async () => {
    renderPage(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose changes' }));
    const box = await screen.findByRole('textbox', { name: /Propose changes to SKILL\.md/ });
    await waitFor(() => expect(box).toHaveValue(RAW_MAIN));

    const next = RAW_MAIN.replace('draft the letter', 'rewrite the letter');
    fireEvent.change(box, { target: { value: next } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose changes' }));

    await waitFor(() => expect(apiMock.proposeChange).toHaveBeenCalled());
    expect(apiMock.proposeChange.mock.calls[0][0]).toMatchObject({
      skillName: 'newsletter',
      repoRelativePath: 'Skills/newsletter/SKILL.md',
      content: next,
    });
  });

  it("writes back in the file's own line endings", async () => {
    const crlfMain = RAW_MAIN.replace(/\n/g, '\r\n');
    serverMock.fileOnBranch.mockImplementation((branch: string) =>
      Promise.resolve(branch.startsWith('suggestions/') ? RAW_BRANCH : crlfMain),
    );
    renderPage(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose changes' }));
    const box = await screen.findByRole('textbox', { name: /Propose changes to SKILL\.md/ });
    await waitFor(() => expect((box as HTMLTextAreaElement).value.length).toBeGreaterThan(10));

    // What a real textarea hands back: LF, whatever went in.
    fireEvent.change(box, {
      target: { value: RAW_MAIN.replace('draft the letter', 'ship the letter') },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Propose changes' }));

    await waitFor(() => expect(apiMock.proposeChange).toHaveBeenCalled());
    const sent: string = apiMock.proposeChange.mock.calls[0][0].content;
    // Restored to CRLF, so only the edited line differs on disk.
    expect(sent).toContain('\r\n');
    expect(sent).toBe(crlfMain.replace('draft the letter', 'ship the letter'));
  });

  /**
   * A trailing newline is an edit. The guard used to `.trim()` both sides and
   * answered "Nothing changed yet" to anyone who added one.
   */
  it('treats a whitespace-only edit at the file edges as a real change', async () => {
    renderPage(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose changes' }));
    const box = await screen.findByRole('textbox', { name: /Propose changes to SKILL\.md/ });
    await waitFor(() => expect(box).toHaveValue(RAW_MAIN));

    fireEvent.change(box, { target: { value: `${RAW_MAIN}\n` } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose changes' }));

    await waitFor(() => expect(apiMock.proposeChange).toHaveBeenCalled());
    expect(apiMock.proposeChange.mock.calls[0][0].content).toBe(`${RAW_MAIN}\n`);
  });

  /**
   * The other half of the same guard: a CRLF file read back through a textarea
   * comes out LF, so an exact `===` would call an untouched file "changed" and
   * open a change request with no diff in it.
   */
  it('still refuses an untouched CRLF file, which the textarea hands back as LF', async () => {
    const crlfMain = RAW_MAIN.replace(/\n/g, '\r\n');
    serverMock.fileOnBranch.mockImplementation((branch: string) =>
      Promise.resolve(branch.startsWith('suggestions/') ? RAW_BRANCH : crlfMain),
    );
    renderPage(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose changes' }));
    const box = await screen.findByRole('textbox', { name: /Propose changes to SKILL\.md/ });
    await waitFor(() => expect((box as HTMLTextAreaElement).value.length).toBeGreaterThan(10));

    // Exactly what a real textarea yields for untouched CRLF content.
    fireEvent.change(box, { target: { value: RAW_MAIN } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose changes' }));

    expect(await screen.findByText(/Nothing changed yet/)).toBeInTheDocument();
    expect(apiMock.proposeChange).not.toHaveBeenCalled();
  });

  it('refuses to send an unedited file', async () => {
    renderPage(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose changes' }));
    const box = await screen.findByRole('textbox', { name: /Propose changes to SKILL\.md/ });
    await waitFor(() => expect(box).toHaveValue(RAW_MAIN));
    fireEvent.click(screen.getByRole('button', { name: 'Propose changes' }));

    expect(await screen.findByText(/Nothing changed yet/)).toBeInTheDocument();
    expect(apiMock.proposeChange).not.toHaveBeenCalled();
  });
});

describe('SkillPage: deciding on a change', () => {
  // Approve binds the file on screen, so it asks that file's own write grant.
  beforeEach(() => {
    accessMock.result = { ...accessMock.result, canWrite: true };
  });

  /**
   * A file restricted below the skill folder: the skill's writer may not
   * approve it, so the box offers no Approve that the gate would refuse.
   * Decline stays: it answers for the whole request, as before.
   */
  it('offers no Approve on a file the viewer may not write, even to a writer of the skill', async () => {
    accessMock.result = { ...accessMock.result, canWrite: false };
    renderPage(true, [foreignCr]);

    expect(await screen.findByRole('button', { name: 'Decline' })).toBeInTheDocument();
    await waitFor(() => expect(accessMock.fetchFileAccess).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(apiMock.approvePrFile).not.toHaveBeenCalled();
  });

  it("shows a non-owner the change box without a verdict, and names who decides", async () => {
    renderPage(false, [foreignCr]);

    expect(await screen.findByText(/proposed a change/)).toBeInTheDocument();
    expect(screen.getByText('Pending approval')).toBeInTheDocument();
    expect(screen.getByText(/Waiting on/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
  });

  /**
   * Selected by ROLE, not by test id: the dock's `aria-label` only reaches
   * assistive tech because the element is an `<aside>`. On a bare div the name
   * is dropped, and this query is what would notice.
   */
  it('exposes the change-request dock as a named landmark', async () => {
    renderPage(true, [foreignCr]);

    expect(
      await screen.findByRole('complementary', { name: 'Change requests for this skill' }),
    ).toBeInTheDocument();
  });

  /**
   * `author.login` is the shared service account, and arrives as an opaque
   * `user-<hash>`. When the app user can't be resolved the surface must say so
   * neutrally rather than print the id as if it were a person.
   */
  it('never shows the service-account login as the author', async () => {
    const anonymous = { ...foreignCr, appAuthor: undefined } as unknown as PullRequestSummary;
    renderPage(true, [anonymous]);

    // Named in two places for an owner — the change box and the dock — so
    // assert on all of them rather than a single node.
    expect((await screen.findAllByText('Someone')).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('bevel-bot');
    expect(document.body.textContent).not.toContain('user-');
  });

  /**
   * Approving RECORDS an approval, then merges.
   *
   * The merge gate requires a non-stale approval from an eligible approver for
   * every markdown file that has owners — which is every SKILL.md governed by a
   * plugin's `access.md`, i.e. exactly what this page exists for. Going straight
   * to the merge is refused with "Waiting on approval for …", so a page that
   * only merged had an Approve button that could not approve anything.
   */
  it('records the approval before merging', async () => {
    renderPage(true, [foreignCr]);

    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(screen.getByText('You can decide this.')).toBeInTheDocument();

    fireEvent.click(approve);

    await waitFor(() =>
      expect(apiMock.approvePrFile).toHaveBeenCalledWith(7, 'Skills/newsletter/SKILL.md'),
    );
    await waitFor(() => expect(apiMock.mergePullRequest).toHaveBeenCalledWith(7));
    // Fresh detail, because an approval pins to the current head: approving off
    // a cached one records consent to a revision nobody read.
    expect(apiMock.fetchPrDetail).toHaveBeenCalledWith(7, { fresh: true });
  });

  /**
   * A file the gate ignores (no eligible approvers) must not be approved on the
   * way past — that would be a 403 for every caller and, worse, would read as
   * consent to a file this UI never showed anyone.
   */
  it('skips files the merge gate does not care about', async () => {
    apiMock.fetchPrDetail.mockResolvedValue({
      number: 7,
      state: 'open',
      approvals: [
        {
          path: 'Skills/newsletter/SKILL.md',
          isApproved: false,
          approvedBy: [],
          eligibleApprovers: { roles: ['Newsroom'], users: [] },
          inMergeGate: true,
        },
        {
          path: 'Skills/newsletter/sources.yaml',
          isApproved: false,
          approvedBy: [],
          eligibleApprovers: { roles: [], users: [] },
          inMergeGate: false,
        },
      ],
    });
    renderPage(true, [foreignCr]);

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(apiMock.mergePullRequest).toHaveBeenCalledWith(7));
    expect(apiMock.approvePrFile).toHaveBeenCalledTimes(1);
    expect(apiMock.approvePrFile).toHaveBeenCalledWith(7, 'Skills/newsletter/SKILL.md');
  });

  /**
   * The POST acks 202 and the merge runs afterwards. Reporting success there is
   * a claim about something that has not happened — and when the merge then
   * fails, the page has already said it worked.
   */
  it('does not claim success on the 202 ack alone', async () => {
    renderPage(true, [foreignCr]);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(apiMock.mergePullRequest).toHaveBeenCalledWith(7));
    // The merge is away but no outcome has landed: still working, no verdict.
    expect(await screen.findByText('Applying the change…')).toBeInTheDocument();
    expect(screen.queryByText(/the skill now reads with that change/)).toBeNull();
  });

  it('reports success only once the merge event lands', async () => {
    const bus = makeFakeBus();
    renderPage(true, [foreignCr], [], bus);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(apiMock.mergePullRequest).toHaveBeenCalledWith(7));

    act(() => bus.emit({ kind: 'change-request-merged', number: 7, id: 1, ts: '' }));

    expect(await screen.findByText(/the skill now reads with that change/)).toBeInTheDocument();
  });

  /**
   * "The skill now reads with that change" has to be TRUE of what is on screen.
   *
   * The reading pane renders the RAW default-branch file, keyed by a revision
   * the apply bumps — so a merge that changed the file on the server must
   * re-read it, or the pane keeps rendering the text from before the merge
   * directly under a message saying it had changed.
   */
  it('re-reads the skill so the pane shows the merged text', async () => {
    const bus = makeFakeBus();
    renderPage(true, [foreignCr], [], bus);
    expect((await screen.findByTestId('md-view')).textContent).toContain('draft the letter');

    // What the default branch returns once the change request has landed.
    serverMock.fileOnBranch.mockImplementation(() => Promise.resolve(RAW_BRANCH));

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(apiMock.mergePullRequest).toHaveBeenCalledWith(7));
    act(() => bus.emit({ kind: 'change-request-merged', number: 7, id: 1, ts: '' }));

    await waitFor(() =>
      expect(screen.getByTestId('md-view').textContent).toContain('ship the letter'),
    );
  });

  /**
   * `closed` is not `merged`. Someone declining the change request in another
   * tab while this apply is in flight takes it out of `open` — and a poll that
   * only asked "has it left open?" reported that as a successful apply.
   */
  it('does not report a closed change request as applied', async () => {
    vi.useFakeTimers();
    try {
      const bus = makeFakeBus();
      renderPage(true, [foreignCr], [], bus);
      // `findBy*` needs real timers to settle the initial load.
      await vi.waitFor(() => screen.getByRole('button', { name: 'Approve' }));
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      await vi.waitFor(() => expect(apiMock.mergePullRequest).toHaveBeenCalledWith(7));

      // No bus event — someone closed it instead, and only the poll can see that.
      apiMock.fetchPrDetail.mockResolvedValue({ number: 7, state: 'closed', approvals: [] });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });

      expect(screen.queryByText(/the skill now reads with that change/)).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent(
        'This change request was closed before it could be applied.',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks the box blocked when the merge comes back conflicted', async () => {
    const bus = makeFakeBus();
    renderPage(true, [foreignCr], [], bus);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(apiMock.mergePullRequest).toHaveBeenCalledWith(7));

    // Conflicts arrive HERE, never as a rejection of the call above.
    act(() =>
      bus.emit({
        kind: 'change-request-merge-failed',
        number: 7,
        forUserId: 'u1',
        reason: 'This draft conflicts with the target and needs resolving first.',
        conflicts: true,
        id: 2,
        ts: '',
      }),
    );

    expect(
      await screen.findByText(/these lines changed after this was written/),
    ).toBeInTheDocument();
    // A change that cannot land must not keep offering the button that fails.
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    // The way out is handed over ready to paste: the exact agent prompt,
    // request number and branches filled in, with a Copy button beside it.
    expect(screen.getByText(/ask your agent to resolve it/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Change request #7 can no longer be applied[\s\S]*`suggestions\/olga\/newsletter`/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });

  /**
   * A gate refusal is not a conflict. "Waiting on approval for X from Design"
   * names something that can change under the reader, so the button stays and
   * the server's sentence is shown verbatim — paraphrasing it to "couldn't
   * approve" would strip the only part the owner can act on.
   */
  it('shows a gate refusal verbatim and keeps Approve available', async () => {
    const bus = makeFakeBus();
    renderPage(true, [foreignCr], [], bus);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(apiMock.mergePullRequest).toHaveBeenCalledWith(7));

    act(() =>
      bus.emit({
        kind: 'change-request-merge-failed',
        number: 7,
        forUserId: 'u1',
        reason: 'Waiting on approval for Skills/newsletter/sources.yaml from Design.',
        conflicts: false,
        id: 3,
        ts: '',
      }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Waiting on approval for Skills/newsletter/sources.yaml from Design.',
    );
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });

  /**
   * The empty string is not a stand-in for "hasn't loaded". Diffing `''`
   * against the branch copy marks every line as a change and paints the whole
   * file as rewritten — right beside an Approve button.
   */
  it('never renders a whole-file change while a side is still loading', async () => {
    // The deferred is built BEFORE the render, not captured as a side effect of
    // the mock being called: capturing it there races the component, and
    // releasing a resolver that was never reassigned hangs the wait below.
    let releaseMain!: (v: string) => void;
    const mainPending = new Promise<string>((res) => {
      releaseMain = res;
    });
    serverMock.fileOnBranch.mockImplementation((branch: string) =>
      branch.startsWith('suggestions/') ? Promise.resolve(RAW_BRANCH) : mainPending,
    );

    renderPage(true, [foreignCr]);
    await screen.findByText(/proposed a change/);

    // Branch side in, main side still pending: no diff may be asserted yet.
    expect(screen.getByText('Loading the change…')).toBeInTheDocument();
    expect(document.querySelectorAll('ins')).toHaveLength(0);
    expect(document.querySelectorAll('del')).toHaveLength(0);

    releaseMain(RAW_MAIN);
    // Both sides in: exactly the one line that actually differs.
    await waitFor(() => expect(document.querySelectorAll('ins')).toHaveLength(1));
    expect(document.querySelectorAll('del')).toHaveLength(1);
  });

  /**
   * Someone landed the same edit first, so this file already reads as proposed.
   * On this page Decline cancels the whole change request, and Approve consents
   * to this file's change and applies the request once no other file waits, so
   * neither may be offered from a panel with nothing to show.
   */
  it('withholds both verdicts when the file already reads as proposed', async () => {
    // Branch copy identical to main ⇒ the hook reports an overtaken proposal.
    serverMock.fileOnBranch.mockImplementation(() => Promise.resolve(RAW_MAIN));
    renderPage(true, [foreignCr]);

    expect(await screen.findByText('Already up to date')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    // The route to the rest of the change request stays.
    expect(screen.getByRole('button', { name: 'Read the whole change' })).toBeInTheDocument();
  });

  /**
   * `touchedNodePaths` is "Empty if not yet computed". In that window every
   * path-derived check collapses together — resolving the caller's own
   * request by BRANCH is what keeps a proposal-on-top-of-a-proposal
   * INCREMENTAL: the editor seeds from the file as already proposed, and
   * submitting reuses the existing request instead of opening a second one
   * against the same branch.
   */
  it("continues the caller's own request before its touched paths are computed", async () => {
    const uncomputed = {
      ...foreignCr,
      appAuthor: { name: 'Razvan' },
      branch: 'suggestions/razvan/newsletter',
      touchedNodePaths: [],
    } as unknown as PullRequestSummary;

    // A reader of the file: the propose path, not Edit.
    accessMock.result = { ...accessMock.result, canWrite: false };
    renderPage(false, [uncomputed], [uncomputed.number]);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose changes' }));

    // The editor's base is the file AS PROPOSED on the caller's branch —
    // 'ship the letter' — not the default branch's 'draft the letter'.
    const textarea = await screen.findByRole('textbox', {
      name: /Propose changes to SKILL\.md/,
    });
    await waitFor(() => expect(textarea).toHaveValue(RAW_BRANCH));

    fireEvent.change(textarea, { target: { value: RAW_BRANCH + '\nAnd a PS.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose changes' }));

    // Same request, extended — NOT a second one against the same branch.
    await waitFor(() =>
      expect(apiMock.proposeChange).toHaveBeenCalledWith(
        expect.objectContaining({
          existingCr: expect.objectContaining({ number: 7 }),
          content: RAW_BRANCH + '\nAnd a PS.',
        }),
      ),
    );
  });

  it('offers the author Withdraw AND the way to keep editing their proposal', async () => {
    accessMock.result = { ...accessMock.result, canWrite: false };
    renderPage(false, [foreignCr], [7]);

    const withdraw = await screen.findByRole('button', { name: 'Withdraw' });
    // Proposing again stays available — it continues the open request
    // (seeded from the branch), it does not fork it. Async: the button waits
    // on the default-branch raw arriving, one fetch behind the box.
    expect(await screen.findByRole('button', { name: 'Propose changes' })).toBeInTheDocument();

    fireEvent.click(withdraw);
    await waitFor(() => expect(apiMock.cancelPullRequest).toHaveBeenCalledWith(7));
  });

  /**
   * A skill is a file in the repository, and this page is the ONLY surface it
   * has: the shell routes every default-branch `Plugins/` URL here
   * (`isLibraryLocation`) and the Knowledge tree does not list `Plugins/` at
   * all, so a Version history button missing here means the git log for every
   * skill in the deployment is unreachable — the audit trail the product is
   * sold on, available for Knowledge pages and for nothing else. The button
   * is the clock-arrow beside Edit in the file bar, the same placement the
   * Knowledge pane uses.
   */
  describe('version history', () => {
    it('opens the log for the file on screen, at its workspace path', async () => {
      renderPage(false);

      fireEvent.click(await screen.findByRole('button', { name: 'Version history' }));

      // The path the panel asks git about is the workspace-relative one the
      // Knowledge viewer would hand it — kbDirName included. Getting this
      // wrong asks about a file that does not exist and reports an empty
      // history for one that does.
      expect(
        await screen.findByText('Timeline: knowledge-base/Skills/newsletter/SKILL.md'),
      ).toBeInTheDocument();
      expect(screen.getByText('Version history: SKILL.md')).toBeInTheDocument();

      // And there is a way back, because history is not in the URL.
      fireEvent.click(screen.getByRole('button', { name: 'Back to the file' }));
      expect(await screen.findByTestId('md-view')).toBeInTheDocument();
      // The activated Back button unmounts with history. Hand keyboard focus
      // to the replacement clock instead of letting it fall to the document.
      expect(screen.getByRole('button', { name: 'Version history' })).toHaveFocus();
    });

    /**
     * The file bar leaves with the file, and the clock with it; the history
     * view draws the same clock pressed beside its Back link, so the control
     * that opened the view is still on screen and is the other way back.
     */
    it('keeps a pressed clock on screen while the log is open, and it closes the log', async () => {
      renderPage(false);

      fireEvent.click(await screen.findByRole('button', { name: 'Version history' }));
      await screen.findByText(/^Timeline:/);

      const pressed = screen.getByRole('button', { name: 'Version history' });
      expect(pressed).toHaveAttribute('aria-pressed', 'true');
      // The bar's clock unmounted with the bar; a keyboard user's focus lands
      // on the pressed clock, not on `document`.
      expect(document.activeElement).toBe(pressed);

      fireEvent.click(pressed);
      expect(screen.queryByText(/^Timeline:/)).toBeNull();
      expect(await screen.findByTestId('md-view')).toBeInTheDocument();
      const paneClock = screen.getByRole('button', { name: 'Version history' });
      expect(paneClock).not.toHaveAttribute('aria-pressed', 'true');
      // And back again: the pressed clock unmounted with the log.
      expect(document.activeElement).toBe(paneClock);
    });

    it('does not follow you to another file of the skill', async () => {
      renderPage(false);

      fireEvent.click(await screen.findByRole('button', { name: 'Version history' }));
      await screen.findByText('Timeline: knowledge-base/Skills/newsletter/SKILL.md');

      // A tab switch is a switch of file, and history is a lens on ONE file.
      // Carrying it across would show the previous file's log under the new
      // file's heading.
      fireEvent.click(screen.getByRole('tab', { name: 'sources.yaml' }));
      expect(screen.queryByText(/^Timeline:/)).toBeNull();

      // And it does not come BACK on the way home. Keying the open flag to
      // the file it was opened for is not enough on its own: returning to
      // that tab then reopens a log nobody asked for a second time, which is
      // how you land on history when you meant to read the file.
      fireEvent.click(screen.getByRole('tab', { name: 'SKILL.md' }));
      expect(screen.queryByText(/^Timeline:/)).toBeNull();
      expect(await screen.findByTestId('md-view')).toBeInTheDocument();
    });

    /**
     * `SkillFileEditor` holds the draft in its own state, so swapping it out
     * for the history panel throws away whatever was typed, with no warning
     * and no way back. The menu is withdrawn for exactly as long as that is
     * true.
     */
    it('is withdrawn while the editor is open, so a draft cannot be discarded', async () => {
      accessMock.result = {
        canWrite: true,
        eligible: { roles: [], users: [] },
        owners: { roles: [], users: [] },
      };
      renderPage(true);

      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      await screen.findByRole('textbox', { name: /Edit SKILL\.md/ });
      expect(screen.queryByRole('button', { name: 'Version history' })).toBeNull();

      // It comes back the moment the draft is gone.
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByRole('button', { name: 'Version history' })).toBeInTheDocument();
    });

    /**
     * `availability` is re-derived from a POLLED status call, so one failed
     * poll flips it to `error` and the next good one flips it back. If the
     * open flag survived that, the log would reappear over the file minutes
     * after the reader had gone back to reading.
     */
    it('closes for good when git stops answering mid-read', async () => {
      const bus = makeFakeBus();
      const { rerender } = renderPage(false, [], [], bus);
      fireEvent.click(await screen.findByRole('button', { name: 'Version history' }));
      await screen.findByText(/^Timeline:/);

      // A poll fails: the log goes away, and so does its trigger.
      rerender(harness(bus, { ...git, availability: 'error' } as GitContextValue));
      expect(screen.queryByText(/^Timeline:/)).toBeNull();

      // The next poll succeeds. The file is still what is on screen.
      rerender(harness(bus, git));
      expect(await screen.findByTestId('md-view')).toBeInTheDocument();
      expect(screen.queryByText(/^Timeline:/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Version history' })).toBeInTheDocument();
    });

    it('has no trigger at all when git cannot answer', async () => {
      renderPage(false, [], [], makeFakeBus(), undefined, undefined, undefined, {
        ...git,
        availability: 'loading',
      } as GitContextValue);

      // No log means no button — a clock that opens onto nothing is worse
      // than none.
      expect(await screen.findByRole('heading', { name: 'newsletter' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Version history' })).toBeNull();
    });
  });
});

/**
 * Links and images in the rendered file. The view is stubbed above, so its
 * probes stand in for a click on a link and for the pipeline's `<img>`; what
 * is under test is what the PAGE hands the view.
 */
describe('SkillPage: links and images in the file', () => {
  const SOME_FILE_URL = `/workspace/${encodeURIComponent(DEFAULT_BRANCH)}/knowledge-base/Skills/newsletter/Some%20File.md`;

  it('opens a link to another file in a new tab, as the file it names, on the default branch', async () => {
    // Decoded: the page used to resolve the href undecoded, so a link written
    // `Some File.md` opened `Some%20File.md`, a file that is not there. And a
    // NEW TAB: a link inside a file never navigates away from it. The git
    // status names another branch, so the default branch is the page's doing.
    const open = vi
      .spyOn(window, 'open')
      .mockImplementation(() => ({ opener: window }) as unknown as Window);
    try {
      renderPage(false, [], [], makeFakeBus(), undefined, undefined, undefined, {
        ...git,
        status: { ...git.status!, branch: 'alice/draft' },
      });
      await settled();
      fireEvent.click(screen.getByRole('button', { name: 'link-probe' }));
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith(SOME_FILE_URL, '_blank');
      expect(screen.queryByTestId('navigated-to')).toBeNull();
      expect(screen.getByRole('heading', { name: 'newsletter' })).toBeInTheDocument();
    } finally {
      open.mockRestore();
    }
  });

  it("hands the view each link's target: another file a new tab, this file's section this tab", async () => {
    renderPage(false);
    await settled();
    // The same answer the click follows, so the anchor's href, target and rel
    // agree with it (a middle-click goes where the click goes).
    expect(JSON.parse(screen.getByTestId('link-target-probe').textContent ?? 'null')).toEqual({
      href: SOME_FILE_URL,
      newTab: true,
    });
    expect(JSON.parse(screen.getByTestId('section-target-probe').textContent ?? 'null')).toEqual({
      href: '/skills-and-tools/skills/newsletter#steps',
      newTab: false,
    });
  });

  it('follows a link to a section of the file on screen by scrolling to its heading, in this tab', async () => {
    const open = vi.spyOn(window, 'open');
    // The page's address has no heading scroll of its own, so the click is
    // what scrolls: the heading the fragment names comes into view, and the
    // page neither opens a tab nor navigates.
    const original = Element.prototype.scrollIntoView;
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    try {
      renderPage(false);
      await settled();
      fireEvent.click(screen.getByRole('button', { name: 'section-probe' }));
      expect(scrolled).toEqual(['steps']);
      expect(open).not.toHaveBeenCalled();
      expect(screen.queryByTestId('navigated-to')).toBeNull();
      expect(screen.getByRole('heading', { name: 'newsletter' })).toBeInTheDocument();
    } finally {
      open.mockRestore();
      Element.prototype.scrollIntoView = original;
    }
  });

  it("follows an id-link to this skill's own heading by scrolling the pane, in this tab", async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => ({ opener: window }) as unknown as Window);
    const original = Element.prototype.scrollIntoView;
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    try {
      renderPage(false);
      await settled();
      // The anchor's own answer agrees: a section of this page, not a new tab.
      await waitFor(() =>
        expect(JSON.parse(screen.getByTestId('self-id-target-probe').textContent ?? 'null')).toEqual({
          href: '/skills-and-tools/skills/newsletter#steps',
          newTab: false,
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'self-id-probe' }));
      expect(scrolled).toEqual(['steps']);
      expect(open).not.toHaveBeenCalled();
      expect(screen.queryByTestId('navigated-to')).toBeNull();
      // Another node is still a new tab.
      fireEvent.click(screen.getByRole('button', { name: 'other-id-probe' }));
      expect(open).toHaveBeenCalledWith(`/workspace/${encodeURIComponent(DEFAULT_BRANCH)}/plan-node#goal`, '_blank');
      expect(screen.getByRole('heading', { name: 'newsletter' })).toBeInTheDocument();
    } finally {
      open.mockRestore();
      Element.prototype.scrollIntoView = original;
    }
  });

  // The pane renders the default branch's file whatever is checked out, so
  // an id in it names a node there: with a draft checked out, the click and
  // the anchor both open the default branch's node, not the draft's.
  it("opens another node on the default branch, where the file was read, while a draft is checked out", async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => ({ opener: window }) as unknown as Window);
    try {
      renderPage(false, [], [], makeFakeBus(), undefined, undefined, undefined, {
        ...git,
        status: { ...git.status!, branch: 'alice/draft' },
      });
      await settled();
      fireEvent.click(screen.getByRole('button', { name: 'other-id-probe' }));
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith(`/workspace/${encodeURIComponent(DEFAULT_BRANCH)}/plan-node#goal`, '_blank');
      expect(JSON.parse(screen.getByTestId('other-id-target-probe').textContent ?? 'null')).toEqual({
        href: `/workspace/${encodeURIComponent(DEFAULT_BRANCH)}/plan-node#goal`,
        newTab: true,
      });
      expect(screen.queryByTestId('navigated-to')).toBeNull();
    } finally {
      open.mockRestore();
    }
  });

  // A section link's own address — where a middle-click or a modified click
  // on it goes — is this page plus the heading. Arriving there scrolls to it,
  // so the new tab lands where the plain click does.
  it('scrolls to the heading its address names when it arrives with a fragment', async () => {
    const original = Element.prototype.scrollIntoView;
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    try {
      libraryMock.value = libraryValue(false, [], []);
      render(harness(makeFakeBus(), git, undefined, undefined, workspace, '#steps'));
      await settled();
      await waitFor(() => expect(scrolled).toContain('steps'));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("names the file's real home for an HTML page's links: its workspace path, on the default branch", async () => {
    renderPage(false, [], [], makeFakeBus(), undefined, undefined, undefined, {
      ...git,
      status: { ...git.status!, branch: 'alice/draft' },
    });
    await settled();
    expect(paneProps.last?.linkHome).toEqual({
      path: 'knowledge-base/Skills/newsletter/SKILL.md',
      branch: DEFAULT_BRANCH,
    });
  });

  it("serves a relative image from the default branch's workspace, under the skill folder", async () => {
    renderPage(false);
    await settled();
    expect(JSON.parse(screen.getByTestId('image-probe').textContent ?? 'null')).toEqual({
      src: `/api/workspace/${encodeURIComponent(DEFAULT_BRANCH)}/file/raw?path=knowledge-base%2FSkills%2Fnewsletter%2Fassets%2Fshot.png`,
      path: 'knowledge-base/Skills/newsletter/assets/shot.png',
    });
  });

  it('hands the view no resolver before the workspace has named its KB dir', async () => {
    renderPage(false, [], [], makeFakeBus(), undefined, undefined, undefined, git, {
      workspaceId: 'target-company-state',
      kbDirName: null,
    } as unknown as WorkspaceContextValue);
    await settled();
    expect(screen.getByTestId('image-probe').textContent).toBe('"no-resolver"');
  });
});

/**
 * Share manages the SKILL's folder: the real Manage-access dialog (not a stub
 * — the grant it sends is the point), pinned to the default branch, on the
 * folder the skill lives in whether or not a plugin holds it.
 */
describe('SkillPage: Share', () => {
  const MAIN = encodeURIComponent(DEFAULT_BRANCH);
  /** Enough of the resolver's answer for the dialog to render and to grant. */
  const FOLDER_VIEW = {
    canRead: true,
    canWrite: true,
    canDownload: false,
    canOwner: false,
    eligible: { roles: [], users: [] },
    readers: { restricted: true, roles: [], users: [] },
    owners: { roles: [], users: [] },
    downloaders: { roles: [], users: [] },
    sources: {},
  };

  beforeEach(() => {
    accessMock.result = FOLDER_VIEW as typeof accessMock.result;
    accessMock.fetchFileAccess.mockClear();
    accessMock.grantAccess.mockReset().mockResolvedValue(FOLDER_VIEW);
    accessMock.suggestPrincipals.mockReset().mockResolvedValue({
      roles: [],
      groups: ['GTM Team'],
      people: [],
      peopleWithheld: false,
    });
    apiMock.listSkillAccessRequests.mockReset().mockResolvedValue([]);
  });

  it('a standalone skill offers Share, and it opens Manage access on the skill folder', async () => {
    renderPage(false);
    await settled();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    expect(await screen.findByRole('dialog', { name: 'Manage access' })).toBeInTheDocument();
    await waitFor(() =>
      expect(accessMock.fetchFileAccess).toHaveBeenCalledWith(MAIN, 'Skills/newsletter', 'folder'),
    );
  });

  it("a plugin-bundled skill offers Share on ITS folder, not the plugin's", async () => {
    const path = 'Plugins/newsroom/skills/newsletter';
    apiMock.getSkill.mockResolvedValue({ ...skillDetail, path, files: [`${path}/sources.yaml`] });
    renderPage(false, [], [], makeFakeBus(), undefined, {
      items: libraryValue(false).items.map((i) => ({ ...i, path, plugin: 'newsroom' })),
      skills: [{ ...skillSummary, path }],
    });
    await settled();

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    expect(await screen.findByRole('dialog', { name: 'Manage access' })).toBeInTheDocument();
    await waitFor(() =>
      expect(accessMock.fetchFileAccess).toHaveBeenCalledWith(MAIN, path, 'folder'),
    );
    expect(accessMock.fetchFileAccess).not.toHaveBeenCalledWith(
      expect.anything(),
      'Plugins/newsroom',
      'folder',
    );
  });

  it('a grant from Share is the ordinary FOLDER grant on the skill folder — the one that creates access.md', async () => {
    // The backend half — the first folder grant writes `access.md`, later ones
    // edit it — is `access-mutation.service.test.ts`. What the page owns is
    // sending THAT request: kind folder, the skill's folder, the default
    // branch. The path goes out workspace-relative, as from every other
    // surface; the grant route strips the KB dir.
    renderPage(true);
    await settled();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = await screen.findByRole('dialog', { name: 'Manage access' });

    fireEvent.change(await screen.findByPlaceholderText(/add people, groups, roles or plugins/i), {
      target: { value: 'gtm' },
    });
    fireEvent.click(await screen.findByRole('button', { name: /GTM Team/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /^Share$/ }));

    await waitFor(() =>
      expect(accessMock.grantAccess).toHaveBeenCalledWith(
        MAIN,
        expect.objectContaining({
          path: 'knowledge-base/Skills/newsletter',
          kind: 'folder',
          principal: { kind: 'group', group: 'GTM Team' },
        }),
      ),
    );
  });

  it("the access-requests banner's Manage access still opens the same, single dialog", async () => {
    apiMock.listSkillAccessRequests.mockResolvedValue([
      {
        number: 3,
        branch: 'access/olga/newsletter',
        requesterName: 'Olga Martin',
        createdAt: new Date().toISOString(),
        proposals: [
          {
            verb: 'write',
            id: 'olga@x.com',
            principal: { kind: 'user', email: 'olga@x.com', displayName: 'Olga Martin' },
            label: 'Olga Martin',
          },
        ],
      },
    ]);
    renderPage(true);
    await settled();

    fireEvent.click(await screen.findByRole('button', { name: 'Manage access' }));
    const dialog = await screen.findByRole('dialog', { name: 'Manage access' });
    await waitFor(() =>
      expect(accessMock.fetchFileAccess).toHaveBeenCalledWith(MAIN, 'Skills/newsletter', 'folder'),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // The other door, onto the same dialog — never a second one.
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await screen.findByRole('dialog', { name: 'Manage access' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('offers no Share before the KB dir is known. There is no folder path to hand over yet', async () => {
    renderPage(false, [], [], makeFakeBus(), undefined, undefined, undefined, git, {
      workspaceId: 'target-company-state',
      kbDirName: null,
    } as unknown as WorkspaceContextValue);
    await settled();
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  });
});

/**
 * Someone else deleted the skill while its page is open: the page says so,
 * with the same notice as a file deleted in Knowledge, instead of the skill as
 * it was until a reload. A change to the skill that leaves its SKILL.md is not
 * a delete.
 */
describe('SkillPage: deleted elsewhere', () => {
  const SKILL_FOLDER = 'knowledge-base/Skills/newsletter';
  const changed = (path: string, byUserName = 'Dana', byUserId = 'u2'): VersionControlEvent => ({
    id: 1,
    ts: '',
    kind: 'file-changed',
    workspaceId: 'target-company-state',
    branch: 'target-company-state',
    path,
    newSha: 'abc',
    byUserId,
    byUserName,
  });
  // The re-read that tells an edit of the skill from its delete is answered
  // at HTTP, like every other file read here: a file that is gone is a 404.
  const gone = () => serverMock.fileOnBranch.mockRejectedValue(new Error('gone'));
  /** The page's own reads are done: what is recorded from here is the re-read. */
  const settledReads = async () => {
    await settled();
    serverMock.fileOnBranch.mockClear();
  };

  it('says the skill was deleted, and by whom, when its SKILL.md is gone', async () => {
    const bus = makeFakeBus();
    renderPage(true, [], [], bus);
    await settledReads();

    gone();
    await act(async () => bus.emit(changed(`${SKILL_FOLDER}/SKILL.md`)));

    expect(await screen.findByText('This file was deleted')).toBeInTheDocument();
    expect(screen.getByRole('alert').closest('p')).toHaveTextContent(
      'newsletter/SKILL.md was deleted from target-company-state by Dana just now.',
    );
    expect(serverMock.fileOnBranch).toHaveBeenCalledWith(DEFAULT_BRANCH, 'Skills/newsletter/SKILL.md');
    expect(screen.queryByTestId('md-view')).toBeNull();
  });

  it('names nobody for a pull from the repository host', async () => {
    const bus = makeFakeBus();
    renderPage(true, [], [], bus);
    await settled();

    gone();
    await act(async () => bus.emit(changed(SKILL_FOLDER, 'Git sync', 'system')));

    expect(await screen.findByText(/was deleted from/)).toHaveTextContent(
      'newsletter/SKILL.md was deleted from target-company-state.',
    );
  });

  it('stays on the skill when the change left SKILL.md in place', async () => {
    const bus = makeFakeBus();
    renderPage(true, [], [], bus);
    await settledReads();

    await act(async () => bus.emit(changed(`${SKILL_FOLDER}/sources.yaml`)));

    await waitFor(() => expect(serverMock.fileOnBranch).toHaveBeenCalled());
    expect(screen.queryByText('This file was deleted')).toBeNull();
    expect(screen.getByTestId('md-view')).toBeInTheDocument();
  });

  it('does not look at changes to other skills', async () => {
    const bus = makeFakeBus();
    renderPage(true, [], [], bus);
    await settledReads();

    gone();
    await act(async () => bus.emit(changed('knowledge-base/Skills/newsletter-old/SKILL.md')));

    expect(serverMock.fileOnBranch).not.toHaveBeenCalled();
    expect(screen.queryByText('This file was deleted')).toBeNull();
  });

  it('keeps the unsaved edits of an open editor, to copy before closing', async () => {
    accessMock.result = {
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    };
    const bus = makeFakeBus();
    renderPage(true, [], [], bus);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Edit SKILL.md' }), {
      target: { value: 'my rewrite' },
    });

    gone();
    await act(async () => bus.emit(changed(`${SKILL_FOLDER}/SKILL.md`)));

    expect(await screen.findByLabelText('Your unsaved edits')).toHaveTextContent('my rewrite');
    expect(screen.getByRole('button', { name: 'Copy edits' })).toBeInTheDocument();
  });

  it('Close reloads the catalog and lands on Skills & Tools', async () => {
    const bus = makeFakeBus();
    const reload = vi.fn();
    renderPage(true, [], [], bus, undefined, { reload });
    await settled();

    gone();
    await act(async () => bus.emit(changed(`${SKILL_FOLDER}/SKILL.md`)));
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));

    expect(reload).toHaveBeenCalled();
    expect(await screen.findByTestId('navigated-to')).toHaveTextContent('/skills-and-tools');
  });
});
