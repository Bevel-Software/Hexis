import type { ComponentType } from 'react';
import type { NotShown } from '../../services/workspace.api';
import type { FileRendererProps } from './types';
import { MarkdownRenderer } from './MarkdownRenderer';
import { TextRenderer } from './TextRenderer';
import { ImageRenderer } from './ImageRenderer';
import { HtmlRenderer } from './HtmlRenderer';
import { CsvRenderer } from './CsvRenderer';
import { ToolRenderer } from './ToolRenderer';
import { LegacyOfficeRenderer } from './LegacyOfficeRenderer';
import { lazyRenderer } from './lazyRenderer';

export type { FileRendererProps, RendererSaveState } from './types';
export {
  RendererWorkspaceContext,
  useRendererWorkspaceId,
  useRendererFileRef,
  type RendererFileRef,
} from './rendererWorkspace';
// A surface that mounts these renderers outside the app (the embed) and
// what a renderer asks of it: the one door for both, so a surface is built
// and a renderer is tested through this module's entry, never its files.
export { HostGrowsWithContentContext, RendererSurfaceContext, useRendererSurface, type RendererRawRead, type RendererSurface } from './rendererSurface';
export { CanDownloadContext } from './DownloadFileButton';
// The page tool bridge, for every renderer that shows an HTML page: the one
// controller a renderer calls for a page's `window.bevel.tools`, and the two
// contexts a host provides it through (the file page's tools; a skill
// page's way to the platform). A renderer and its tests need nothing else.
export {
  useHtmlToolBridge,
  type HtmlToolBridgeOptions,
  type HtmlToolBridgeResult,
} from './useHtmlToolBridge';
export { OpenPageInPlatformContext, PageToolsContext, type PageTools } from './htmlToolBridge';
export { useKbGraphLoader } from './kbGraphLoader';

/**
 * The document viewers are code-split: their parsers (xlsx ~141 KB gzip,
 * mammoth ~119 KB, pdf.js ~340 KB + its worker as a separate asset, jszip
 * ~28 KB) would otherwise sit in the eager bundle for file types most
 * sessions never open — pdf.js alone would grow it by more than a third.
 * `lazyRenderer` carries its own Suspense fallback and error boundary, so
 * these stay plain `ComponentType<FileRendererProps>` values and
 * `getFileRenderer()`'s contract is unchanged.
 *
 * (`LegacyOfficeRenderer` stays eager on purpose: it parses nothing — it is
 * a note and a Download button, smaller than the lazy plumbing would be.)
 */
const XlsxRenderer = lazyRenderer('spreadsheet', () =>
  import('./XlsxRenderer').then((m) => ({ default: m.XlsxRenderer })),
);
const DocxRenderer = lazyRenderer('document', () =>
  import('./DocxRenderer').then((m) => ({ default: m.DocxRenderer })),
);
const PdfRenderer = lazyRenderer('PDF', () =>
  import('./PdfRenderer').then((m) => ({ default: m.PdfRenderer })),
);
const PptxRenderer = lazyRenderer('presentation', () =>
  import('./PptxRenderer').then((m) => ({ default: m.PptxRenderer })),
);
// The email viewer's own chunk is small (postal-mime is tiny) but it defers
// per-format again inside: the `.msg` path alone pulls the CFB machinery.
const EmailRenderer = lazyRenderer('email', () =>
  import('./EmailRenderer').then((m) => ({ default: m.EmailRenderer })),
);

const renderersByExtension: Record<string, ComponentType<FileRendererProps>> = {
  '.md': MarkdownRenderer,
  '.html': HtmlRenderer,
  '.htm': HtmlRenderer,
  '.png': ImageRenderer,
  '.jpg': ImageRenderer,
  '.jpeg': ImageRenderer,
  '.gif': ImageRenderer,
  '.webp': ImageRenderer,
  '.svg': ImageRenderer,
  '.bmp': ImageRenderer,
  '.ico': ImageRenderer,
  '.pdf': PdfRenderer,
  '.docx': DocxRenderer,
  '.xlsx': XlsxRenderer,
  '.pptx': PptxRenderer,
  // Pre-2007 Office binaries: nothing in the browser parses these, so the
  // viewer says so and offers Download — never the text fallback, which
  // would print megabytes of undecodable bytes.
  '.doc': LegacyOfficeRenderer,
  '.ppt': LegacyOfficeRenderer,
  '.xls': LegacyOfficeRenderer,
  // OpenDocument files: agents read them fine (the backend extracts their
  // text), but the browser has no viewer for them yet — the same no-preview
  // note (with ODF-honest copy: download, no convert hint) beats the text
  // fallback garbling a zip.
  '.odt': LegacyOfficeRenderer,
  '.odp': LegacyOfficeRenderer,
  '.ods': LegacyOfficeRenderer,
  // Photoshop masters: bytes no text editor may save over, wherever they are kept.
  '.psd': LegacyOfficeRenderer,
  '.psb': LegacyOfficeRenderer,
  // Email files: headers + plain-text body + attachment names, parsed
  // client-side — never the text fallback (a .msg is binary CFB, and a raw
  // .eml is MIME plumbing nobody wants to scroll).
  '.eml': EmailRenderer,
  '.msg': EmailRenderer,
  '.csv': CsvRenderer,
  '.tool': ToolRenderer,
};

