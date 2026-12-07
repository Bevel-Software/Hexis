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
 * A header that carries both forms means the extended one, wherever it stands
 * (RFC 6266): the plain `filename` beside it is the stand-in for a reader that
 * knows no other, as in the header this platform writes for a download
 * (`attachmentDisposition`). The plain one is the answer when there is no
 * extended form, or when the extended one does not decode.
 *
 * The one reader of this header: an upload's name and the name of the file a
 * tool's response is (`code-mode/document-responses.ts`) are both read here.
 */
export function dispositionFilename(disposition: string): string | null {
  let plain: string | null = null;
  let undecoded: string | null = null;
  for (const match of disposition.matchAll(/(?:^|;)\s*filename(\*?)\s*=\s*(?:"([^"]*)"|([^;]*))/gi)) {
    const raw = (match[2] ?? match[3] ?? '').trim();
    if (match[1] !== '*') {
      if (plain === null && raw !== '') plain = raw;
      continue;
    }
    // `UTF-8''name`, or any other charset and language the sender declares.
    const encoded = raw.replace(/^[^']*'[^']*'/, '');
    try {
      const decoded = decodeURIComponent(encoded).trim();
      if (decoded !== '') return decoded;
    } catch {
      const kept = encoded.trim();
      if (undecoded === null && kept !== '') undecoded = kept;
    }
  }
  return plain ?? undecoded;
}
