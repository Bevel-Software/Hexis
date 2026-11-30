/**
 * A tool call that answers with a file, read as text.
 *
 * An http `.tool` that fetches a document (a PDF, a Word file, a deck) gets the
 * file's bytes back, which an agent can do nothing with. So a tool declares its
 * response a document (`format: document` on its `outputs` schema), and this
 * wrapper runs the call with the response kept as bytes (`captureBinaryResponse`
 * in mcp-core) and hands the bytes to the same file readers `read_file` uses:
 * the same extractors, limits and cache, the same `[extracted text of …]` header
 * and `[page N]` / `[slide N]` / `[sheet: Name]` markers. An image or other
 * binary answer becomes the one-line description such a file gets, never bytes.
 *
 * The response names the file it is (`Content-Disposition`), or its media type
 * says what kind it is, or its first bytes do; the marker names that file. A
 * tool may also declare `offset` and `limit` inputs: the wrapper then takes
 * them off the call (they are never sent) and slices the text as `read_file`
 * slices a file, so a long document is read in pages. A response larger than
 * the extractor's limit is refused with the limit named, never cut off.
 *
 * The response-side twin of `file-bodies.ts`, installed on the same clients the
 * same way. A tool without the declaration passes through untouched.
 */
import { BINARY_RESPONSE_MAX_BYTES, captureBinaryResponse, type BinaryResponseMeta } from '@bevel-software/platform-mcp-core';
import type { ReadResult } from '../workspace/index.js';

/** The JSON-schema `format` a tool's `outputs` carries to say "the response is a file; give the agent its text". */
export const DOCUMENT_FORMAT = 'document';

/** Marks the client's call methods as already wrapped here, so installing twice is free. */
const INSTALLED = Symbol.for('bevel.codeMode.documentResponses');

/** Reads a document's bytes, named `name`, into what `read_file` would answer for such a file. */
export type DocumentResponseRead = (bytes: Buffer, name: string) => Promise<ReadResult>;

/** The refusal a call gets when its response cannot be read as a document: shaped like the platform's typed tool refusals. */
export class DocumentResponseError extends Error {
  kind = 'document-response';
  data: { error: string; kind: string; status: number };
  response: { status: number; data: { error: string; kind: string; status: number } };
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'DocumentResponseError';
    this.data = { error: message, kind: this.kind, status };
    this.response = { status, data: this.data };
  }
}

interface ToolLike {
  inputs?: unknown;
  outputs?: unknown;
  tool_call_template?: unknown;
}

/** How a document tool's answer is read: which paging inputs the tool declares, taken off the call by the wrapper. */
export interface DocumentResponsePlan {
  offset: boolean;
  limit: boolean;
}

/** What `tool` declares about its response, or null when it is not an http tool whose response is a document. */
export function documentResponsePlan(tool: ToolLike | null | undefined): DocumentResponsePlan | null {
  const template = tool?.tool_call_template as { call_template_type?: unknown } | undefined;
  if (!template || template.call_template_type !== 'http') return null;
  const outputs = tool?.outputs as { format?: unknown } | undefined;
  if (!outputs || typeof outputs !== 'object' || outputs.format !== DOCUMENT_FORMAT) return null;
  const properties = (tool?.inputs as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
  return { offset: 'offset' in properties, limit: 'limit' in properties };
}

/** Extensions the file readers know, by the media type a response may name. Parameters and case are ignored. */
const EXTENSION_BY_MEDIA_TYPE: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.oasis.opendocument.text': '.odt',
  'application/vnd.oasis.opendocument.presentation': '.odp',
  'application/vnd.oasis.opendocument.spreadsheet': '.ods',
  'application/msword': '.doc',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.ms-excel': '.xls',
  'message/rfc822': '.eml',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/json': '.json',
};

/** The extension a media type names, or '' when it names none the readers know. */
function extensionOfMediaType(contentType: string | undefined): string {
  const mediaType = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  return EXTENSION_BY_MEDIA_TYPE[mediaType] ?? '';
}

/** The lowercased extension of a file name, dot included, or '' when it has none. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/** The ODF media types, by the extension each is read as; an ODF package stores its type uncompressed at its start. */
const ODF_BY_MIMETYPE: Array<[string, string]> = [
  ['application/vnd.oasis.opendocument.text', '.odt'],
  ['application/vnd.oasis.opendocument.presentation', '.odp'],
  ['application/vnd.oasis.opendocument.spreadsheet', '.ods'],
];

/**
 * The extension the first bytes say: a PDF, an image, or a ZIP package (OOXML by the part that opens its body,
 * OpenDocument by its stored `mimetype`), or '' when they say nothing the readers know. Entry names in a ZIP are
 * stored uncompressed, so finding them needs no unpacking.
 */
