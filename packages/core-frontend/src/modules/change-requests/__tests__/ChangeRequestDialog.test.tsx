import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { declineButton } from './decline-button';
import type { FileApprovalState, PullRequestSummary } from '@bevel-software/platform-shared';

/**
 * The dialog's degenerate state: a request whose detail reports ZERO files.
 * Real on dev — a branch whose changes have since landed on the target (or
 * whose only change was roles.yaml, which the review surface filters). The
 * old rendering was a blank file pill over an eternal "Loading…", which reads
 * as a hang; the dialog must state the truth and withdraw the Apply button.
 */

const detailMock = vi.hoisted(() => ({ fetchPrDetail: vi.fn() }));

vi.mock('../services/change-requests.api', () => ({
  readFileOnBranch: vi.fn(async () => 'branch copy'),
}));
const approvalsApi = vi.hoisted(() => ({ approvePrFile: vi.fn(), revertPrFile: vi.fn(), unapprovePrFile: vi.fn() }));
const mergeApi = vi.hoisted(() => ({
  mergePullRequest: vi.fn(),
  refreshChangeRequestFromTarget: vi.fn(),
}));
const cancelApi = vi.hoisted(() => ({ deleteChangeRequest: vi.fn() }));
// The pr module through its entry, as the dialog imports it: the calls the dialog makes are faked, the rest is real.
vi.mock('../../pr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../pr')>()),
  fetchPrDetail: detailMock.fetchPrDetail,
  approvePrFile: approvalsApi.approvePrFile,
  revertPrFile: approvalsApi.revertPrFile,
  unapprovePrFile: approvalsApi.unapprovePrFile,
  mergePullRequest: mergeApi.mergePullRequest,
  refreshChangeRequestFromTarget: mergeApi.refreshChangeRequestFromTarget,
  cancelPullRequest: vi.fn(),
  deleteChangeRequest: cancelApi.deleteChangeRequest,
}));
// The event bus, stubbed at the hook the apply listens on: null keeps the real
// behavior (no connection); a fake bus delivers the merge outcome the server
// otherwise sends over SSE.
const around = vi.hoisted(() => ({ bus: null as unknown }));
vi.mock('../../version-control', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../version-control')>()),
  useEventBus: () => around.bus,
}));

import { ChangeRequestDialog } from '../components/ChangeRequestDialog';
import { AuthContext } from '../../auth';
import { readFileOnBranch } from '../services/change-requests.api';
import { GitApiError } from '../../git';

const CR: PullRequestSummary = {
  number: 12,
  title: 'Customer hypotheses — 2026-07-31 – 2026-08-06',
  authorId: 'abc',
  author: { login: 'user-abc', name: 'Ali' },
  appAuthor: { name: 'Ali' },
  branch: 'ali.raza/customer-hypotheses-2026-08-07',
  base: 'main',
  state: 'open',
  createdAt: '2026-08-07T00:00:00.000Z',
  touchedNodePaths: [],
  review: { approvals: 0, changesRequested: 0, pendingLogins: [] },
  url: '/change-requests/12',
} as unknown as PullRequestSummary;

beforeEach(() => {
  detailMock.fetchPrDetail.mockReset();
  mergeApi.refreshChangeRequestFromTarget.mockReset();
  cancelApi.deleteChangeRequest.mockReset();
  around.bus = null;
});

afterEach(() => {
  // A spy on a prototype outlives the test that made it; every later test
  // would inherit its behavior.
  vi.restoreAllMocks();
});

