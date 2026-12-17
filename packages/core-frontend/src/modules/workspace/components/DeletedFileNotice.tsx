import { useEffect, useState } from 'react';
import { Button } from '../../../shared/components';
import { useCopyFeedback } from '../../../shared/mcp';
import { formatRelativeTime } from '../../../lib/utils';
import { branchLabel } from '../../spaces';
import type { DeletedBy } from '../state/workspace.context';
import { ErrorScreen } from './ErrorScreen';

/**
 * "This file was deleted": someone else deleted the file on screen. The same
 * frame as "File not found". With unsaved edits, the edited text stays on
 * screen with Copy edits beside Close, because the page is the only place
 * those edits exist.
 *
 * One notice for the Knowledge file page and for the skill and tool pages in
 * Skills & Tools; each caller says what Close does.
 */
export function DeletedFileNotice({
  fileName,
  branch,
  deletedBy,
  edits,
  onClose,
}: {
  fileName: string;
  branch: string;
  deletedBy: DeletedBy;
  /** The unsaved edits, or null when there are none. */
  edits: string | null;
  onClose: () => void;
}) {
  const { status, copy } = useCopyFeedback();
  // Drawn again each minute, so a notice left open does not keep saying
  // "just now".
  const [, redraw] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => redraw((n) => n + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return (
    // The padding is for the skill and tool pages, whose column is only as
    // tall as its content: there the notice sits below the header instead of
    // against it. On the file page it stays centred.
    <div className="h-full py-16">
      <ErrorScreen title="This file was deleted">
        {/* The notice can replace a page the person is reading: the sentence
            is announced, the edits below it are not read out whole. The time
            is outside the alert, so its redraw each minute is not announced
            again. */}
        <p className="text-ui text-ink-muted">
          <span role="alert">
            <span className="font-mono text-ink">{fileName}</span> was deleted from{' '}
            <span className="font-mono text-ink">{branchLabel(branch)}</span>
            {deletedBy.name ? ` by ${deletedBy.name}` : '.'}
          </span>
          {deletedBy.name && ` ${formatRelativeTime(deletedBy.at)}.`}
        </p>
        {edits !== null && (
          <div className="space-y-2 text-left">
            <p className="text-ui text-ink">Your unsaved edits exist only here. Copy them before you close.</p>
            <pre
              aria-label="Your unsaved edits"
              className="max-h-48 select-text overflow-auto whitespace-pre-wrap rounded-md border border-line bg-sunken p-3 font-mono text-detail text-ink"
            >
              {edits}
            </pre>
          </div>
        )}
        <div className="flex justify-center gap-2">
          {edits !== null && (
            <Button variant="outline" onClick={() => void copy(edits)}>
              Copy edits
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>Close</Button>
        </div>
        {/* Always there, so a second copy is announced again. */}
        <p role="status" className="text-meta text-ink-faint">
          {status === 'copied' ? 'Edits copied.' : status === 'failed' ? "Couldn't copy: select the text above instead." : ''}
        </p>
      </ErrorScreen>
    </div>
  );
}