const fallbackRenderer = TextRenderer;

/**
 * The access rules file is YAML with `#` explanations, not a document: the
 * markdown renderer turned every comment line into a heading and hid the
 * rules it explains. Shown as the text it is — the same text an agent reads.
 * Hexis writes it from the access settings, so it is shown read-only (see
 * `isViewOnlyFile`).
 */
const ACCESS_RULES_FILE = 'access.md';

/** The renderer the registry routes this file to; `undefined` when only the fallback would take it. */
function mappedRenderer(filePath: string): ComponentType<FileRendererProps> | undefined {
  const name = filePath.slice(filePath.lastIndexOf('/') + 1).toLowerCase();
  if (name === ACCESS_RULES_FILE) return TextRenderer;
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  return renderersByExtension[ext];
}

/** Whether the registry gives this file the no-preview note: neither its text nor an edit of it is ever offered. */
const hasNoPreview = (filePath: string): boolean => mappedRenderer(filePath) === LegacyOfficeRenderer;

export function getFileRenderer(filePath: string): ComponentType<FileRendererProps> {
  return mappedRenderer(filePath) ?? fallbackRenderer;
}

/**
 * Does the file page show this file as plain text?
 *
 * The change-request dialog asks this before rendering a `.md` as a document:
 * a name the registry above sends to `TextRenderer` (the access rules file) is
 * YAML that happens to end in `.md`, and a Markdown diff would turn its `#`
 * comments into headings there just as the renderer used to here.
 *
 * Only a name the registry routes to `TextRenderer` counts — never the
 * fallback, which lands on the same component but catches unknown and binary
 * extensions (a `.zip`, a `.bin`) whose bytes are not text.
 */
export function rendersAsText(filePath: string): boolean {
  return mappedRenderer(filePath) === TextRenderer;
}

/**
 * Does this file get a real VIEWER — a renderer that fetches the file and
 * shows it — as opposed to the text fallback or the no-preview note?
 *
 * Derived from the registry rather than kept as a second list, so a renderer
 * added (or removed) above answers here on the same day. The two negatives
 * are the whole definition: `TextRenderer` is the fallback for anything
 * unmapped (a `.zip`, an unknown binary — bytes nobody can read as text), and
 * `LegacyOfficeRenderer` renders nothing at all, it is a sentence and a
 * Download.
 *
 * The change-request dialog asks this before offering to show a proposed
 * document: with a viewer it mounts the same one the file page uses; without
 * one it keeps its note and offers the bytes.
 */
export function hasFileViewer(filePath: string): boolean {
  const renderer = getFileRenderer(filePath);
  return renderer !== fallbackRenderer && renderer !== LegacyOfficeRenderer;
}

/**
 * How a file's renderer wants to be laid out inside `KbDocumentShell`.
 *
 * Two kinds of renderer, and the difference is not cosmetic:
 *
 *   - **A document.** Markdown, plain text, Word. It has no natural height, so
 *     the shell holds the 880px measure and does the scrolling. An 800px line
 *     is a reading surface; a 2000px one is not.
 *   - **A viewport.** A PDF, an image, a spreadsheet, a sandboxed HTML page, a
 *     tool form. It is already a fixed-height thing with its own scroller, so
 *     the shell yields and hands it a definite height. An `h-full` iframe in an
 *     auto-height column collapses to 0px, and an 880px prose measure is the
 *     wrong shape for a spreadsheet.
 *
 * `.html` is full-bleed even though its EDIT state is a source textarea: the
 * read state is the sandbox iframe, and the extension has to pick one. A
 * full-height source view is harmless; a zero-height preview is not.
 *
 * Deliberately keyed off the extension — the same key `getFileRenderer` uses —
 * so a registry-contributed renderer override for an extension inherits the
 * layout its built-in counterpart had.
 */
export type RendererLayout = 'prose' | 'full-bleed';

// NOT here, deliberately: `.docx` (mammoth's HTML is prose), `.pptx` (the
// outline view is a text document), `.eml`/`.msg` (headers + a text body —
// a letter, the prose measure's home turf), and the legacy `.doc`/`.ppt`/
// `.xls` plus ODF `.odt`/`.odp`/`.ods` (a one-paragraph note) — all
// documents, all on the prose measure.
const FULL_BLEED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico',
  '.pdf',
  '.csv', '.xlsx',
  '.html', '.htm',
  '.tool',
]);

export function getRendererLayout(filePath: string): RendererLayout {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  return FULL_BLEED_EXTENSIONS.has(ext) ? 'full-bleed' : 'prose';
}

