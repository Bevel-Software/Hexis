import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, renderHook, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { PullRequestSummary, VersionControlEvent } from '@bevel-software/platform-shared';
import type { useEventBus } from '../../version-control';

/**
 * The file page's proposal boxes. Approval rights come from the FILE, not from
 * authorship: an eligible approver who wrote a proposal decides it like any
 * other, and keeps Withdraw beside the verdicts.
 */

const api = vi.hoisted(() => ({
  readFileOnBranch: vi.fn(),
  readFileAtForkPoint: vi.fn(),
  fetchPrDetail: vi.fn(),
  approvePrFile: vi.fn(),
  unapprovePrFile: vi.fn(),
  revertPrFile: vi.fn(),
  mergePullRequest: vi.fn(),
  cancelPullRequest: vi.fn(),
}));
vi.mock('../services/change-requests.api', () => ({
  readFileOnBranch: api.readFileOnBranch,
  readFileAtForkPoint: api.readFileAtForkPoint,
}));
// The pr module through its entry, as the components import it: the calls these boxes make are faked, the rest is real.
vi.mock('../../pr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../pr')>()),
  fetchPrDetail: api.fetchPrDetail,
  approvePrFile: api.approvePrFile,
  unapprovePrFile: api.unapprovePrFile,
  revertPrFile: api.revertPrFile,
  mergePullRequest: api.mergePullRequest,
  cancelPullRequest: api.cancelPullRequest,
}));
// What the boxes ask the app around them, stubbed at the public hooks they call: the event bus the apply listens on,
// and which open requests are the viewer's own.
const around = vi.hoisted(() => ({ bus: null as unknown, mineNumbers: new Set<number>() }));
vi.mock('../../version-control', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../version-control')>()),
  useEventBus: () => around.bus,
}));
vi.mock('../../workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../workspace')>()),
  useOpenChangeRequests: () => ({ paths: new Set<string>(), forPath: () => [], minePaths: new Map<string, number>(), mineNumbers: around.mineNumbers }),
}));

import { FileChangeBoxes } from '../components/FileChangeBoxes';
import { useFileApprovals } from '../hooks/useFileApprovals';
import { AuthContext } from '../../auth';
import { othersPendingBesides, waitingOnViewerLabel } from '../utils/author';
import { PR_STALE_EVENT } from '../../../core/events';

const PATH = 'Docs/guide.md';
/** The viewer, as the auth context names them; an approval of theirs is matched by this email. */
const ME = 'olga@bevel.software';
const MY_APPROVAL = { email: 'Olga@Bevel.Software', name: 'Olga', approvedAt: '2026-12-01T00:00:00.000Z', isStale: false, isSelfApproval: false };
const ITS_APPROVAL = { ...MY_APPROVAL, email: 'ben@bevel.software', name: 'Ben' };

/** The boxes as a signed-in viewer sees them. */
function asViewer(ui: ReactElement) {
  return (
    <AuthContext.Provider value={{ user: { id: 'u1', email: ME, name: 'Olga' } } as never}>{ui}</AuthContext.Provider>
  );
}

const CR: PullRequestSummary = {
  number: 31,
  title: 'Tighten the guide',
  author: { login: 'user-abc', name: 'Bevel Bot' },
  appAuthor: { name: 'Olga' },
  branch: 'olga/guide',
  base: 'main',
  state: 'open',
  createdAt: '2026-09-01T00:00:00.000Z',
  touchedNodePaths: [PATH],
  review: { approvals: 0, changesRequested: 0, pendingLogins: [] },
  url: '/change-requests/31',
} as unknown as PullRequestSummary;

