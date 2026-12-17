import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import * as XLSX from 'xlsx';
import express, { type RequestHandler } from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpRoutes } from '../mcp.routes.js';
import { McpService } from '../mcp.service.js';
import { fakeParkedResults } from '../../../__tests__/parked-results.js';
import { realFileReaders } from '../../../__tests__/real-readers.js';
import { xrefPdf } from '../../../__tests__/synthetic-pdf.js';
import { createManualRoutes, ToolRegistry } from '../../tool-registry/index.js';
import { DocExtractService, WorkerDocumentExtractor, type FileReaderRegistry } from '../../workspace/index.js';

/**
 * A tool that answers with a file, over the real MCP transport: an `http` tool
 * whose `outputs` are declared `format: document` answers with the text
 * `read_file` gives for the same file (its `[extracted text of …]` header and
 * `[page N]` / `[slide N]` / `[sheet: …]` markers), for every format the
 * extractors read; an image or other binary answer is a one-line description;
 * declared paging inputs slice the text and are never sent; a file over the
 * limit is refused naming the limit; and a tool without the declaration answers
 * exactly as before. Every file here is synthetic.
 */

const KEY = 'bevel_key_user_a';
const bearerOf = (req: express.Request) => (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');

const fakeAuth: RequestHandler = (req, res, next) => {
  if (bearerOf(req) !== KEY) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  req.userId = 'user-A';
  req.externalApiKeyId = 'tok-A';
  next();
};

const passthrough: RequestHandler = (_req, _res, next) => next();

// ── synthetic documents ────────────────────────────────────────────────────

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const A_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const ODF_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ' +
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" ' +
  'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"';

function docx(text: string): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'));
  zip.addFile('word/document.xml', Buffer.from(`<?xml version="1.0"?><w:document ${W_NS}><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`));
  return zip.toBuffer();
}

function pptx(...slides: string[]): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'));
  zip.addFile('ppt/presentation.xml', Buffer.from('<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'));
  slides.forEach((text, i) =>
    zip.addFile(
      `ppt/slides/slide${i + 1}.xml`,
      Buffer.from(`<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ${A_NS}><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sld>`),
    ),
  );
  return zip.toBuffer();
}

function xlsx(sheet: string, rows: unknown[][]): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

function odf(mimetype: string, body: string): Buffer {
  const zip = new AdmZip();
  zip.addFile('mimetype', Buffer.from(mimetype));
  zip.addFile('content.xml', Buffer.from(`<?xml version="1.0"?><office:document-content ${ODF_NS}><office:body>${body}</office:body></office:document-content>`));
  return zip.toBuffer();
}

const odt = (text: string) => odf('application/vnd.oasis.opendocument.text', `<office:text><text:p>${text}</text:p></office:text>`);
const odp = (text: string) =>
  odf(
    'application/vnd.oasis.opendocument.presentation',
    `<office:presentation><draw:page draw:name="p"><draw:frame><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame></draw:page></office:presentation>`,
  );
const ods = (sheet: string, text: string) =>
  odf(
    'application/vnd.oasis.opendocument.spreadsheet',
    `<office:spreadsheet><table:table table:name="${sheet}"><table:table-row><table:table-cell><text:p>${text}</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>`,
  );

/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** What the other service serves, by item id: the bytes, and the headers a file store sends with them. */
interface Served {
  bytes: Buffer;
  type?: string;
  name?: string;
  /** The `Content-Disposition` to send as written, in place of the one made from `name`. */
  disposition?: string;
}

const MP4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0xff, 0xfe]);

