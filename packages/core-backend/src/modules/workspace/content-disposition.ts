/**
 * The `filename` a `content-disposition` names, or null when it names none.
 *
 * A QUOTED value is read to its closing quote, not to the first semicolon: a
 * semicolon separates the header's parameters only OUTSIDE the quotes, and
 * `filename="report;final.md"` is one perfectly ordinary name that a
 * semicolon-first reading landed as `report`. An unquoted value ends at the
 * next parameter, as it must.
 *
 * Percent-decoded only in the extended `filename*=UTF-8''…` form, which is the
 * only one where the encoding is part of the grammar. A plain `filename=` value
 * is the name itself, so `50%20off.md` stays `50%20off.md` rather than losing
 * its `%20` to a decode nobody asked for.
 *
 * The parameter name is matched at a boundary — the start of the header or a
 * `;` — because `filename` is a suffix of other perfectly legal parameter
 * names: without it, `inline; xfilename=wrong.md` read `wrong.md` as the name
 * the sender gave, from a parameter that says nothing of the kind.
 *
 * A header may carry both forms. Which one is the name is the caller's to say:
 *
 * - `first` (the default): whichever stands first, as an upload's name has
 *   always been read, so nothing changes for a client of the upload route.
 * - `extended`: the `filename*` wherever it stands, which is what a RESPONSE
 *   means by sending both (RFC 6266): the plain `filename` beside it is the
 *   stand-in for a reader that knows no other, as in the header this platform
 *   writes for a download (`attachmentDisposition`). The plain one is the
 *   answer when there is no extended form, or when it does not decode.
 *
 * The one reader of this header: an upload's name (`agent-upload.routes.ts`)
 * and the name of the file a tool's response is
 * (`code-mode/document-responses.ts`) are both read here.
 */
export function dispositionFilename(disposition: string, prefer: 'first' | 'extended' = 'first'): string | null {
  const named = [...disposition.matchAll(/(?:^|;)\s*filename(\*?)\s*=\s*(?:"([^"]*)"|([^;]*))/gi)].map(nameOf);
  if (prefer === 'first') return named[0]?.name ?? null;
  return (
    named.find((n) => n.extended && n.decoded)?.name ??
    named.find((n) => !n.extended && n.name !== null)?.name ??
    named.find((n) => n.extended && n.name !== null)?.name ??
    null
  );
}

/** What one `filename` parameter says: its name (null when empty), and for the extended form whether it decoded. */
function nameOf(match: RegExpMatchArray): { extended: boolean; decoded: boolean; name: string | null } {
  const raw = (match[2] ?? match[3] ?? '').trim();
  if (match[1] !== '*') return { extended: false, decoded: true, name: raw === '' ? null : raw };
  // `UTF-8''name`, or any other charset and language the sender declares.
  const encoded = raw.replace(/^[^']*'[^']*'/, '');
  try {
    const decoded = decodeURIComponent(encoded).trim();
    return { extended: true, decoded: decoded !== '', name: decoded === '' ? null : decoded };
  } catch {
    const kept = encoded.trim();
    return { extended: true, decoded: false, name: kept === '' ? null : kept };
  }
}
