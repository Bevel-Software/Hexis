import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * `text-*` is ambiguous: it is BOTH the font-size namespace and the
 * text-colour namespace. tailwind-merge resolves that with a built-in list of
 * Tailwind's own scale names — which does not include ours.
 *
 * Untaught, it classifies a custom size like `text-ui` as a COLOUR, decides it
 * conflicts with `text-ink-muted`, and silently drops the colour:
 *
 *   cn('text-ink-muted', 'text-ui')  ->  'text-ui'      // colour lost
 *
 * That is a silent, app-wide text-colour bug the moment a primitive composes a
 * size and a colour, which every one of them does. Declaring the design
 * system's scales here is what makes `cn()` safe to build primitives on.
 *
 * Keep these in sync with `src/shared/theme/tokens.css`.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      // font sizes — see `--text-*` in tokens.css
      text: [
        'micro',
        'label',
        'meta',
        'detail',
        'ui',
        'body',
        'strong',
        'lede',
        'title',
        'head',
        'display-sm',
        'display',
      ],
      // semantic colours — see `--color-*` in tokens.css
      color: [
        'canvas',
        'sidebar',
        'surface',
        'surface-hover',
        'sunken',
        'ink',
        'ink-muted',
        'ink-faint',
        'line',
        'line-strong',
        'hover',
        'accent',
        'accent-hover',
        'ok',
        'ok-soft',
        'wait',
        'wait-soft',
        'wait-dot',
        'urgent',
        'urgent-soft',
        'danger',
        'danger-soft',
        'mark-del',
        'mark-ins',
        'scrim',
      ],
      shadow: ['overlay', 'card'],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Hide the extension in display labels. Dot-prefixed names (.env, .gitignore)
// keep their full name. Compound suffixes (foo.test.ts) only lose the final part.
export function stripExtension(filename: string): string {
  const lastDot = filename.lastIndexOf('.');
  if (lastDot <= 0) return filename;
  return filename.slice(0, lastDot);
}

export function getFileExtension(filename: string): string {
  const lastDot = filename.lastIndexOf('.');
  if (lastDot <= 0) return '';
  return filename.slice(lastDot + 1).toLowerCase();
}

/**
 * Human-readable relative time ("2h ago", "3d ago"). Falls back to an absolute
 * date past ~a month, where "5w ago" stops meaning anything.
 *
 * THE relative-time formatter, not one of several: a file-history entry, a
 * document rail, an API key's last use and a connection check all answer the
 * same question, and per-surface copies drift — "2h ago" beside "2 hr ago" for
 * the same instant, one flooring where the other rounds. Anything that needs a
 * different WORD for a missing timestamp supplies its own around this ('' comes
 * back for nothing to format), rather than a second dialect for the times it
 * can format.
 *
 * Accepts what the surfaces actually hold: an ISO string from the API, epoch
 * milliseconds from a browser-side record, or a `Date`. Anything unparseable
 * formats as '' — a caller's fallback word beats echoing a malformed value.
 *
 * Counted from the current time by default. A caller that was itself handed
 * a moment passes it as `now` (epoch milliseconds), so everything it words
 * is counted from that one moment.
 */
export function formatRelativeTime(at: string | number | Date | null | undefined, now: number = Date.now()): string {
  if (at === null || at === undefined || at === '') return '';
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const diffMs = now - d.getTime();
  const absolute = () =>
    d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  if (diffMs < 0) return absolute();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return absolute();
}