const FILES: Record<string, Served> = {
  pdf: { bytes: xrefPdf('Quarterly figures', { damage: false }), type: 'application/pdf', name: 'Quarterly Report.pdf' },
  docx: { bytes: docx('A memo about prices'), type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'Memo.docx' },
  pptx: { bytes: pptx('Opening slide', 'Closing slide'), type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', name: 'Pitch Deck Ü.pptx' },
  xlsx: { bytes: xlsx('Fees', [['Item', 'Amount'], ['Setup', 500]]), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: 'Fees.xlsx' },
  odt: { bytes: odt('An open text'), type: 'application/vnd.oasis.opendocument.text', name: 'Open.odt' },
  odp: { bytes: odp('An open slide'), type: 'application/vnd.oasis.opendocument.presentation', name: 'Open.odp' },
  ods: { bytes: ods('Budget', 'An open cell'), type: 'application/vnd.oasis.opendocument.spreadsheet', name: 'Open.ods' },
  // No name, no media type: the bytes alone say what it is.
  'bare-pptx': { bytes: pptx('Found by its bytes') },
  image: { bytes: PNG, type: 'image/png', name: 'logo.png' },
  video: { bytes: MP4, type: 'video/mp4', name: 'clip.mp4' },
  // No name: the media type alone says what it is.
  'bare-video': { bytes: MP4, type: 'video/mp4' },
  'zip-typed-docx': { bytes: docx('Typed as a package'), type: 'application/zip' },
  // Both forms of the name, the plain stand-in first, as most servers write it; and a name with a folder before it.
  'two-names': { bytes: docx('Named twice'), disposition: `attachment; filename="Bericht_.docx"; filename*=UTF-8''Bericht%20%C3%9C.docx` },
  'foldered-name': { bytes: docx('Named with a folder'), disposition: 'attachment; filename="../../reports/Plan.docx"' },
  damaged: { bytes: xrefPdf('gone', { damage: true }), type: 'application/pdf', name: 'Broken.pdf' },
};

/** Over the 50 MB a document response is read up to. */
const OVERSIZED_BYTES = 50 * 1024 * 1024 + 1;

const documentTool = (name: string, url: string, extraInputs: Record<string, unknown> = {}) => ({
  name,
  description: 'Read a file of the other service as text.',
  inputs: {
    type: 'object',
    properties: { itemId: { type: 'string', description: 'The file.' }, ...extraInputs },
    required: ['itemId'],
    additionalProperties: false,
  },
  outputs: { type: 'string', format: 'document', description: 'The file as text.' },
  tags: [],
  tool_call_template: { call_template_type: 'http', http_method: 'GET', url, content_type: 'application/json' },
});

const MANUAL = {
  name: 'FILES',
  call_template_type: 'http',
  http_method: 'GET',
  url: '${API_URL}/api/files/manual',
  content_type: 'application/json',
};

interface Platform {
  baseUrl: string;
  /** Every query the file route received, so a test can see what was sent. */
  queries: Array<Record<string, unknown>>;
  stop(): Promise<void>;
}

let cacheRoot = '';
let extractor: WorkerDocumentExtractor;
let readers: FileReaderRegistry;
const platforms: Platform[] = [];
const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  cacheRoot = await mkdtemp(join(tmpdir(), 'doc-responses-'));
  extractor = new WorkerDocumentExtractor();
  readers = realFileReaders(new DocExtractService(cacheRoot, extractor));
});

afterAll(async () => {
  await extractor.close();
  await rm(cacheRoot, { recursive: true, force: true });
});

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c().catch(() => {});
  for (const p of platforms.splice(0)) await p.stop().catch(() => {});
});