/**
 * Files whose renderer fetches its own bytes and never reads the text buffer.
 *
 * The workspace loads every open file's content as a STRING, so
 * `openFileContent.length` is a number for a PDF too — it is just not a number
 * that means anything, because those bytes were never text. The rail asks this
 * before offering a character count: a figure nobody can interpret is worse
 * than an absent row.
 *
 * Note this is NOT the same set as `FULL_BLEED_EXTENSIONS`. A CSV is laid out
 * full-bleed and is still text you can count.
 *
 * `.svg` IS here, even though its bytes happen to be text: it renders through
 * `ImageRenderer`, which fetches the raw endpoint and hands the browser a
 * picture. Nobody reading a diagram wants to be told it is 4,812 characters of
 * XML, and the buffer the count would come from was never displayed.
 */
// `.eml` IS here for the `.svg` reason: its bytes happen to be text, but the
// renderer fetches the raw endpoint and parses the MIME itself — the text
// buffer a character count would come from is never displayed. A file with a
// no-preview note is binary too, and is not listed again (`hasNoPreview`).
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico',
  '.pdf', '.docx', '.xlsx', '.pptx', '.zip', '.eml', '.msg',
]);

export function isBinaryFile(filePath: string): boolean {
  return hasNoPreview(filePath) || BINARY_EXTENSIONS.has(filePath.slice(filePath.lastIndexOf('.')).toLowerCase());
}

/**
 * Files whose page must not offer the WRITE action (Edit / Propose changes).
 *
 * Beside every file with a no-preview note (`hasNoPreview`), which is not
 * listed again here. These routes render a read-only parsed view
 * (`EmailRenderer`), or a rendered-but-not-editable one (a docx as HTML, a
 * workbook as a grid, a deck as an outline, a PDF as pages, an image as a
 * picture). There is no editing surface behind
 * the button, so clicking Edit would acquire the file lock, flip the page
 * into an edit mode the renderer ignores, and — worst — imply that saving
 * text over a binary document (or a message snapshot) is a thing that can be
 * done. `FileViewer` suppresses both the pane bar's write action and the
 * header's for these extensions.
 */
const VIEW_ONLY_EXTENSIONS = new Set([
  // A read-only parsed view.
  '.eml', '.msg',
  // No dedicated route: a .zip lands on the TEXT FALLBACK, whose buffer is
  // undecodable archive bytes. The surface can technically edit, but saving
  // that buffer back would corrupt the archive — no lock, no write action.
  '.zip',
  // Rendered, but by a viewer with no editing surface either: a docx renders
  // as HTML, a spreadsheet as a grid, a deck as an outline, a PDF as pages, an
  // image as a picture. Edit would have acquired the lock and flipped the page
  // into a mode every one of these renderers ignores.
  '.docx', '.xlsx', '.pptx', '.pdf',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico',
]);

export function isViewOnlyFile(filePath: string): boolean {
  // An `access.md` is written by Hexis from the access settings and never by
  // a person: no Edit and no Propose, on any surface.
  const name = filePath.slice(filePath.lastIndexOf('/') + 1).toLowerCase();
  if (name === ACCESS_RULES_FILE) return true;
  return hasNoPreview(filePath) || VIEW_ONLY_EXTENSIONS.has(filePath.slice(filePath.lastIndexOf('.')).toLowerCase());
}

/**
 * The renderer a surface should mount for `filePath`: a deployment's own
 * override for that extension when it registered one, else the built-in map
 * above.
 *
 * ONE lookup, because "which renderer draws this file" has to have one
 * answer. The file page, Version history and the embed each used to spell the
 * precedence out — and the embed is the reason it matters: the whole promise
 * of the page-in-chat is that it renders with the app's renderer for the
 * type, a registered one included, so a second spelling here would be a
 * second answer and the embed would be the one that lagged.
 *
 * `notShown`: why the open tab holds no text of the file (`OpenTab.notShown`).
 * One that is not text still has the viewer that reads its own bytes; without
 * one, and for one too large to show at all, it is a note and the download.
 */
export function pickFileRenderer(
  filePath: string,
  overrides: readonly { extensions: string[]; Component: ComponentType<FileRendererProps> }[] = [],
  notShown?: NotShown['reason'],
): ComponentType<FileRendererProps> {
  if (notShown === 'too-large') return LegacyOfficeRenderer;
  // The access rules file is plain text on every surface, whatever a
  // deployment registered for `.md`: rules rendered as a page could hide or
  // misstate what they grant.
  const name = filePath.slice(filePath.lastIndexOf('/') + 1).toLowerCase();
  if (name === ACCESS_RULES_FILE) return TextRenderer;
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  const override = overrides.find((r) => r.extensions.includes(ext));
  const noViewer = notShown ? LegacyOfficeRenderer : fallbackRenderer;
  return override?.Component ?? mappedRenderer(filePath) ?? noViewer;
}