function makeFakeBus() {
  const handlers: Record<string, ((e: VersionControlEvent) => void)[]> = {};
  const bus: NonNullable<ReturnType<typeof useEventBus>> & { emit(e: VersionControlEvent): void } = {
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

function renderBoxes(opts: { mine: boolean; canDecide: boolean; othersPending?: number }) {
  const bus = makeFakeBus();
  around.bus = bus;
  around.mineNumbers = new Set(opts.mine ? [CR.number] : []);
  render(
    asViewer(
      <FileChangeBoxes
        repoRelativePath={PATH}
        requests={[CR]}
        canDecide={opts.canDecide}
        ownersLabel="Docs"
        othersPending={opts.othersPending}
        onApplied={() => {}}
      />,
    ),
  );
  return bus;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.readFileOnBranch.mockImplementation(async (branch: string) =>
    branch === CR.branch ? 'new line\n' : 'old line\n',
  );
  // The box's "before" side is the request's fork point, not main's tip.
  api.readFileAtForkPoint.mockResolvedValue({ content: 'old line\n', forkSha: 'f'.repeat(40) });
  api.fetchPrDetail.mockResolvedValue({
    ...CR,
    state: 'open',
    approvals: [
      {
        path: PATH,
        eligibleApprovers: { roles: ['Docs'], users: [] },
        approvedBy: [],
        isApproved: false,
        // An owned markdown file: the merge gate binds it, so Apply approves it.
        inMergeGate: true,
        viewerCanApprove: true,
      },
    ],
  });
  api.approvePrFile.mockResolvedValue([]);
  api.mergePullRequest.mockResolvedValue(undefined);
  api.cancelPullRequest.mockResolvedValue(undefined);
  api.revertPrFile.mockResolvedValue({ closed: false, remainingPaths: ['Docs/other.md'] });
});

describe('FileChangeBoxes: who may decide', () => {
  it('offers an approver who wrote the proposal Approve, Decline and Withdraw', async () => {
    renderBoxes({ mine: true, canDecide: true, othersPending: 0 });

    expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
    expect(screen.getByText('You')).toBeInTheDocument();
  });

  it('offers an author without approval rights only Withdraw', async () => {
    renderBoxes({ mine: true, canDecide: false, othersPending: 0 });

    expect(await screen.findByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Decline' })).not.toBeInTheDocument();
    expect(screen.getByText('Waiting on Docs')).toBeInTheDocument();
  });

  it('offers an approver who did not write it the verdicts but not Withdraw', async () => {
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Withdraw' })).not.toBeInTheDocument();
  });

  it('applies an author-approver’s own proposal like the dialog’s Apply, with the same banner', async () => {
    const bus = renderBoxes({ mine: true, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(api.approvePrFile).toHaveBeenCalledWith(CR.number, PATH));
    await waitFor(() => expect(api.mergePullRequest).toHaveBeenCalledWith(CR.number));
    expect(api.fetchPrDetail).toHaveBeenCalledWith(CR.number, { fresh: true });

    act(() => {
      bus.emit({ kind: 'change-request-merged', number: CR.number } as unknown as VersionControlEvent);
    });
    expect(
      await screen.findByText('Published: the file now reads with that change.'),
    ).toBeInTheDocument();
  });
});

describe('FileChangeBoxes: Decline and Withdraw', () => {
  it('Decline reverts only THIS file and does not cancel the request', async () => {
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));

    await waitFor(() => expect(api.revertPrFile).toHaveBeenCalledWith(CR.number, PATH));
    expect(api.cancelPullRequest).not.toHaveBeenCalled();
  });

  it('a Decline the server refuses says so', async () => {
    api.revertPrFile.mockRejectedValue(new Error('You may not decline this file.'));
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('You may not decline this file.');
  });

  it("Withdraw is still the author's take-back of the whole request", async () => {
    renderBoxes({ mine: true, canDecide: false, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));

    await waitFor(() => expect(api.cancelPullRequest).toHaveBeenCalledWith(CR.number));
    expect(api.revertPrFile).not.toHaveBeenCalled();
  });
});

describe('FileChangeBoxes: what the whole-change dialog settled', () => {
  /** The request's detail as the dialog reads it: one file, the viewer's to approve, approved already or not. */
  const fullDetail = (isApproved = false) => ({
    ...CR,
    body: '',
    headSha: 'h',
    baseSha: 'b',
    files: [{ path: PATH, status: 'modified' as const, additions: 1, deletions: 1, isBinary: false, sha: '', rawUrl: '' }],
    approvals: [{ path: PATH, eligibleApprovers: { roles: ['Docs'], users: [] }, approvedBy: [], isApproved, inMergeGate: true, viewerCanApprove: true }],
    mergeableInBevel: true,
    mergeBlockedReasons: [],
    mergeWarnings: [],
    viewerCanBypassMerge: false,
    viewerCanCancel: false,
  });

  it('says Published when the dialog applied the request', async () => {
    api.fetchPrDetail.mockResolvedValue(fullDetail(true));
    const bus = renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Read the whole change' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(api.mergePullRequest).toHaveBeenCalledWith(CR.number));
    act(() => {
      bus.emit({ kind: 'change-request-merged', number: CR.number } as unknown as VersionControlEvent);
    });

    expect(await screen.findByText('Published: the file now reads with that change.')).toBeInTheDocument();
  });

  it('says nothing was published when the dialog closed the request by declining its last file', async () => {
    api.fetchPrDetail.mockResolvedValue(fullDetail());
    api.revertPrFile.mockResolvedValue({ closed: true, remainingPaths: [] });
    const stale = vi.fn();
    window.addEventListener(PR_STALE_EVENT, stale);
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Read the whole change' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Decline this file' }));
    fireEvent.click(screen.getByRole('button', { name: 'Really decline this file?' }));

    await waitFor(() => expect(api.revertPrFile).toHaveBeenCalledWith(CR.number, PATH));
    // The dialog is gone and the lists are told to refresh, but nothing claims the change landed.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Really decline this file?' })).not.toBeInTheDocument());
    expect(stale).toHaveBeenCalled();
    expect(screen.queryByText('Published: the file now reads with that change.')).not.toBeInTheDocument();
    expect(api.mergePullRequest).not.toHaveBeenCalled();
    window.removeEventListener(PR_STALE_EVENT, stale);
  });
});