async function startPlatform(): Promise<Platform> {
  const queries: Array<Record<string, unknown>> = [];
  const app = express();
  // The file store answers a content request with a redirect to the bytes, as Microsoft Graph does.
  app.get('/api/files/items/:id/content', (req, res) => {
    queries.push({ ...req.query });
    res.redirect(302, `/api/files/download/${encodeURIComponent(req.params.id)}`);
  });
  app.get('/api/files/download/oversized', (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': String(OVERSIZED_BYTES) });
    const chunk = Buffer.alloc(1024 * 1024, 0x20);
    let sent = 0;
    const pump = () => {
      while (sent < OVERSIZED_BYTES) {
        const piece = chunk.subarray(0, Math.min(chunk.length, OVERSIZED_BYTES - sent));
        sent += piece.length;
        if (!res.write(piece)) return void res.once('drain', pump);
      }
      res.end();
    };
    res.on('error', () => {});
    pump();
  });
  app.get('/api/files/download/:id', (req, res) => {
    const file = FILES[req.params.id];
    if (!file) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    res.setHeader('content-type', file.type ?? 'application/octet-stream');
    if (file.disposition) res.setHeader('content-disposition', file.disposition);
    else if (file.name) res.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    res.end(file.bytes);
  });
  app.get('/api/files/items/:id/meta', (req, res) => res.json({ id: req.params.id, name: FILES[req.params.id]?.name ?? null }));
  app.get('/api/files/manual', (_req, res) =>
    res.json({
      utcp_version: '1.1.0',
      manual_version: '1.0.0',
      tools: [
        documentTool('read_document', '${API_URL}/api/files/items/{itemId}/content'),
        documentTool('read_document_paged', '${API_URL}/api/files/items/{itemId}/content', {
          offset: { type: 'integer', description: 'Start character.' },
          limit: { type: 'integer', description: 'Max characters.' },
        }),
        {
          name: 'get_meta',
          description: 'A file of the other service, described.',
          inputs: { type: 'object', properties: { itemId: { type: 'string' } }, required: ['itemId'], additionalProperties: false },
          outputs: { type: 'object', properties: {} },
          tags: [],
          tool_call_template: { call_template_type: 'http', http_method: 'GET', url: '${API_URL}/api/files/items/{itemId}/meta', content_type: 'application/json' },
        },
        {
          // Fetches the bytes but does not declare a document: answers exactly as before.
          ...documentTool('read_raw', '${API_URL}/api/files/items/{itemId}/content'),
          outputs: { type: 'string' },
        },
      ],
    }),
  );
  app.get('/api/agent/all-tools', (_req, res) => {
    res.json({ manuals: [MANUAL] });
  });

  const httpServer = await new Promise<HttpServer>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const service = new McpService({
    loopbackBaseUrl: baseUrl,
    manualName: 'KNOWLEDGE_BASE',
    parkedResults: fakeParkedResults,
    publicFrontendUrl: 'http://localhost:5173',
    readDocumentResponse: (bytes, name) => readers.readerFor(name).read(bytes, name),
  });
  const stub = {} as never;
  app.use('/api', createMcpRoutes(service, stub, fakeAuth, fakeAuth, stub, stub, stub, '', stub));
  app.use('/api', createManualRoutes(new ToolRegistry(), passthrough));

  let stopped = false;
  const platform: Platform = {
    baseUrl,
    queries,
    async stop() {
      if (stopped) return;
      stopped = true;
      service.onSecretsChanged(null);
      httpServer.closeAllConnections();
      await new Promise<void>((r) => httpServer.close(() => r()));
    },
  };
  platforms.push(platform);
  return platform;
}

