import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { FileApprovalState, PullRequestSummary } from '@bevel-software/platform-shared';
import { fetchPrDetail, unapprovePrFile } from '../../pr';
import { AuthContext } from '../../auth';
import { subscribePrStale } from '../../../core/events';
import { fileApprovalOf, type FileApproval } from '../utils/approval';

export interface FileApprovals {
  /**
   * Where `path` stands in request `crNumber`, as the server records it:
   * `undefined` while the read is in flight or after it failed (nothing is
   * known, so a box claims nothing), `null` when the file is not approved,
   * else who approved it and how many other files the request still waits on.
   */
  approvalOf(crNumber: number): FileApproval | null | undefined;
  /** A fresher list the caller got from the server (an approval it recorded). */
  record(crNumber: number, approvals: FileApprovalState[]): void;
  /** Take back the viewer's own approval of `path`. Rejects with the server's refusal. */
  undo(crNumber: number): Promise<void>;
  /** Read every request again: approvals may have been given where this page cannot hear it (the dialog). */
  reload(): void;
}

/**
 * Each open request's per-file approvals, read for the file a page shows —
 * the same `approvals` the request dialog renders "Approved – Undo" from, so
 * the box under the file and the dialog never disagree about whether the
 * viewer already said yes. Read when the page opens, and again whenever
 * something moved a request ({@link subscribePrStale}); an approval recorded
 * from the page is folded in from the server's own answer.
 */
export function useFileApprovals(crs: PullRequestSummary[], path: string): FileApprovals {
  // Tolerant read (not useAuth), as the dialog does: the email only decides
  // whether an approval is the viewer's own.
  const viewerEmail = useContext(AuthContext)?.user?.email ?? '';
  const [lists, setLists] = useState<Map<number, FileApprovalState[]>>(new Map());
  const [epoch, setEpoch] = useState(0);
  useEffect(() => subscribePrStale(() => setEpoch((e) => e + 1)), []);

  /** The requests touching `path`, as a key: a new array of the same requests reads nothing again. */
  const wanted = crs
    .filter((c) => c.touchedNodePaths.includes(path))
    .map((c) => c.number)
    .join(',');

  /**
   * Reads of an earlier generation (another file, an older epoch) must not
   * land, nor a read that started before the server's answer to an approval
   * or an Undo was recorded: it would put the older state back.
   */
  const generation = useRef(0);
  const recorded = useRef<Set<number>>(new Set());
  useEffect(() => {
    const gen = ++generation.current;
    recorded.current = new Set();
    setLists(new Map());
    for (const n of wanted ? wanted.split(',').map(Number) : []) {
      fetchPrDetail(n)
        .then((detail) => {
          if (generation.current !== gen || recorded.current.has(n)) return;
          setLists((m) => new Map(m).set(n, detail.approvals));
        })
        // A failed read leaves the request unknown — the box then claims
        // neither approved nor waiting, and its press reads the server afresh.
        .catch(() => undefined);
    }
  }, [wanted, path, epoch]);

  const record = useCallback((crNumber: number, approvals: FileApprovalState[]) => {
    recorded.current.add(crNumber);
    setLists((m) => new Map(m).set(crNumber, approvals));
  }, []);

  const undo = useCallback(
    async (crNumber: number) => {
      record(crNumber, await unapprovePrFile(crNumber, path));
    },
    [path, record],
  );

  const approvalOf = useCallback(
    (crNumber: number) => {
      const list = lists.get(crNumber);
      return list === undefined ? undefined : fileApprovalOf(list, path, viewerEmail);
    },
    [lists, path, viewerEmail],
  );

  const reload = useCallback(() => setEpoch((e) => e + 1), []);

  return { approvalOf, record, undo, reload };
}
