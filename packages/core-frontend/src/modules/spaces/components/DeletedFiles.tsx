import { useCallback, useEffect, useState } from 'react';
import { Banner, Button } from '../../../shared/components';
import { formatRelativeTime } from '../../../lib/utils';
import { listDeletedFiles, restoreDeletedFile, type DeletedFile } from '../services/spaces.api';

/**
 * The files deleted from a space kept in the database that can still be
 * brought back. A space with a repository has them in its git history. A
 * restored file returns where it was, with its versions.
 */
export function DeletedFiles({ spaceId }: { spaceId: string }) {
  const [deleted, setDeleted] = useState<DeletedFile[] | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(
    () => listDeletedFiles(spaceId).then(setDeleted, () => setRefusal('The deleted files could not be read. Try again.')),
    [spaceId],
  );
  useEffect(() => {
    void read();
  }, [read]);

  async function restore(id: string) {
    setBusy(true);
    setRefusal(null);
    try {
      await restoreDeletedFile(spaceId, id);
      await read();
    } catch (err) {
      setRefusal(err instanceof Error ? err.message : 'The file could not be brought back. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {refusal && (
        <Banner role="alert" tone="danger" className="mb-3">
          {refusal}
        </Banner>
      )}
      {deleted?.length === 0 && <p className="text-ui text-ink-faint">Nothing deleted here can be brought back.</p>}
      {deleted && deleted.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-lg border border-line px-3.5 py-2 text-ui" data-testid="deleted-files">
          {deleted.map((file) => (
            <li key={file.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-ink-muted">{file.path}</span>
              <span className="text-meta text-ink-faint">deleted {formatRelativeTime(file.removedAt)}</span>
              <Button size="sm" disabled={busy} onClick={() => void restore(file.id)}>
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
