/**
 * The grammar change-request bodies carried BEFORE a request's description
 * became the whole of its body — read once, at the first start on the release
 * that makes it so, to move what the body held in hidden markers onto the
 * request's own columns and leave the prose.
 *
 * Three things lived in a body besides what its author wrote:
 *
 * - an `## Affected owners` block `openChangeRequest` appended — the eligible
 *   approvers per changed path at the moment of opening. A snapshot nothing
 *   read back (approvers are resolved live, per file, from the access rules at
 *   the target branch) and that named every changed path to every reader;
 * - an access request's level and note, in `<!--hexis:access-request-…-->`
 *   markers. Access requests are no longer change requests, so only the
 *   markers go; a note's quoted lines stay as prose;
 * - identity markers (`<!--hexis:…-->`, `<!--bevel:…-->`) from the time a
 *   shared service account opened requests on people's behalf.
 *
 * None is written any more. This module is the one place that still knows the
 * old shape, so the cleanup and its test read the same thing.
 */

/** What an old body held, taken apart. */
export interface LegacyChangeRequestBody {
  /** The prose, with every marker and the generated block gone. */
  description: string;
  /** Whether the body held anything the new shape does not keep. */
  changed: boolean;
}

const AFFECTED_OWNERS_HEADING = '## Affected owners';
/** One line of the generated block: a changed path in backticks, an em dash, its approvers. */
const GENERATED_PATH_LINE = /^- `[^`]+` — .+$/;
/** The block's closing summary, written when more paths changed than it listed. */
const GENERATED_SUMMARY_LINE = /^…and \d+ more changed path\(s\)\. All eligible approvers across this change: /;

/**
 * Whether what follows the heading is the block `openChangeRequest` wrote and
 * nothing else: at least one path line, and every non-blank line a path line
 * or the summary. An author who wrote the heading themselves, with prose
 * under it, keeps both — the cut would otherwise take their text and the
 * ledger would record the move as done.
 */
function isGeneratedBlock(lines: string[]): boolean {
  const written = lines.filter((line) => line.trim() !== '');
  return written.length > 0 && written.every((line) => GENERATED_PATH_LINE.test(line) || GENERATED_SUMMARY_LINE.test(line));
}

/** Hexis's own hidden markers, opener or closer, and no other HTML comment: an author's own comment is prose. */
const HEXIS_MARKER = /[ \t]*<!--\s*\/?(?:hexis|bevel)[:/][\s\S]*?-->[ \t]*/g;

/** Take an old body apart. A body of the new shape comes back unchanged, `changed: false`. */
export function parseLegacyChangeRequestBody(body: string): LegacyChangeRequestBody {
  let text = body;

  // The generated block starts at the LAST line reading exactly the heading
  // and runs to the end — it was appended after everything the author wrote.
  const lines = text.split('\n');
  // Cut only when what follows IS that block: the heading alone proves nothing.
  const generatedAt = lines.lastIndexOf(AFFECTED_OWNERS_HEADING);
  if (generatedAt !== -1 && isGeneratedBlock(lines.slice(generatedAt + 1))) text = lines.slice(0, generatedAt).join('\n');

  // The markers go; the quoted note lines stay, as the prose they were shown as.
  const description = text
    .replace(HEXIS_MARKER, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { description, changed: description !== body };
}