describe('ChangeRequestDialog: a request with no remaining changes', () => {
  it('says so instead of a blank pill over an eternal Loading, and hides Apply', async () => {
    detailMock.fetchPrDetail.mockResolvedValue({
      ...CR,
      body: '',
      headSha: 'h',
      baseSha: 'b',
      files: [],
      approvals: [],
      mergeableInBevel: true,
      mergeBlockedReasons: [],
      mergeWarnings: [],
      viewerCanBypassMerge: false,
      viewerCanCancel: true,
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);

    expect(
      await screen.findByText(/doesn't change anything anymore/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    expect(screen.queryByText(/not touched by this request/)).not.toBeInTheDocument();
  });

  it('still renders the normal grid while the detail is loading', () => {
    detailMock.fetchPrDetail.mockReturnValue(new Promise(() => {}));
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    // No premature "changes nothing" claim before the detail answers.
    expect(screen.queryByText(/doesn't change anything anymore/)).not.toBeInTheDocument();
  });
});

const approval = (over: Partial<FileApprovalState>): FileApprovalState => ({
  path: 'Docs/a.md',
  eligibleApprovers: { roles: ['Admin'], users: [] },
  approvedBy: [],
  isApproved: false,
  viewerCanApprove: false,
  inMergeGate: true,
  ...over,
});

function makeFakeBus() {
  // Every subscriber of a kind is kept and called, as the real bus does.
  const handlers = new Map<string, Set<(e: never) => void>>();
  return {
    subscribe(kind: string, handler: (e: never) => void) {
      const forKind = handlers.get(kind) ?? new Set();
      forKind.add(handler);
      handlers.set(kind, forKind);
      return () => forKind.delete(handler);
    },
    setFocus() {},
    watchWorkspace() {
      return () => {};
    },
    emit(e: { kind: string } & Record<string, unknown>) {
      for (const handler of handlers.get(e.kind) ?? []) handler(e as never);
    },
  };
}

function detailWith(approvals: FileApprovalState[]) {
  return {
    ...CR,
    body: '',
    headSha: 'h',
    baseSha: 'b',
    files: approvals.map((a) => ({
      path: a.path,
      status: 'modified' as const,
      additions: 1,
      deletions: 0,
      isBinary: false,
      sha: '',
      rawUrl: '',
    })),
    approvals,
    mergeableInBevel: true,
    mergeBlockedReasons: [],
    mergeWarnings: ['Waiting on approval for Docs/a.md from Admin.'],
    viewerCanBypassMerge: false,
    viewerCanCancel: false,
  };
}

describe('ChangeRequestDialog: the apply gate and the per-file verbs', () => {
  it('hides Apply when a file is neither approved nor approvable by the viewer', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ viewerCanApprove: false, isApproved: false })]),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    // The waiting line takes the button's place — naming who is being waited on.
    expect(await screen.findByText('Waiting on Admin')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
  });

  it('hides Apply when the viewer may approve a moved file but their approval leaves it waiting', async () => {
    // The source folder's owner: theirs to approve, as the source's consent,
    // while the destination's owners still have to approve.
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ viewerCanApprove: true, viewerApprovalLeavesWaiting: true })]),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    // Asked for their approval, and offered no Apply it would not complete.
    expect(await screen.findByText('Your approval is needed on 1 file')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bypass approval and apply' })).not.toBeInTheDocument();
  });

  it('all files approved → plain Apply; approvable-but-unapproved → Bypass approval and apply', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({ path: 'Docs/a.md', isApproved: true }),
        approval({ path: 'Docs/b.md', viewerCanApprove: true }),
      ]),
    );
    const first = render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    // One file still needs an approval the viewer's write access can cover —
    // the button says what the click actually does.
    expect(
      await screen.findByRole('button', { name: 'Bypass approval and apply' }),
    ).toBeInTheDocument();
    first.unmount();

    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({ path: 'Docs/a.md', isApproved: true }),
        approval({ path: 'Docs/b.md', isApproved: true }),
      ]),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Apply changes' })).toBeInTheDocument();
  });

  it('one file pending for the viewer: the header approves it, the footer counts it', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ viewerCanApprove: true })]),
    );
    approvalsApi.approvePrFile.mockResolvedValue([
      approval({
        viewerCanApprove: true,
        isApproved: true,
        approvedBy: [
          { email: 'olga@bevel.software', name: 'Olga', approvedAt: '', isStale: false, isSelfApproval: false },
        ],
      }),
    ]);
    render(
      <AuthContext.Provider
        value={{ user: { id: 'u1', email: 'olga@bevel.software', name: 'Olga' } } as never}
      >
        <ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />
      </AuthContext.Provider>,
    );
    expect(await screen.findByText('Your approval is needed on 1 file')).toBeInTheDocument();
    // One file needs no "all" button.
    expect(screen.queryByRole('button', { name: 'Approve all mine' })).not.toBeInTheDocument();
    // The tree's check is status, not a control.
    expect(screen.getByRole('img', { name: 'Waiting on your approval' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirm Docs/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Approve this file' }));
    expect(approvalsApi.approvePrFile).toHaveBeenCalledWith(12, 'Docs/a.md');
    expect(await screen.findByRole('button', { name: 'Approved – Undo' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Approved by you' })).toBeInTheDocument();
    expect(screen.queryByText(/Your approval is needed/)).not.toBeInTheDocument();
  });

  it('the header button sits right after the header text in the tab order', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ viewerCanApprove: true })]),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    const button = await screen.findByRole('button', { name: 'Approve this file' });
    const header = screen.getByText(/what changes is marked/);
    expect(button.previousElementSibling).toBe(header);
    expect(button).not.toHaveAttribute('tabindex');
  });

  it('two files pending: "Approve all mine" approves both, one after the other', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({ path: 'Docs/a.md', viewerCanApprove: true }),
        approval({ path: 'Docs/b.md', viewerCanApprove: true }),
      ]),
    );
    approvalsApi.approvePrFile.mockReset();
    approvalsApi.approvePrFile
      .mockResolvedValueOnce([
        approval({ path: 'Docs/a.md', viewerCanApprove: true, isApproved: true }),
        approval({ path: 'Docs/b.md', viewerCanApprove: true }),
      ])
      .mockResolvedValueOnce([
        approval({ path: 'Docs/a.md', viewerCanApprove: true, isApproved: true }),
        approval({ path: 'Docs/b.md', viewerCanApprove: true, isApproved: true }),
      ]);
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    expect(await screen.findByText('Your approval is needed on 2 files')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Approve all mine' }));
    await waitFor(() => expect(approvalsApi.approvePrFile).toHaveBeenCalledTimes(2));
    expect(approvalsApi.approvePrFile).toHaveBeenNthCalledWith(1, 12, 'Docs/a.md');
    expect(approvalsApi.approvePrFile).toHaveBeenNthCalledWith(2, 12, 'Docs/b.md');
    expect(await screen.findByRole('button', { name: 'Apply changes' })).toBeInTheDocument();
    expect(screen.queryByText(/Your approval is needed/)).not.toBeInTheDocument();
  });

  it('none pending for the viewer: no header button, the footer names who it waits on', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({
          eligibleApprovers: { roles: ['Legal'], users: [{ name: 'Juan', email: 'juan@bevel.software' }] },
        }),
      ]),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    expect(await screen.findByText('Waiting on Legal, Juan')).toBeInTheDocument();
    expect(screen.queryByText(/Your approval is needed/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve this file' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approved – Undo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve all mine' })).not.toBeInTheDocument();
  });

  it("undo: the viewer's own approval reads Approved – Undo, and pressing it withdraws", async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({
          viewerCanApprove: true,
          isApproved: true,
          approvedBy: [
            { email: 'olga@bevel.software', name: 'Olga', approvedAt: '', isStale: false, isSelfApproval: false },
          ],
        }),
      ]),
    );
    approvalsApi.unapprovePrFile.mockResolvedValue([approval({ viewerCanApprove: true })]);
    render(
      <AuthContext.Provider
        value={{ user: { id: 'u1', email: 'olga@bevel.software', name: 'Olga' } } as never}
      >
        <ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />
      </AuthContext.Provider>,
    );
    expect(await screen.findByRole('img', { name: 'Approved by you' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approved – Undo' }));
    await waitFor(() => expect(approvalsApi.unapprovePrFile).toHaveBeenCalledWith(12, 'Docs/a.md'));
    expect(await screen.findByRole('button', { name: 'Approve this file' })).toBeInTheDocument();
    expect(screen.getByText('Your approval is needed on 1 file')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Waiting on your approval' })).toBeInTheDocument();
  });

  it('confirmed by someone else: waits on nobody, but the header still lets the viewer add theirs', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({
          viewerCanApprove: true,
          isApproved: true,
          approvedBy: [
            { email: 'juan@bevel.software', name: 'Juan', approvedAt: '', isStale: false, isSelfApproval: false },
          ],
        }),
      ]),
    );
    render(
      <AuthContext.Provider
        value={{ user: { id: 'u1', email: 'olga@bevel.software', name: 'Olga' } } as never}
      >
        <ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />
      </AuthContext.Provider>,
    );
    expect(await screen.findByRole('button', { name: 'Apply changes' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Confirmed by Admin' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Waiting on your approval' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Your approval is needed/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve this file' })).toBeInTheDocument();
  });

  it('files outside the merge gate hold nothing up and name nobody', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({ path: 'Docs/a.md', isApproved: true }),
        // The server says the gate ignores it (not markdown), owner named or not.
        approval({
          path: 'assets/shot.png',
          eligibleApprovers: { roles: ['Legal'], users: [] },
          inMergeGate: false,
        }),
      ]),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Apply changes' })).toBeInTheDocument();
    expect(screen.queryByText(/Waiting on/)).not.toBeInTheDocument();
    // Nor does the tree's badge on the ignored file.
    expect(screen.queryByRole('img', { name: /Waiting on/ })).not.toBeInTheDocument();
  });

  it('Apply records approvals only on files the gate binds', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({ path: 'Docs/a.md', viewerCanApprove: true }),
        approval({
          path: 'assets/shot.png',
          eligibleApprovers: { roles: ['Admin'], users: [] },
          viewerCanApprove: true,
          inMergeGate: false,
        }),
      ]),
    );
    approvalsApi.approvePrFile.mockReset();
    approvalsApi.approvePrFile.mockResolvedValue([]);
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Bypass approval and apply' }));
    await waitFor(() => expect(approvalsApi.approvePrFile).toHaveBeenCalledWith(12, 'Docs/a.md'));
    // The approving loop is over once the merge step is named.
    expect(await screen.findByRole('button', { name: 'Applying…' })).toBeInTheDocument();
    expect(approvalsApi.approvePrFile).not.toHaveBeenCalledWith(12, 'assets/shot.png');
  });

  it('while applying, the approve controls stand down', async () => {
    const twoPending = detailWith([
      approval({ path: 'Docs/a.md', viewerCanApprove: true }),
      approval({ path: 'Docs/b.md', viewerCanApprove: true }),
    ]);
    detailMock.fetchPrDetail.mockResolvedValue(twoPending);
    approvalsApi.approvePrFile.mockReset();
    approvalsApi.approvePrFile.mockReturnValue(new Promise(() => {}));
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Bypass approval and apply' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Approve this file' })).toBeDisabled(),
    );
    expect(screen.getByRole('button', { name: 'Approve all mine' })).toBeDisabled();
  });

  it('right-click reverts, with its own confirm; the last file resolves the dialog', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ viewerCanApprove: true })]),
    );
    approvalsApi.revertPrFile.mockResolvedValue({ closed: true, remainingPaths: [] });
    const onResolved = vi.fn();
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={onResolved} />);

    fireEvent.contextMenu(await screen.findByTitle('Docs/a.md'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Revert file…' }));
    // Nothing sent yet — the armed second click is the verdict.
    expect(approvalsApi.revertPrFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Really revert this file?' }));

    await waitFor(() => expect(approvalsApi.revertPrFile).toHaveBeenCalledWith(12, 'Docs/a.md'));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('closed'));
  });

  it('the header offers Decline beside Approve, with its own confirm; the last file resolves the dialog', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ viewerCanApprove: true })]),
    );
    approvalsApi.revertPrFile.mockReset();
    approvalsApi.revertPrFile.mockResolvedValue({ closed: true, remainingPaths: [] });
    const onResolved = vi.fn();
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={onResolved} />);

    const approve = await screen.findByRole('button', { name: 'Approve this file' });
    const decline = screen.getByRole('button', { name: 'Decline this file' });
    // Beside Approve, so the reviewer finds both answers where they read.
    expect(approve.nextElementSibling).toBe(decline);

    fireEvent.click(decline);
    // Nothing sent yet — the armed second click is the verdict.
    expect(approvalsApi.revertPrFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Really decline this file?' }));

    await waitFor(() => expect(approvalsApi.revertPrFile).toHaveBeenCalledWith(12, 'Docs/a.md'));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('closed'));
  });

  it('declining one of two files keeps the dialog open on the rest', async () => {
    const both = detailWith([
      approval({ path: 'Docs/a.md', viewerCanApprove: true }),
      approval({ path: 'Docs/b.md', viewerCanApprove: true }),
    ]);
    const onlyB = detailWith([approval({ path: 'Docs/b.md', viewerCanApprove: true })]);
    detailMock.fetchPrDetail.mockResolvedValueOnce(both).mockResolvedValue(onlyB);
    approvalsApi.revertPrFile.mockReset();
    approvalsApi.revertPrFile.mockResolvedValue({ closed: false, remainingPaths: ['Docs/b.md'] });
    const onResolved = vi.fn();
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={onResolved} />);

    fireEvent.click(await declineButton());
    fireEvent.click(screen.getByRole('button', { name: 'Really decline this file?' }));

    await waitFor(() => expect(approvalsApi.revertPrFile).toHaveBeenCalledWith(12, 'Docs/a.md'));
    await waitFor(() => expect(screen.queryByTitle('Docs/a.md')).not.toBeInTheDocument());
    expect(screen.getByTitle('Docs/b.md')).toBeInTheDocument();
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('moving to another file disarms Decline, and coming back asks again', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([
        approval({ path: 'Docs/a.md', viewerCanApprove: true }),
        approval({ path: 'Docs/b.md', viewerCanApprove: true }),
      ]),
    );
    approvalsApi.revertPrFile.mockReset();
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);

    fireEvent.click(await declineButton());
    expect(screen.getByRole('button', { name: 'Really decline this file?' })).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Docs/b.md'));
    expect(await screen.findByRole('button', { name: 'Decline this file' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Really decline this file?' })).not.toBeInTheDocument();

    // Back on the first file: still disarmed, so one click only arms again.
    fireEvent.click(screen.getByTitle('Docs/a.md'));
    fireEvent.click(await declineButton());
    expect(screen.getByRole('button', { name: 'Really decline this file?' })).toBeInTheDocument();
    expect(approvalsApi.revertPrFile).not.toHaveBeenCalled();
  });

  it('offers a moved file’s source writer Approve but neither Decline nor Revert file…', async () => {
    // They may approve the move (the source's consent) but not write where it
    // lands, and declining restores that path: the route would answer 403.
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ viewerCanApprove: true, viewerApprovalLeavesWaiting: true, viewerCanDecline: false })]),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Approve this file' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Decline this file' })).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByTitle('Docs/a.md'));
    expect(screen.queryByRole('menuitem', { name: 'Revert file…' })).not.toBeInTheDocument();
  });

  it('offers a moved file’s destination writer Decline alone, at the row’s right edge, before the source is settled', async () => {
    // They may write where it lands, so declining is theirs; approving waits
    // on the previous path's owners. With no Approve beside it, Decline takes
    // the right edge itself.
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ viewerCanApprove: false, viewerCanDecline: true })]),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    const decline = await screen.findByRole('button', { name: 'Decline this file' });
    expect(screen.queryByRole('button', { name: 'Approve this file' })).not.toBeInTheDocument();
    expect(decline).toHaveClass('ml-auto');
  });

  it('offers no Decline to a viewer who cannot approve the file', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(detailWith([approval({})]));
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    await screen.findByText('Waiting on Admin');
    expect(screen.queryByRole('button', { name: 'Decline this file' })).not.toBeInTheDocument();
  });

  /**
   * Delete is the author's verb as much as the admin's. The dialog asks the
   * server one question — `viewerCanDelete` — so these tests never encode
   * "is this an admin"; that decision lives on the server, beside the DELETE
   * route that enforces it.
   */
  it('shows Delete request whenever the server says the viewer may delete, arms, then deletes and resolves', async () => {
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({})]),
      // An author with no admin rights: exactly the case that used to see
      // nothing here.
      viewerCanBypassMerge: false,
      viewerCanDelete: true,
      viewerIsAuthor: true,
    });
    cancelApi.deleteChangeRequest.mockResolvedValue(undefined);
    const onResolved = vi.fn();
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={onResolved} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete request' }));
    // Nothing sent yet — the armed second click is the verdict.
    expect(cancelApi.deleteChangeRequest).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: `Really delete request and branch ${CR.branch}?` }),
    );
    await waitFor(() => expect(cancelApi.deleteChangeRequest).toHaveBeenCalledWith(12));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('closed'));
  });

  it('shows no Delete request when the server says the viewer may not delete', async () => {
    // A signed-in stranger, or an owner of every changed file: they may
    // decline, never destroy.
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({})]),
      viewerCanDelete: false,
      viewerIsAuthor: false,
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    await screen.findByText('Waiting on Admin');
    expect(screen.queryByRole('button', { name: 'Delete request' })).not.toBeInTheDocument();
  });

  it('an admin reads exactly the wording the author reads', async () => {
    // Same request, same branch, different viewer: the sentence must not
    // change with who is looking — only with which branch is at stake.
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({})]),
      viewerCanBypassMerge: true,
      viewerCanDelete: true,
      viewerIsAuthor: false,
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete request' }));
    expect(
      screen.getByRole('button', { name: `Really delete request and branch ${CR.branch}?` }),
    ).toBeInTheDocument();
  });

  it('names a draft branch in the armed confirmation', async () => {
    const named = { ...CR, branch: 'juan/fix-copy' } as PullRequestSummary;
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({})]),
      branch: 'juan/fix-copy',
      viewerCanDelete: true,
      viewerIsAuthor: true,
    });
    render(<ChangeRequestDialog cr={named} onClose={() => {}} onResolved={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete request' }));
    // The branch is about to be removed for good; the confirmation says which.
    expect(
      screen.getByRole('button', { name: 'Really delete request and branch juan/fix-copy?' }),
    ).toBeInTheDocument();
  });

  it('keeps the generic wording for a platform-made suggestions branch', async () => {
    // The author never chose `suggestions/ali/...`; the platform did. Naming it
    // would ask them to confirm a path they cannot recognise.
    const suggested = { ...CR, branch: 'suggestions/ali/notes' } as PullRequestSummary;
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({})]),
      branch: 'suggestions/ali/notes',
      viewerCanDelete: true,
      viewerIsAuthor: true,
    });
    render(<ChangeRequestDialog cr={suggested} onClose={() => {}} onResolved={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete request' }));
    expect(
      screen.getByRole('button', { name: 'Really delete request and branch?' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/suggestions\/ali\/notes\?/)).not.toBeInTheDocument();
  });

  it('Keep disarms without sending anything', async () => {
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({})]),
      viewerCanDelete: true,
      viewerIsAuthor: true,
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    // Back to the unarmed label, and nothing was asked of the server.
    expect(await screen.findByRole('button', { name: 'Delete request' })).toBeInTheDocument();
    expect(cancelApi.deleteChangeRequest).not.toHaveBeenCalled();
  });

  it('reports the server’s refusal in the dialog and leaves the request alone', async () => {
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({})]),
      viewerCanDelete: true,
      viewerIsAuthor: true,
    });
    // Applied between opening the dialog and confirming.
    cancelApi.deleteChangeRequest.mockRejectedValue(
      new Error('This change request has already been applied.'),
    );
    const onResolved = vi.fn();
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={onResolved} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete request' }));
    fireEvent.click(
      screen.getByRole('button', { name: `Really delete request and branch ${CR.branch}?` }),
    );
    expect(
      await screen.findByText('This change request has already been applied.'),
    ).toBeInTheDocument();
    // The dialog stays open — nothing was removed, so nothing is resolved.
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('still offers Delete on a request stuck on a conflict', async () => {
    // The stuck request is the one its author most wants to throw away and
    // propose again, which is why the button is no longer hidden while the
    // dialog is blocked. Reached the way the dialog really reaches it: the
    // auto-update on open is refused as conflicting. `needsUpdate` is what
    // starts that update (the target moved in a file this request changes);
    // `behind` alone, the target having moved anywhere, no longer does.
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({})]),
      behind: true,
      needsUpdate: true,
      viewerCanUpdate: true,
      viewerCanDelete: true,
      viewerIsAuthor: true,
    });
    mergeApi.refreshChangeRequestFromTarget.mockRejectedValue(
      new GitApiError(409, 'conflicts', { kind: 'change-request-conflicts' }),
    );
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);

    // The blocked state is on screen…
    expect(await screen.findByText(/Nothing changes for anyone until/)).toBeInTheDocument();
    // …and Delete is there with it, armed wording intact.
    fireEvent.click(await screen.findByRole('button', { name: 'Delete request' }));
    expect(
      screen.getByRole('button', { name: `Really delete request and branch ${CR.branch}?` }),
    ).toBeInTheDocument();
  });

  it('points the author at Delete when nothing is left to change, and names them for everyone else', async () => {
    const empty = {
      ...detailWith([]),
      files: [],
      approvals: [],
      viewerCanDelete: true,
    };
    detailMock.fetchPrDetail.mockResolvedValue({ ...empty, viewerIsAuthor: true });
    const { unmount } = render(
      <ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />,
    );
    // Withdraw is not in this dialog; Delete is, right below this sentence.
    expect(await screen.findByText(/You can delete it below\./)).toBeInTheDocument();
    expect(screen.queryByText(/can withdraw it/)).not.toBeInTheDocument();
    unmount();

    detailMock.fetchPrDetail.mockResolvedValue({ ...empty, viewerIsAuthor: false });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    // Third person, first name only — the author is who can clear it up.
    expect(await screen.findByText(/Ali can delete it\./)).toBeInTheDocument();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows inline Markdown in the preview and expands to the full layout when it overflows', async () => {
    let measure: () => void = () => {};
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        measure = callback;
      }
      observe = vi.fn();
      disconnect = disconnect;
    });
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({ isApproved: true })]),
      body: [
        '```\nfirst line\nsecond line\n```',
        '## A **reading deck**',
        '- Review `SKILL.md`',
        '> *A note*',
        '| Name |\n| --- |\n| Guide |',
        '![Diagram](https://example.com/diagram.png)',
        'A claim[^1]\n\n[^1]: The note',
      ].join('\n\n'),
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    const code = await screen.findByText('first line second line', { selector: 'code' });
    const preview = code.closest<HTMLDivElement>('.truncate')!;
    const row = preview.parentElement!;
    const quote = row.closest('blockquote')!;
    // The one-line view renders Markdown inline: no block layout, no images,
    // and no footnote section breaking the row.
    expect(preview.querySelector('p,h2,ul,li,pre,blockquote,table,tr,td,img,section')).toBeNull();
    expect(within(preview).getByText('reading deck', { selector: 'strong' })).toBeInTheDocument();
    expect(within(preview).getByText('SKILL.md', { selector: 'code' })).toBeInTheDocument();
    expect(within(preview).getByText('A note', { selector: 'em' })).toBeInTheDocument();
    expect(within(preview).getByText('The note', { selector: 'span' })).toBeInTheDocument();
    // The footnote section's heading is for screen readers only, in the row too.
    expect(within(preview).getByText('Footnotes')).toHaveClass('sr-only');
    expect(preview).toHaveTextContent('Diagram');

    const readMore = () => within(quote).queryByRole('button', { name: 'Read more' });
    let rowWidth = 100;
    Object.defineProperty(row, 'clientWidth', { get: () => rowWidth });
    Object.defineProperty(preview, 'scrollWidth', { value: 120 });
    act(() => measure());
    expect(readMore()).toBeInTheDocument();
    rowWidth = 120;
    act(() => measure());
    expect(readMore()).not.toBeInTheDocument();
    rowWidth = 100;
    act(() => measure());
    fireEvent.click(readMore()!);
    expect(disconnect).toHaveBeenCalled();
    expect(quote.querySelector('.truncate')).toBeNull();
    expect(quote.querySelector('pre')).toHaveTextContent('first line second line');
    expect(within(quote).getByRole('heading', { name: 'A reading deck' })).toBeInTheDocument();
    expect(within(quote).getByText('SKILL.md', { selector: 'code' }).closest('li')).toHaveTextContent('Review SKILL.md');
    expect(within(quote).getByRole('table')).toBeInTheDocument();
    expect(quote).toHaveTextContent('Diagram');
    expect(quote.querySelector('img')).toBeNull();
    // The dialog body scrolls as a whole; the expanded description no longer
    // owns a scroll region of its own.
    expect(quote).not.toHaveClass('overflow-y-auto');

    fireEvent.click(within(quote).getByRole('button', { name: 'Hide' }));
    expect(quote.querySelector('.truncate')).not.toBeNull();
  });

  it('renders no raw HTML, no javascript URLs, and opens safe links in a new tab', async () => {
    let measure: () => void = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        measure = callback;
      }
      observe = vi.fn();
      disconnect = vi.fn();
    });
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({ isApproved: true })]),
      body: [
        '<img src=x onerror=alert(1)>',
        '[Unsafe](javascript:void(0))',
        '[Safe guide](https://example.com/guide)',
      ].join('\n\n'),
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    const preview = (await screen.findByText('Safe guide')).closest('.truncate')!;
    const row = preview.parentElement!;
    const rowWidth = 100;
    Object.defineProperty(row, 'clientWidth', { get: () => rowWidth });
    Object.defineProperty(preview, 'scrollWidth', { value: 120 });
    act(() => measure());
    const quote = row.closest('blockquote')!;
    fireEvent.click(within(quote).getByRole('button', { name: 'Read more' }));

    // Raw HTML never renders: the pipeline drops it rather than escaping it
    // into the text.
    expect(quote.querySelector('img')).toBeNull();
    // A javascript: URL is stripped from the href; the label stays.
    const unsafe = within(quote).getByText('Unsafe', { selector: 'a' });
    expect(unsafe.getAttribute('href')).not.toMatch(/^javascript:/);
    // A safe external link keeps its address and opens in a new tab.
    const safe = within(quote).getByText('Safe guide', { selector: 'a' });
    expect(safe).toHaveAttribute('href', 'https://example.com/guide');
    expect(safe).toHaveAttribute('target', '_blank');
    expect(safe).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('brings an apply refusal into view', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ isApproved: true })]),
    );
    mergeApi.mergePullRequest.mockRejectedValue(new GitApiError(500, 'The merge failed on the server.'));
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply changes' }));
    // The refusal banner sits in the scroll body, above the files; a reader
    // who clicked Apply while scrolled down would never see it on their own.
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('brings the blocked banner into view when the merge refuses with conflicts', async () => {
    around.bus = makeFakeBus();
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ isApproved: true })]),
    );
    mergeApi.mergePullRequest.mockResolvedValue({ status: 'merging', number: CR.number });
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(mergeApi.mergePullRequest).toHaveBeenCalled());
    // The conflict answer arrives on the event bus, not as a rejection: it
    // routes to the blocked banner, not to an error.
    act(() => {
      (around.bus as ReturnType<typeof makeFakeBus>).emit({
        kind: 'change-request-merge-failed',
        forUserId: 'abc',
        number: CR.number,
        reason: 'Merge refused: conflicts',
        conflicts: true,
        at: new Date().toISOString(),
      });
    });
    expect(await screen.findByRole('alert')).toHaveTextContent("Can't apply");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('a short description is just the line — no pointless Read more', async () => {
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({ isApproved: true })]),
      body: 'Fixes a\ntypo.',
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    await screen.findByText('Fixes a typo.');
    expect(screen.queryByRole('button', { name: 'Read more' })).not.toBeInTheDocument();
  });

  it('keeps a link in the one-line preview clickable', async () => {
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({ isApproved: true })]),
      body: 'See [the guide](https://example.com/guide) first.',
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    // A link that fits its row never overflows, so the preview is the only
    // place this link exists — flattening it to text would strand it.
    const link = await screen.findByRole('link', { name: 'the guide' });
    expect(link).toHaveAttribute('href', 'https://example.com/guide');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByRole('button', { name: 'Read more' })).not.toBeInTheDocument();
  });

  it('keeps a same-page anchor on the page — a footnote scrolls instead of opening a new tab', async () => {
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([approval({ isApproved: true })]),
      body: 'A claim that needs a source[^1].\n\n[^1]: The source says otherwise.',
    });
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    const samePage = (await screen.findAllByRole('link')).filter((link) =>
      (link.getAttribute('href') ?? '').startsWith('#'),
    );
    // The footnote reference and its back-reference both point inside this page.
    expect(samePage.length).toBeGreaterThan(0);
    for (const link of samePage) expect(link).not.toHaveAttribute('target');
    // The one-line view flattens the footnote section, but its targets keep their ids.
    for (const link of samePage) expect(document.getElementById(decodeURIComponent(link.getAttribute('href')!.slice(1)))).not.toBeNull();
  });

  it('bounds the fixed header text and the waiting line, so the files and the verdict stay reachable', async () => {
    detailMock.fetchPrDetail.mockResolvedValue({
      ...detailWith([
        approval({
          path: 'Docs/a.md',
          eligibleApprovers: { roles: Array.from({ length: 15 }, (_, i) => `Team ${i}`), users: [] },
        }),
        approval({
          path: 'Docs/b.md',
          eligibleApprovers: { roles: Array.from({ length: 15 }, (_, i) => `Group ${i}`), users: [] },
        }),
      ]),
      title: 'A'.repeat(256),
      viewerCanDelete: true,
    });
    render(
      <AuthContext.Provider
        value={{ user: { id: 'u1', email: 'olga@bevel.software', name: 'Olga' } } as never}
      >
        <ChangeRequestDialog cr={{ ...CR, title: 'A'.repeat(256) }} onClose={() => {}} onResolved={() => {}} />
      </AuthContext.Provider>,
    );

    // The header text (label, title, author line) is one bounded region.
    const title = await screen.findByRole('heading', { name: 'A'.repeat(256) });
    const headerText = title.closest('div')!;
    expect(headerText).toHaveClass('max-h-[25vh]');
    expect(headerText).toHaveClass('overflow-y-auto');
    // The close verb sits beside it, never inside the scroll region.
    expect(headerText).not.toContainElement(screen.getByRole('button', { name: 'Close change request' }));

    // Thirty waiting names wrap; the line they fill is bounded, and the
    // verdict row with the destructive verb stays outside it.
    const waiting = await screen.findByText(/Waiting on Team 0/);
    const waitingBlock = waiting.closest('div')!;
    expect(waitingBlock).toHaveClass('max-h-[20vh]');
    expect(waitingBlock).toHaveClass('overflow-y-auto');
    expect(waitingBlock).not.toContainElement(screen.getByRole('button', { name: 'Delete request' }));
    // The files remain on screen under the bounded header.
    expect(screen.getByRole('tree', { name: 'Files in this change request' })).toBeInTheDocument();
  });

  it('offers no verbs to a viewer who cannot approve the file', async () => {
    detailMock.fetchPrDetail.mockResolvedValue(detailWith([approval({})]));
    render(<ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />);
    await screen.findByText('Waiting on Admin');
    expect(screen.queryByRole('button', { name: 'Accept file' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revert file' })).not.toBeInTheDocument();
  });
});

/**
 * The bytes of an image in a change request live on the request's branch, and
 * a screenshot the request adds is not in the checked-out tree at all. The
 * dialog passes no resolver, so the viewer names each image instead of
 * showing another revision's copy (`?ref=` in TODOS.md is the way to show it).
 */
describe('ChangeRequestDialog: images in a markdown diff', () => {
  it("names a workspace image the request adds instead of showing the checked-out tree's copy", async () => {
    detailMock.fetchPrDetail.mockResolvedValue(
      detailWith([approval({ path: 'Docs/a.md', isApproved: true })]),
    );
    vi.mocked(readFileOnBranch).mockImplementation(async (branch: string) =>
      branch === CR.branch ? 'text\n\n![Shot](./assets/shot.png)\n' : 'text\n',
    );
    try {
      const { container } = render(
        <ChangeRequestDialog cr={CR} onClose={() => {}} onResolved={() => {}} />,
      );
      expect(
        await screen.findByRole('img', { name: /Image not shown: \.\/assets\/shot.png/ }),
      ).toBeInTheDocument();
      expect(container.querySelector('img')).toBeNull();
    } finally {
      vi.mocked(readFileOnBranch).mockImplementation(async () => 'branch copy');
    }
  });
});
