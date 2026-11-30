import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import '@utcp/http';
import { CallTemplateSerializer } from '@utcp/sdk';
import { CodeModeUtcpClient, type CodeModeUtcpClient as Client } from '@utcp/code-mode';
import { registerManual } from '../dispatch.js';
import { captureBinaryResponse, fileNameFromDisposition } from '../binary-responses.js';

/**
 * An http tool's response kept as bytes, over a real HTTP round-trip through a
 * real UTCP client: inside `captureBinaryResponse` the body comes back as the
 * bytes that were sent (after a redirect too), with the response's media type
 * and file name; outside it, exactly as the stock protocol decodes it; and a
 * body over the limit is reported as too large, never handed back cut off.
 */

/** Bytes no UTF-8 decode survives: a decoded-then-re-encoded copy would differ. */
const BINARY = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0xfe, 0x80, 0x81, 0xc3, 0x28, 0x0a]);

let server: Server | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.close().catch(() => {});
  client = undefined;
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

/** A server with one tool, `file`, that redirects once and then answers with {@link BINARY} (or `size` bytes). */
async function serve(): Promise<{ base: string; requests: Array<{ path: string; headers: Record<string, unknown> }> }> {
  const requests: Array<{ path: string; headers: Record<string, unknown> }> = [];
  let base = '';
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    requests.push({ path: url.pathname, headers: { ...req.headers } });
    if (url.pathname === '/manual') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          utcp_version: '1.1.0',
          manual_version: '1.0.0',
          tools: [
            {
              name: 'file',
              description: 'Fetch a file.',
              inputs: { type: 'object', properties: { size: { type: 'number' } } },
              outputs: { type: 'string', format: 'document' },
              tags: [],
              tool_call_template: { call_template_type: 'http', http_method: 'GET', url: `${base}/file`, content_type: 'application/json' },
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname === '/file') {
      res.writeHead(302, { location: `/download${url.search}` });
      res.end();
      return;
    }
    const size = Number(url.searchParams.get('size') ?? '0');
    res.writeHead(200, {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="plain.pdf"; filename*=UTF-8''Q3%20%C3%BCbersicht.pdf`,
    });
    res.end(size > 0 ? Buffer.alloc(size, 0x41) : BINARY);
  });
  const port = await new Promise<number>((r) => server!.listen(0, () => r((server!.address() as { port: number }).port)));
  base = `http://127.0.0.1:${port}`;
  return { base, requests };
}

async function connect(base: string): Promise<Client> {
  client = await CodeModeUtcpClient.create(process.cwd(), { variables: {} } as never);
  const manual = new CallTemplateSerializer().validateDict({
    name: 'NS',
    call_template_type: 'http',
    http_method: 'GET',
    url: `${base}/manual`,
    content_type: 'application/json',
  });
  expect(await registerManual(client, manual)).toEqual({ ok: true });
  return client;
}

describe('captureBinaryResponse', () => {
  it('hands back the exact bytes of a file, after the redirect, with its media type and file name', async () => {
    const { base, requests } = await serve();
    const c = await connect(base);
    const capture = await captureBinaryResponse(() => c.callTool('NS.file', {}));
    expect(capture.ok).toBe(true);
    if (!capture.ok) return;
    expect(Buffer.isBuffer(capture.value)).toBe(true);
    expect((capture.value as Buffer).equals(BINARY)).toBe(true);
    expect(capture.meta).toEqual({ contentType: 'application/pdf', fileName: 'Q3 übersicht.pdf' });
    // The marker that switches the request never leaves the process.
    for (const r of requests) expect(Object.keys(r.headers).some((h) => h.startsWith('x-utcp-binary-response'))).toBe(false);
  });

  it('leaves a call outside a capture exactly as the stock protocol answers it', async () => {
    const { base } = await serve();
    const c = await connect(base);
    const value = await c.callTool('NS.file', {});
    expect(typeof value).toBe('string');
    expect(Buffer.from(value as string, 'utf8').equals(BINARY)).toBe(false);
  });

  it('keeps the streaming call of a captured tool as bytes too', async () => {
    const { base } = await serve();
    const c = await connect(base);
    const capture = await captureBinaryResponse(async () => {
      const chunks: unknown[] = [];
      for await (const chunk of c.callToolStreaming('NS.file', {})) chunks.push(chunk);
      return chunks;
    });
    expect(capture.ok && (capture.value[0] as Buffer).equals(BINARY)).toBe(true);
  });

  it('reports a body over the limit as too large, and hands back nothing of it', async () => {
    const { base } = await serve();
    const c = await connect(base);
    const capture = await captureBinaryResponse(() => c.callTool('NS.file', { size: 4096 }), 1024);
    expect(capture).toEqual({ ok: false, tooLarge: true, maxBytes: 1024 });
    // At the limit is not over it.
    const atLimit = await captureBinaryResponse(() => c.callTool('NS.file', { size: 1024 }), 1024);
    expect(atLimit.ok && (atLimit.value as Buffer).length).toBe(1024);
  });

  it('keeps two concurrent calls apart: only the captured one is bytes', async () => {
    const { base } = await serve();
    const c = await connect(base);
    const [captured, plain] = await Promise.all([captureBinaryResponse(() => c.callTool('NS.file', {})), c.callTool('NS.file', {})]);
    expect(captured.ok && Buffer.isBuffer(captured.value)).toBe(true);
    expect(typeof plain).toBe('string');
  });
});

describe('fileNameFromDisposition', () => {
  it('prefers the UTF-8 name, falls back to the plain one, and never keeps a folder', () => {
    expect(fileNameFromDisposition(`attachment; filename="a.pdf"; filename*=UTF-8''b%20c.pdf`)).toBe('b c.pdf');
    expect(fileNameFromDisposition('attachment; filename="say \\"hi\\".docx"')).toBe('say "hi".docx');
    expect(fileNameFromDisposition('attachment; filename=deck.pptx')).toBe('deck.pptx');
    expect(fileNameFromDisposition('attachment; filename="../../etc/x.pdf"')).toBe('x.pdf');
    expect(fileNameFromDisposition('inline')).toBeUndefined();
    expect(fileNameFromDisposition(undefined)).toBeUndefined();
  });
});
