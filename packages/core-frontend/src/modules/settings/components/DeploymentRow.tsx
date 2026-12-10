import { useContext, useEffect, useId, useState, type ReactNode } from 'react';
import { MoreRow } from '../../../shared/mcp';
import { cn } from '../../../lib/utils';
import type { RowStatusText } from '../../setup';
import { RowArrival } from '../row-arrival';

/**
 * One section of the Deployment page as a closed row: its title and one
 * status until it is opened, the section itself once it is. Every row of the
 * page shares one group, so opening one closes the one that was open (the
 * browser's exclusive accordion, as on External agent access). A row shown on
 * another page joins that page's group (`group`) and takes its spacing from
 * it (`className`).
 *
 * While a row is open its head is the title and the arrow only: the status
 * describes what is saved, and beside the fields that change it, it read as
 * a menu of that value. A row whose `id` the address names (`#marketplace`)
 * arrives open and in view, as does a row its page opens on arrival
 * (`arrivesOpen`), which then wins over the anchor.
 */
export function DeploymentRow({
  id,
  title,
  status,
  children,
  testId,
  arrivesOpen = false,
  group = 'deployment',
  className,
}: {
  /** The anchor that opens this row from a link. */
  id?: string;
  title: string;
  /** Absent while the section has not said yet (its state is still loading). */
  status?: RowStatusText | null;
  children: ReactNode;
  testId?: string;
  /**
   * The page opens this row on arrival, whatever the address names: what the
   * address carries is answered here. Its rows are told by `RowArrival`.
   */
  arrivesOpen?: boolean;
  /** The rows this one closes and is closed by: the Deployment page's, unless its page names its own. */
  group?: string;
  className?: string;
}) {
  // Read once, at mount: the address names a row on arrival, not on every render.
  /** The row is named by its title alone: the status is what it says, not what it is. */
  const titleId = useId();
  const claimed = useContext(RowArrival);
  const [named] = useState(
    () => arrivesOpen || (!claimed && id !== undefined && window.location.hash === `#${id}`),
  );

  useEffect(() => {
    // The row mounts after the page's data loads, long after the browser would
    // have looked for the anchor, so it brings itself into view. By id: the
    // row takes no ref; by its title's, since a row opened by its page has no anchor.
    if (named) document.getElementById(titleId)?.closest('details')?.scrollIntoView?.({ block: 'start' });
  }, [named, titleId]);

  return (
    <MoreRow
      variant="card"
      group={group}
      id={id}
      open={named || undefined}
      data-testid={testId}
      aria-labelledby={titleId}
      className={cn('scroll-mt-3', className)}
      onToggle={(event) => {
        // A taller row above may just have closed, moving this one up and
        // perhaps out of the window: its head is brought back into view.
        const details = event.currentTarget;
        if (details.open) details.querySelector('summary')?.scrollIntoView?.({ block: 'nearest' });
      }}
      summary={
        // From `sm` up the status sits at the right of the title while it fits
        // there. One that does not wraps onto its own line under the title,
        // from the left (`justify-between` starts a line's only item at its
        // start), so a long status never squeezes the title.
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-3">
          <span id={titleId} className="min-w-0">
            {title}
          </span>
          {status && (
            <span
              data-testid="row-status"
              className={cn(
                'flex min-w-0 items-start gap-1.5 text-meta font-normal group-open/more:hidden',
                status.danger ? 'font-medium text-danger' : status.waits ? 'text-ink' : 'text-ink-muted',
              )}
            >
              {status.waits && (
                <span
                  aria-hidden
                  data-testid="row-status-dot"
                  className="mt-1.5 inline-block h-1.5 w-1.5 flex-none rounded-full bg-wait"
                />
              )}
              <span className="min-w-0 [overflow-wrap:anywhere]">{status.text}</span>
            </span>
          )}
        </span>
      }
    >
      {children}
    </MoreRow>
  );
}
