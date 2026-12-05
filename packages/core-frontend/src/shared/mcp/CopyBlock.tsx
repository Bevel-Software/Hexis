import { SnippetBlock } from './SnippetBlock';

/**
 * A read-only value in a field, with a copy button: for values handed over
 * one by one to fill a form elsewhere (credentials, a token).
 *
 * A presentation of `SnippetBlock` (its field variant), so a copy here is
 * answered the way every snippet's is: the checkmark, the live region, and a
 * refusal that stays said with the text selected. Kept under this name, path
 * and props because code outside this package renders it directly.
 */
export function CopyBlock({
  label,
  value,
  rows,
}: {
  label: string | null;
  value: string;
  rows: number;
}) {
  return (
    <SnippetBlock
      label={label ?? undefined}
      value={value}
      rows={rows}
      copyLabel={label ? `Copy: ${label}` : 'Copy to clipboard'}
    />
  );
}
