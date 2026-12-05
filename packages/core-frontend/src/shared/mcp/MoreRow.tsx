import type { DetailsHTMLAttributes, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../lib/utils';

/**
 * How a closed row looks: a line of text inside a view, or a card on a page
 * (a card that is its title until it is opened).
 */
const VARIANT = {
  inline: {
    details: 'text-detail text-ink-muted',
    summary: 'gap-1 hover:text-ink',
    chevron: 13,
    chevronClass: '',
    body: 'mt-2 space-y-2',
  },
  card: {
    details: 'rounded-lg border border-line bg-surface',
    summary: 'gap-2 rounded-lg px-4 py-3 text-ui font-semibold text-ink hover:bg-hover',
    chevron: 14,
    chevronClass: 'text-ink-faint',
    body: 'px-4 pb-4',
  },
} as const;

/**
 * A closed row: something only some readers need, waiting until asked for.
 * Another way in, a second place a key goes, what to do when it fails, a
 * page's optional task. Every row that opens on External agent access and in
 * the connect-your-agent picker is this component: one arrow, turned a
 * quarter when the row is open, before the title on an inline row and at the
 * right edge of a card.
 */
export function MoreRow({
  summary,
  group,
  variant = 'inline',
  className,
  children,
  ...rest
}: {
  summary: ReactNode;
  /**
   * Rows that share a group close each other: opening one shuts the rest
   * (the browser's exclusive accordion, `<details name>`), so at most one
   * row of a group is open at a time.
   */
  group?: string;
  variant?: keyof typeof VARIANT;
  /** Spacing belongs to the caller, on the row itself. */
  className?: string;
  children: ReactNode;
} & Omit<DetailsHTMLAttributes<HTMLDetailsElement>, 'name' | 'className' | 'children'>) {
  const v = VARIANT[variant];
  const arrow = (
    <ChevronRight
      size={v.chevron}
      aria-hidden
      className={cn('flex-none transition-transform group-open/more:rotate-90', v.chevronClass)}
    />
  );
  return (
    <details {...rest} name={group} className={cn('group/more', v.details, className)}>
      <summary
        className={cn(
          'flex cursor-pointer list-none items-center transition-colors [&::-webkit-details-marker]:hidden',
          v.summary,
        )}
      >
        {variant === 'card' ? (
          <>
            <span className="flex min-w-0 flex-1 items-center gap-2">{summary}</span>
            {arrow}
          </>
        ) : (
          <>
            {arrow}
            {summary}
          </>
        )}
      </summary>
      <div className={v.body}>{children}</div>
    </details>
  );
}
