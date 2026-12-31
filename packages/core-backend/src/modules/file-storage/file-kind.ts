/**
 * What kind of file a path names, decided from its extension and never from a
 * type the client names (a client could name any). Two questions use it:
 * where an upload is kept (`placeFor`), and whether the first bytes that
 * arrived are of the kind the name promises (`contentFitsName`).
 */

/** The extensions of files that are text: kept in the space below `S3_MIN_FILE_MB`, and searchable there. */
const TEXT_EXTENSIONS = new Set([
  'md', 'mdx', 'mdc', 'markdown', 'txt', 'text', 'rst', 'adoc', 'org', 'tex', 'bib', 'log', 'srt', 'vtt', 'ics', 'vcf', 'diff', 'patch',
  'json', 'jsonc', 'json5', 'jsonl', 'ndjson', 'geojson', 'ipynb', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties',
  'csv', 'tsv', 'xml', 'xsd', 'xsl', 'xslt', 'html', 'htm', 'css', 'scss', 'less', 'svg',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'astro',
  'py', 'pyi', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs',
  'php', 'pl', 'lua', 'r', 'dart', 'ex', 'exs', 'hs', 'clj', 'groovy', 'gradle', 'sql', 'graphql', 'gql', 'proto', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
  'tf', 'tfvars', 'hcl', 'lock', 'po', 'pot', 'puml', 'hbs', 'j2',
  'tool', 'workflow', 'agent', 'mermaid', 'mmd', 'dot', 'gitignore', 'bevelignore', 'dockerfile',
]);

/** The extension of a path's file name, lowercase and without the dot; '' for a name without one, such as `Dockerfile` or `.gitkeep`. */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1);
}

/** Whether `path` names a text file. A name without an extension (`LICENSE`, `.gitignore`) is text. */
export function isTextPath(path: string): boolean {
  const extension = extensionOf(path);
  return extension === '' || TEXT_EXTENSIONS.has(extension);
}

/** Whether `path` names a `.zip`: `apply_file_upload` lands one as its entries. */
export function isZipPath(path: string): boolean {
  return extensionOf(path) === 'zip';
}

/** How many of a file's first bytes `contentFitsName` needs. */
export const CONTENT_HEAD_BYTES = 512;

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));
const ZIP = [0x50, 0x4b];
const OLE = [0xd0, 0xcf, 0x11, 0xe0];

/** The bytes a file of each extension starts with: any one of them. `null` takes any byte (a RIFF file's size). */
const SIGNATURES: Record<string, Array<Array<number | null>>> = {
  png: [[0x89, 0x50, 0x4e, 0x47]],
  jpg: [[0xff, 0xd8, 0xff]],
  jpeg: [[0xff, 0xd8, 0xff]],
  gif: [ascii('GIF87a'), ascii('GIF89a')],
  webp: [[...ascii('RIFF'), null, null, null, null, ...ascii('WEBP')]],
  bmp: [ascii('BM')],
  tif: [[0x49, 0x49, 0x2a, 0x00], [0x4d, 0x4d, 0x00, 0x2a]],
  tiff: [[0x49, 0x49, 0x2a, 0x00], [0x4d, 0x4d, 0x00, 0x2a]],
  psd: [ascii('8BPS')],
  psb: [ascii('8BPS')],
  pdf: [ascii('%PDF-')],
  zip: [ZIP],
  // One saved with a password is an OLE file.
  docx: [ZIP, OLE],
  xlsx: [ZIP, OLE],
  pptx: [ZIP, OLE],
  odt: [ZIP],
  ods: [ZIP],
  odp: [ZIP],
  doc: [OLE],
  xls: [OLE],
  ppt: [OLE],
  msg: [OLE],
  gz: [[0x1f, 0x8b]],
};

/**
 * Markup a browser would run as a page: never the content of a file whose name
 * promises something else. A leading comment is markup too, so a page does
 * not pass by starting with one. Only the first `CONTENT_HEAD_BYTES` are
 * read: a page behind that much whitespace passes here, and is still never
 * served as a page, since a file is served by the kind its name says.
 */
const PAGE_START = /^(?:\xef\xbb\xbf)?\s*<(?:!--|!doctype\s+html|html|head|body|script|iframe|svg|\?xml)/i;

/**
 * Whether `head`, a file's first bytes, is of the kind `path`'s extension
 * names. A text name takes any bytes. A name with a known signature takes
 * only a file that starts with it. Any other name takes anything but a page
 * a browser would run (HTML or SVG named `.bin`).
 */
export function contentFitsName(path: string, head: Uint8Array): boolean {
  if (isTextPath(path)) return true;
  const extension = extensionOf(path);
  // Own keys only: a file named `x.constructor` names no signature.
  const known = Object.hasOwn(SIGNATURES, extension) ? SIGNATURES[extension] : undefined;
  if (known) return known.some((signature) => signature.every((byte, i) => byte === null || head[i] === byte));
  return !PAGE_START.test(Buffer.from(head.buffer, head.byteOffset, head.byteLength).toString('latin1'));
}
