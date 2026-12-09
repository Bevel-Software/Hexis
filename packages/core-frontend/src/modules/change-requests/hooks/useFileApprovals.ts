import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { FileApprovalState, PullRequestSummary } from '@bevel-software/platform-shared';
import { fetchPrDetail, unapprovePrFile } from '../../pr';
import { AuthContext } from '../../auth';
import { subscribePrStale } from '../../../core/events';
import { fileApprovalOf, type FileApproval } from '../utils/approval';

export interface FileApprovals {
  /**
   * Where `path` stands in request `crNumber`, as the server last answered:
   * `undefined` until a first read of the request lands, or when it failed
   * (nothing is known, so a box claims nothing); `null` when the file is not
   * approved; else who approved it and how many files the request still waits on.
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
  /**
   * Each read holds a token, as the dialog's file reads do: only the newest
   * read of a request lands. A later read, a recorded server answer, and a
   * reload (at the moment it is asked, not at the next render) each drop the
   * tokens before them, so an older read lands on nothing instead of putting
   * the older state back.
   */
  const asked = useRef<Map<number, object>>(new Map());
  const [epoch, setEpoch] = useState(0);
  const reload = useCallback(() => {
    asked.current.clear();
    setEpoch((e) => e + 1);
  }, []);
  useEffect(() => subscribePrStale(reload), [reload]);

  /** The requests touching `path`, as a key: a new array of the same requests reads nothing again. */
  const wanted = crs
    .filter((c) => c.touchedNodePaths.includes(path))
    .map((c) => c.number)
    .join(',');
  /** When to read: another file, other requests, or a reload read every request again. */
  const key = `${epoch}|${path}|${wanted}`;

  /**
   * Each request's latest list, by request. A request's `approvals` cover all
   * of its files, so a list holds for any file of that request, and a re-read
   * replaces it only when it lands: the box keeps what it knew meanwhile
   * instead of falling back to claiming nothing.
   */
  const [lists, setLists] = useState<ReadonlyMap<number, FileApprovalState[]>>(new Map());
  const put = useCallback((crNumber: number, approvals: FileApprovalState[]) => {
    setLists((m) => new Map(m).set(crNumber, approvals));
  }, []);

  useEffect(() => {
    for (const n of wanted ? wanted.split(',').map(Number) : []) {
      const token = {};
      asked.current.set(n, token);
      fetchPrDetail(n)
        .then((detail) => {
          if (asked.current.get(n) === token) put(n, detail.approvals);
        })
        // A failed read changes nothing: a request never read stays unknown
        // (the box claims neither approved nor waiting), else the last list stays.
        .catch(() => undefined);
    }
  }, [key, wanted, put]);

  const record = useCallback(
    (crNumber: number, approvals: FileApprovalState[]) => {
      asked.current.set(crNumber, {});
      put(crNumber, approvals);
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
      const list = lists.get(crNumber);
      return list === undefined ? undefined : fileApprovalOf(list, path, viewerEmail);
    },
    [lists, path, viewerEmail],
  );

  return { approvalOf, record, undo, reload };
}
