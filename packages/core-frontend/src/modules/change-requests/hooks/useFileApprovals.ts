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
 * the box under the file answers whether the viewer already said yes from the
 * dialog's own data. Read when the page opens, and again whenever something
 * moved a request ({@link subscribePrStale}) or the caller asks (`reload`,
 * after the dialog closes); an approval given in another tab shows at the
 * next of those. An approval recorded
 * from the page is folded in from the server's own answer.
 */
export function useFileApprovals(crs: PullRequestSummary[], path: string): FileApprovals {
  // Tolerant read (not useAuth), as the dialog does: the email only decides
  // whether an approval is the viewer's own.
  const viewerEmail = useContext(AuthContext)?.user?.email ?? '';
  const [epoch, setEpoch] = useState(0);
  useEffect(() => subscribePrStale(() => setEpoch((e) => e + 1)), []);

  /** The requests touching `path`, as a key: a new array of the same requests reads nothing again. */
  const wanted = crs
    .filter((c) => c.touchedNodePaths.includes(path))
    .map((c) => c.number)
    .join(',');
  /** One generation of reads: another file, other requests, or a reload start a new one. */
  const key = `${epoch}|${path}|${wanted}`;

  /**
   * The lists are held with the generation they belong to, so a list read for
   * another file or before a reload is never shown as this one's.
   */
  const [held, setHeld] = useState<{ key: string; lists: Map<number, FileApprovalState[]> }>({
    key: '',
    lists: new Map(),
  });
  const put = useCallback((k: string, crNumber: number, approvals: FileApprovalState[]) => {
    setHeld((h) => ({ key: k, lists: new Map(h.key === k ? h.lists : []).set(crNumber, approvals) }));
  }, []);

  /**
   * A read of an earlier generation must not land, nor a read that started
   * before the server's answer to an approval or an Undo was recorded: it
   * would put the older state back.
   */
  const liveKey = useRef(key);
  const recorded = useRef<Set<number>>(new Set());
  useEffect(() => {
    liveKey.current = key;
    recorded.current = new Set();
    for (const n of wanted ? wanted.split(',').map(Number) : []) {
      fetchPrDetail(n)
        .then((detail) => {
          if (liveKey.current !== key || recorded.current.has(n)) return;
          put(key, n, detail.approvals);
        })
        // A failed read leaves the request unknown — the box then claims
        // neither approved nor waiting, and its press reads the server afresh.
        .catch(() => undefined);
    }
  }, [key, wanted, put]);

  const record = useCallback(
    (crNumber: number, approvals: FileApprovalState[]) => {
      recorded.current.add(crNumber);
      put(liveKey.current, crNumber, approvals);
    },
    [put],
  );

  const undo = useCallback(
    async (crNumber: number) => {
      record(crNumber, await unapprovePrFile(crNumber, path));
    },
    [path, record],
  );

  const approvalOf = useCallback(
    (crNumber: number) => {
      const list = held.key === key ? held.lists.get(crNumber) : undefined;
      return list === undefined ? undefined : fileApprovalOf(list, path, viewerEmail);
    },
    [held, key, path, viewerEmail],
  );

  const reload = useCallback(() => setEpoch((e) => e + 1), []);

  return { approvalOf, record, undo, reload };
}
