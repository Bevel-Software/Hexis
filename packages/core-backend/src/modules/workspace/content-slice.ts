/**
 * `read_file`'s paging: `content` from character `offset` (default 0), at most
 * `limit` characters of it, and the whole content when neither is given.
 *
 * The one implementation, for `read_file` and for whatever answers "the text
 * `read_file` gives" somewhere else (a tool's document response,
 * `code-mode/document-responses.ts`), so the two cannot page differently.
 */
export function sliceContent(content: string, offset: number | undefined, limit: number | undefined): string {
  if (offset === undefined && limit === undefined) return content;
  const start = offset && offset > 0 ? offset : 0;
  return content.slice(start, limit !== undefined ? start + limit : undefined);
}