function extensionOfBytes(bytes: Buffer): string {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return '.pdf';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg';
  if (bytes.subarray(0, 4).toString('latin1') === 'GIF8') return '.gif';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp';
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return '';
  const head = bytes.subarray(0, 200).toString('latin1');
  for (const [mimetype, ext] of ODF_BY_MIMETYPE) if (head.includes(mimetype)) return ext;
  if (bytes.includes('word/document.xml')) return '.docx';
  if (bytes.includes('ppt/presentation.xml')) return '.pptx';
  if (bytes.includes('xl/workbook.xml')) return '.xlsx';
  return '.zip';
}

/**
 * The name the response is read under, which picks the reader and is what the extraction's header names: the file
 * name the response gives, with the extension its media type or its bytes say when that name carries none; or, with
 * no name at all, `document` and that extension.
 */
export function documentResponseName(meta: BinaryResponseMeta, bytes: Buffer): string {
  const given = meta.fileName?.trim();
  if (given && extensionOf(given)) return given;
  const ext = extensionOfMediaType(meta.contentType) || extensionOfBytes(bytes);
  return `${given || 'document'}${ext}`;
}

/**
 * The text the agent gets for one read: `read_file`'s answer for the same file, and for an image the one-line note
 * `read_file` puts beside the picture (`[image: name — type, bytes, size]`), never the picture: a tool's answer is
 * text, and inside a chain it could not be shown anyway.
 */
function textOf(result: ReadResult): string {
  if (result.kind === 'text') return result.text;
  if (result.kind === 'refusal') return result.message;
  return result.note;
}

/** `text` sliced the way `read_file` slices: characters from `offset` (default 0), at most `limit` of them. */
function sliceOf(text: string, offset: number | undefined, limit: number | undefined): string {
  if (offset === undefined && limit === undefined) return text;
  const start = offset && offset > 0 ? offset : 0;
  return text.slice(start, limit !== undefined ? start + limit : undefined);
}

/** The bytes a call answered with, or null when it answered something else (a tool the capture did not reach). */
function bytesOf(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  return null;
}

/** "50 MB (52428800 bytes)": a limit as a person reads it, with the exact figure. */
const limitText = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))} MB (${bytes} bytes)`;

interface ClientLike {
  config: { tool_repository: { getTool(name: string): Promise<ToolLike | null | undefined> } };
  callTool?: (toolName: string, toolArgs: Record<string, unknown>) => Promise<unknown>;
  callToolStreaming?: (toolName: string, toolArgs: Record<string, unknown>) => AsyncGenerator<unknown>;
}

/** Install the read on `client`: a call to a tool whose response is declared a document answers with the document's text. */
export function installDocumentResponses(
  client: ClientLike,
  read: DocumentResponseRead,
  maxBytes: number = BINARY_RESPONSE_MAX_BYTES,
): void {
  const callTool = client.callTool;
  if (typeof callTool !== 'function' || (callTool as unknown as Record<symbol, unknown>)[INSTALLED] === true) return;
  const bound = callTool.bind(client);
  /** The call as `plan` reads it: paging taken off, the response kept as bytes, then read. */
  const readCall = async (toolName: string, toolArgs: Record<string, unknown>, plan: DocumentResponsePlan): Promise<unknown> => {
    const args = { ...toolArgs };
    const offset = plan.offset && typeof args.offset === 'number' ? args.offset : undefined;
    const limit = plan.limit && typeof args.limit === 'number' ? args.limit : undefined;
    if (plan.offset) delete args.offset;
    if (plan.limit) delete args.limit;
    const capture = await captureBinaryResponse(() => bound(toolName, args), maxBytes);
    if (!capture.ok) {
      throw new DocumentResponseError(
        `The file the "${toolName}" call returned is larger than the ${limitText(capture.maxBytes)} this tool reads as a document, so nothing of it was read.`,
        413,
      );
    }
    const bytes = bytesOf(capture.value);
    if (!bytes) return capture.value;
    const name = documentResponseName(capture.meta, bytes);
    return sliceOf(textOf(await read(bytes, name)), offset, limit);
  };
  const planFor = async (toolName: string): Promise<DocumentResponsePlan | null> =>
    documentResponsePlan(await client.config.tool_repository.getTool(toolName).catch(() => null));
  const wrapped = async function documentResponseCallTool(toolName: string, toolArgs: Record<string, unknown>) {
    const plan = toolArgs && typeof toolArgs === 'object' ? await planFor(toolName) : null;
    return plan ? readCall(toolName, toolArgs, plan) : bound(toolName, toolArgs);
  };
  (wrapped as unknown as Record<symbol, unknown>)[INSTALLED] = true;
  client.callTool = wrapped;
  const streaming = client.callToolStreaming;
  if (typeof streaming === 'function') {
    const boundStreaming = streaming.bind(client);
    // A document answers once, whole: the streaming call of such a tool yields the one text the plain call returns.
    client.callToolStreaming = async function* documentResponseCallToolStreaming(toolName: string, toolArgs: Record<string, unknown>) {
      const plan = toolArgs && typeof toolArgs === 'object' ? await planFor(toolName) : null;
      if (plan) {
        yield await readCall(toolName, toolArgs, plan);
        return;
      }
      yield* boundStreaming(toolName, toolArgs);
    };
  }
}