describe('FileChangeBoxes: Approve binds the file on screen', () => {
  const OTHER = 'Locked/gamma.md';
  const approval = (path: string, isApproved: boolean, approvedBy: (typeof MY_APPROVAL)[] = []) => ({
    path,
    eligibleApprovers: { roles: ['Admin'], users: [] },
    approvedBy,
    isApproved,
    inMergeGate: true,
    viewerCanApprove: true,
  });

  beforeEach(() => {
    api.fetchPrDetail.mockResolvedValue({
      ...CR,
      state: 'open',
      approvals: [approval(PATH, false), approval(OTHER, false)],
    });
  });

  it('approves only this file of a two-file request and leaves the request unapplied', async () => {
    api.approvePrFile.mockResolvedValue([approval(PATH, true, [MY_APPROVAL]), approval(OTHER, false)]);
    renderBoxes({ mine: true, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    // The server's answer to the approval, not a note about the press: the
    // box shows the viewer's approval and offers Undo, never "Waiting on you".
    expect(await screen.findByText('Approved by you')).toBeInTheDocument();
    expect(screen.getByText('The request still waits on 1 file.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(screen.queryByText(/Waiting on you/)).not.toBeInTheDocument();
    expect(api.approvePrFile).toHaveBeenCalledTimes(1);
    expect(api.approvePrFile).toHaveBeenCalledWith(CR.number, PATH);
    expect(api.approvePrFile).not.toHaveBeenCalledWith(CR.number, OTHER);
    expect(api.mergePullRequest).not.toHaveBeenCalled();
    expect(screen.queryByText('Published: the file now reads with that change.')).not.toBeInTheDocument();
  });

  /**
   * An approved file keeps a button. Another viewer may approve the other
   * file meanwhile and this tab hears nothing of it, so the next press reads
   * the server again and applies.
   */
  it('applies on the next press once the other file was approved elsewhere', async () => {
    api.approvePrFile.mockResolvedValue([approval(PATH, true, [MY_APPROVAL]), approval(OTHER, false)]);
    renderBoxes({ mine: true, canDecide: true, othersPending: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await screen.findByText('Approved by you');

    api.fetchPrDetail.mockResolvedValue({
      ...CR,
      state: 'open',
      approvals: [approval(PATH, true), approval(OTHER, true)],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(api.mergePullRequest).toHaveBeenCalledWith(CR.number));
    expect(api.approvePrFile).toHaveBeenCalledTimes(1);
  });

  /** The approval belongs to the file it was given to, not to the request. */
  it('keeps the approval off another file of the same request', async () => {
    api.approvePrFile.mockResolvedValue([approval(PATH, true, [MY_APPROVAL]), approval(OTHER, false)]);
    const both = { ...CR, touchedNodePaths: [PATH, OTHER] } as PullRequestSummary;
    around.bus = makeFakeBus();
    around.mineNumbers = new Set();
    const tree = (path: string) =>
      asViewer(
        <FileChangeBoxes
          repoRelativePath={path}
          requests={[both]}
          canDecide
          ownersLabel="Docs"
          othersPending={0}
          onApplied={() => {}}
        />,
      );
    const { rerender } = render(tree(PATH));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await screen.findByText('Approved by you');

    // The other file's page reads the server: that file still waits on the viewer.
    api.fetchPrDetail.mockResolvedValue({
      ...CR,
      state: 'open',
      approvals: [approval(PATH, true, [MY_APPROVAL]), approval(OTHER, false)],
    });
    rerender(tree(OTHER));

    expect(await screen.findByText('Waiting on you')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByText('Pending approval')).toBeInTheDocument();
    expect(screen.queryByText('Approved by you')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  /** A file the gate does not bind gets no approval record, as in the dialog. */
  it('records no approval on a file outside the merge gate', async () => {
    api.fetchPrDetail.mockResolvedValue({
      ...CR,
      state: 'open',
      approvals: [{ ...approval(PATH, false), inMergeGate: false }, approval(OTHER, true)],
    });
    renderBoxes({ mine: true, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(api.mergePullRequest).toHaveBeenCalledWith(CR.number));
    expect(api.approvePrFile).not.toHaveBeenCalled();
  });

  it('applies when this file was the last one the request waited on', async () => {
    api.fetchPrDetail.mockResolvedValue({
      ...CR,
      state: 'open',
      approvals: [approval(PATH, false), approval(OTHER, true)],
    });
    api.approvePrFile.mockResolvedValue([approval(PATH, true), approval(OTHER, true)]);
    renderBoxes({ mine: true, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(api.mergePullRequest).toHaveBeenCalledWith(CR.number));
    expect(api.approvePrFile).toHaveBeenCalledTimes(1);
    expect(api.approvePrFile).toHaveBeenCalledWith(CR.number, PATH);
  });

  it('neither re-approves an approved file nor applies while another file waits', async () => {
    api.fetchPrDetail.mockResolvedValue({
      ...CR,
      state: 'open',
      approvals: [approval(PATH, true, [ITS_APPROVAL]), approval(OTHER, false)],
    });
    renderBoxes({ mine: true, canDecide: true, othersPending: 0 });

    // Somebody else approved it: approved, but not the viewer's to undo.
    expect(await screen.findByText('Approved')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(api.fetchPrDetail).toHaveBeenCalledWith(CR.number, { fresh: true }));
    expect(await screen.findByText('The request still waits on 1 file.')).toBeInTheDocument();
    expect(api.approvePrFile).not.toHaveBeenCalled();
    expect(api.mergePullRequest).not.toHaveBeenCalled();
  });

  it('reports a refused approval of this file instead of applying anyway', async () => {
    api.approvePrFile.mockRejectedValue(new Error('You may not approve Docs/guide.md'));
    renderBoxes({ mine: true, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('You may not approve');
    expect(api.mergePullRequest).not.toHaveBeenCalled();
  });
});

describe("FileChangeBoxes: the viewer's own approval", () => {
  const OTHER = 'Locked/gamma.md';
  const approval = (path: string, approvedBy: (typeof MY_APPROVAL)[]) => ({
    path,
    eligibleApprovers: { roles: ['Docs'], users: [] },
    approvedBy,
    isApproved: approvedBy.some((a) => !a.isStale),
    inMergeGate: true,
    viewerCanApprove: true,
  });
  /** The request's detail, complete enough for the whole-change dialog to render it too. */
  const detail = (...approvals: ReturnType<typeof approval>[]) => ({
    ...CR,
    state: 'open',
    body: '',
    headSha: 'h',
    baseSha: 'b',
    files: approvals.map((a) => ({ path: a.path, status: 'modified' as const, additions: 1, deletions: 1, isBinary: false, sha: '', rawUrl: '' })),
    approvals,
    mergeableInBevel: true,
    mergeBlockedReasons: [],
    mergeWarnings: [],
    viewerCanBypassMerge: false,
    viewerCanCancel: false,
  });

  /**
   * Approved in the request dialog (or before a reload), then the file's page
   * opened: the box reads the request's own per-file approvals, as the dialog
   * does, and shows the viewer's approval with Undo.
   */
  it('shows a file the viewer approved elsewhere as approved by them, with Undo', async () => {
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [MY_APPROVAL]), approval(OTHER, [])));
    renderBoxes({ mine: false, canDecide: true, othersPending: 1 });

    expect(await screen.findByText('Approved by you')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(screen.getByText('The request still waits on 1 file.')).toBeInTheDocument();
    expect(screen.queryByText(/Waiting on you/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(api.fetchPrDetail).toHaveBeenCalledWith(CR.number);
  });

  it('Undo takes back only the viewer’s approval of this file, and the box waits on them again', async () => {
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [MY_APPROVAL])));
    api.unapprovePrFile.mockResolvedValue([approval(PATH, [])]);
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(api.unapprovePrFile).toHaveBeenCalledWith(CR.number, PATH));
    expect(api.unapprovePrFile).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Waiting on you')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.queryByText('Approved by you')).not.toBeInTheDocument();
  });

  it('says so when the server refuses the Undo, and keeps the approval shown', async () => {
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [MY_APPROVAL])));
    api.unapprovePrFile.mockRejectedValue(new Error('This change request is no longer open.'));
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This change request is no longer open.');
    expect(screen.getByText('Approved by you')).toBeInTheDocument();
  });

  it('offers no Undo on a stale approval of the viewer’s, which no longer counts', async () => {
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [{ ...MY_APPROVAL, isStale: true }])));
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    expect(await screen.findByText('Waiting on you')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('claims neither approved nor waiting when the approvals cannot be read', async () => {
    api.fetchPrDetail.mockRejectedValue(new Error('offline'));
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    expect(await screen.findByText('You can decide this.')).toBeInTheDocument();
    expect(screen.getByText('Open proposal')).toBeInTheDocument();
    expect(screen.queryByText('Pending approval')).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting on you/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });

  /**
   * A moved file the viewer approved can still wait on its other end's
   * writers: it reads as theirs, as the dialog marks it, and the count names
   * it among the files the request waits on.
   */
  it('counts a file the viewer approved but the gate still waits on', async () => {
    api.fetchPrDetail.mockResolvedValue(detail({ ...approval(PATH, [MY_APPROVAL]), isApproved: false }));
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    expect(await screen.findByText('Approved by you')).toBeInTheDocument();
    expect(screen.getByText('The request still waits on 1 file.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('shows a viewer who cannot decide that somebody approved the file, with no verdict', async () => {
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [ITS_APPROVAL]), approval(OTHER, [])));
    renderBoxes({ mine: false, canDecide: false });

    expect(await screen.findByText('Approved')).toBeInTheDocument();
    expect(screen.getByText('The request still waits on 1 file.')).toBeInTheDocument();
    expect(screen.queryByText(/Waiting on/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve|Apply|Undo/ })).not.toBeInTheDocument();
  });

  it('names an Undo in flight as no apply', async () => {
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [MY_APPROVAL])));
    api.unapprovePrFile.mockReturnValue(new Promise(() => {}));
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Working…'));
    expect(screen.queryByText('Applying the change…')).not.toBeInTheDocument();
  });

  /** A re-read replaces what the box knew only when it lands; it never blanks it meanwhile. */
  it('keeps showing the approval while the read after the dialog closes is in flight', async () => {
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [MY_APPROVAL])));
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });
    expect(await screen.findByText('Approved by you')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Read the whole change' }));
    const close = await screen.findByRole('button', { name: 'Close change request' });
    let landReRead: (d: unknown) => void = () => {};
    api.fetchPrDetail.mockImplementation(
      () =>
        new Promise((resolve) => {
          landReRead = resolve;
        }),
    );
    const readsBefore = api.fetchPrDetail.mock.calls.length;
    fireEvent.click(close);

    await waitFor(() => expect(api.fetchPrDetail.mock.calls.length).toBeGreaterThan(readsBefore));
    expect(screen.getByText('Approved by you')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(screen.queryByText(/Waiting on you|Open proposal/)).not.toBeInTheDocument();

    await act(async () => {
      landReRead(detail(approval(PATH, [])));
    });
    expect(screen.getByText('Waiting on you')).toBeInTheDocument();
  });

  /** A read started before the approval must not put the older state back when it lands. */
  it('keeps an approval recorded from the box over a page read that lands after it', async () => {
    let landPageRead: (d: unknown) => void = () => {};
    api.fetchPrDetail.mockImplementation((_n: number, opts?: { fresh?: boolean }) =>
      opts?.fresh
        ? Promise.resolve(detail(approval(PATH, []), approval(OTHER, [])))
        : new Promise((resolve) => {
            landPageRead = resolve;
          }),
    );
    api.approvePrFile.mockResolvedValue([approval(PATH, [MY_APPROVAL]), approval(OTHER, [])]);
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved by you')).toBeInTheDocument();

    await act(async () => {
      landPageRead(detail(approval(PATH, []), approval(OTHER, [])));
    });
    expect(screen.getByText('Approved by you')).toBeInTheDocument();
    expect(screen.queryByText(/Waiting on you/)).not.toBeInTheDocument();
  });

  /**
   * A reload drops the reads before it when it is asked, not when the re-read
   * starts: a page read landing in between does not show the older state.
   */
  it('drops a read that lands after a reload was asked, before the re-read starts', async () => {
    const lands: ((d: unknown) => void)[] = [];
    api.fetchPrDetail.mockImplementation(
      () =>
        new Promise((resolve) => {
          lands.push(resolve);
        }),
    );
    const { result } = renderHook(() => useFileApprovals([CR], PATH), {
      wrapper: ({ children }) => asViewer(<>{children}</>),
    });
    expect(lands).toHaveLength(1);

    await act(async () => {
      result.current.reload();
      lands[0](detail(approval(PATH, [MY_APPROVAL])));
      await Promise.resolve();
    });
    expect(lands).toHaveLength(2);
    expect(result.current.approvalOf(CR.number)).toBeUndefined();

    await act(async () => {
      lands[1](detail(approval(PATH, [])));
    });
    expect(result.current.approvalOf(CR.number)).toBeNull();
  });

  /** The dialog approves files itself; closing it brings the box up to what it recorded. */
  it('reads the approvals again when the whole-change dialog closes', async () => {
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [])));
    renderBoxes({ mine: false, canDecide: true, othersPending: 0 });
    expect(await screen.findByText('Waiting on you')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Read the whole change' }));
    api.fetchPrDetail.mockResolvedValue(detail(approval(PATH, [MY_APPROVAL])));
    fireEvent.click(await screen.findByRole('button', { name: 'Close change request' }));

    expect(await screen.findByText('Approved by you')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });
});

