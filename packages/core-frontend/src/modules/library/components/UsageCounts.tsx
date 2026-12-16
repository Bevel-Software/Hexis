import { USE_MERGE_GAP_MS } from '@bevel-software/platform-shared';
import { Repeat2, Users } from 'lucide-react';
import type { SkillUsageCounts } from '../services/library.api';

const MERGE_GAP_MINUTES = USE_MERGE_GAP_MS / 60_000;

/**
 * The usage counts a card or row carries: two small numbers, spelled out in
 * the `title` for the reader who wants the sentence, and in an `sr-only`
 * span for the one who cannot hover. `Not used yet` states the zero rather
 * than showing an empty pair of counters.
 */
export function UsageCounts({ days, uses, people }: SkillUsageCounts & { days: number }) {
  const usesLabel = `${uses} ${uses === 1 ? 'use' : 'uses'} in total`;
  const summary = `${people} ${people === 1 ? 'person' : 'people'} used it, ${usesLabel}`;
  const title = `Last ${days} ${days === 1 ? 'day' : 'days'}\n${summary}.\nLoads by one agent within ${MERGE_GAP_MINUTES} minutes count as one use per skill.`;
  if (uses === 0) return <span className="text-meta text-ink-faint" title={title}>Not used yet</span>;

  return (
    <span className="inline-flex items-center gap-2.5 text-meta tabular-nums text-ink-muted" title={title}>
      <span className="sr-only">{summary}</span>
      <span className="inline-flex items-center gap-1" aria-hidden="true">
        <Users size={12} />
        <b className="font-semibold text-ink">{people}</b>
      </span>
      <span className="inline-flex items-center gap-1" aria-hidden="true">
        <Repeat2 size={12} />
        <b className="font-semibold text-ink">{uses}</b>
      </span>
    </span>
  );
}