async function connect(baseUrl: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${KEY}` } },
  });
  const client = new Client({ name: 'document-responses-e2e', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport);
  cleanups.push(async () => {
    await client.close();
  });
  return client;
}

const toolText = (res: unknown) => ((res as { content: Array<{ text: string }> }).content)[0].text;

/** What `read_file` answers for the same bytes under the same name. */
async function readFileText(id: string): Promise<string> {
  const file = FILES[id]!;
  const name = file.name ?? 'document.pptx';
  const result = await readers.readerFor(name).read(file.bytes, name);
  return result.kind === 'text' ? result.text : result.kind === 'refusal' ? result.message : result.note;
}

describe('a tool whose response is a document, called through the MCP endpoint', () => {
  it('answers each format with the text read_file gives for the same file, markers and all', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const expected: Record<string, RegExp[]> = {
      pdf: [/^\[extracted text of Quarterly Report\.pdf — /, /\[page 1\]/, /Quarterly figures/],
      docx: [/^\[extracted text of Memo\.docx — /, /A memo about prices/],
      pptx: [/^\[extracted text of Pitch Deck Ü\.pptx — /, /\[slide 1\]\nOpening slide/, /\[slide 2\]\nClosing slide/],
      xlsx: [/^\[extracted text of Fees\.xlsx — /, /\[sheet: Fees\]/, /Setup/],
      odt: [/^\[extracted text of Open\.odt — /, /An open text/],
      odp: [/^\[extracted text of Open\.odp — /, /\[slide 1\]/, /An open slide/],
      ods: [/^\[extracted text of Open\.ods — /, /\[sheet: Budget\]/, /An open cell/],
    };
    for (const [id, patterns] of Object.entries(expected)) {
      const res = await client.callTool({ name: 'FILES_read_document', arguments: { itemId: id } });
      expect(res.isError, id).toBeFalsy();
      const text = toolText(res);
      for (const pattern of patterns) expect(text, id).toMatch(pattern);
      expect(text, id).toBe(await readFileText(id));
    }
  });

  it('does the same for a call from a chain', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const res = await client.callTool({ name: 'call_tool_chain', arguments: { code: "return FILES.read_document({ itemId: 'pptx' });" } });
    expect(JSON.parse(toolText(res)).result).toBe(await readFileText('pptx'));
  });

  it('tells the format from the bytes when the response names neither file nor type', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const text = toolText(await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'bare-pptx' } }));
    expect(text).toMatch(/^\[extracted text of document\.pptx — /);
    expect(text).toContain('Found by its bytes');
  });

  it('reads the file name as the one reader of that header does: the extended form first, and never a folder', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const twice = toolText(await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'two-names' } }));
    expect(twice).toMatch(/^\[extracted text of Bericht Ü\.docx — /);
    const foldered = toolText(await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'foldered-name' } }));
    expect(foldered).toMatch(/^\[extracted text of Plan\.docx — /);
  });

  it('answers an image or other binary file with its one-line description, never its bytes', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const image = toolText(await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'image' } }));
    expect(image).toMatch(/^\[image: logo\.png — image\/png, \d+ bytes, 1×1 px\]$/);
    expect(image).not.toContain('iVBOR');
    const video = toolText(await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'video' } }));
    expect(video).toBe('[clip.mp4 is a binary file (video/mp4, 10 bytes) — not readable as text.]');
  });

  it('names a response that gives no file name by its media type, from the table read_file describes a file by', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const video = toolText(await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'bare-video' } }));
    expect(video).toBe('[document.mp4 is a binary file (video/mp4, 10 bytes) — not readable as text.]');
    // A package's media type says less than its bytes do, so the bytes still decide.
    const packaged = toolText(await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'zip-typed-docx' } }));
    expect(packaged).toMatch(/^\[extracted text of document\.docx — /);
  });

  it('answers a damaged document with the refusal read_file gives', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const text = toolText(await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'damaged' } }));
    expect(text).toMatch(/^\[Broken\.pdf could not /);
    expect(text).toBe(await readFileText('damaged'));
  });

  it('reads in pages with declared offset and limit, which are never sent', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const whole = await readFileText('pptx');
    const page = toolText(await client.callTool({ name: 'FILES_read_document_paged', arguments: { itemId: 'pptx', offset: 5, limit: 20 } }));
    expect(page).toBe(whole.slice(5, 25));
    const rest = toolText(await client.callTool({ name: 'FILES_read_document_paged', arguments: { itemId: 'pptx', offset: 25 } }));
    expect(rest).toBe(whole.slice(25));
    expect(platform.queries.slice(-2)).toEqual([{}, {}]);
  });

  it('refuses a file over the limit, naming the limit, rather than cutting it off', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const res = await client.callTool({ name: 'FILES_read_document', arguments: { itemId: 'oversized' } });
    expect(res.isError).toBe(true);
    expect(toolText(res)).toContain('larger than the 50 MB (52428800 bytes) this tool reads as a document');
  });

  it('leaves a tool without the declaration exactly as it was', async () => {
    const platform = await startPlatform();
    const client = await connect(platform.baseUrl);
    const meta = toolText(await client.callTool({ name: 'FILES_get_meta', arguments: { itemId: 'docx' } }));
    expect(JSON.parse(meta)).toEqual({ id: 'docx', name: 'Memo.docx' });
    const raw = toolText(await client.callTool({ name: 'FILES_read_raw', arguments: { itemId: 'pdf' } }));
    expect(raw).not.toContain('[extracted text of');
    expect(raw.startsWith('%PDF-')).toBe(true);
  });
});