describe('FileChangeBoxes: the waiting label', () => {
  it('reads "Waiting on you" when the viewer is the only pending approver', async () => {
    renderBoxes({ mine: true, canDecide: true, othersPending: 0 });
    expect(await screen.findByText('Waiting on you')).toBeInTheDocument();
  });

  it('reads "Waiting on you and N others" when more are pending', async () => {
    renderBoxes({ mine: false, canDecide: true, othersPending: 2 });
    expect(await screen.findByText('Waiting on you and 2 others')).toBeInTheDocument();
  });
});

describe('waiting-label helpers', () => {
  it('pluralises the others', () => {
    expect(waitingOnViewerLabel(0)).toBe('Waiting on you');
    expect(waitingOnViewerLabel(1)).toBe('Waiting on you and 1 other');
    expect(waitingOnViewerLabel(3)).toBe('Waiting on you and 3 others');
  });

  it('counts every approver except the viewer’s own grant', () => {
    const approvers = {
      roles: ['Docs'],
      users: [
        { name: 'Me', email: 'Me@Example.com' },
        { name: 'Ali', email: 'ali@example.com' },
      ],
    };
    expect(othersPendingBesides(approvers, 'me@example.com')).toBe(2);
    expect(othersPendingBesides({ roles: [], users: [approvers.users[0]] }, 'me@example.com')).toBe(0);
    // No user grant of the viewer's own: they decide through the role.
    expect(othersPendingBesides(approvers, null)).toBe(2);
  });

  it('credits one role to a viewer who decides through a role', () => {
    // The Admin-only file: an Admin viewer is the sole pending grant.
    expect(othersPendingBesides({ roles: ['Admin'], users: [] }, 'admin@example.com')).toBe(0);
    expect(
      othersPendingBesides(
        { roles: ['Admin', 'Docs'], users: [{ email: 'ali@example.com' }] },
        'admin@example.com',
      ),
    ).toBe(2);
  });
});
