import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rollup } from 'vite';
import { buildSandboxedHtmlIn } from './fixtures/sandboxed-document';
import type { PageConsent, PageToolsClient, answerToolCall, asToolCall } from '../../components/renderers/htmlToolBridge';

/** What the bundled fixture leaves on the host page: the renderer's tool bridge. */
type HostWindow = Window & {
  PageToolsHost: {
    PageConsent: typeof PageConsent;
    PageToolsClient: typeof PageToolsClient;
    answerToolCall: typeof answerToolCall;
    asToolCall: typeof asToolCall;
  };
  posted: Array<{ fn: string; isFile: boolean; isBlob: boolean; name: string | null; size: number; options: unknown }>;
};

/**
 * A page's `uploadFile`, round-tripped through the real intermediaries: the
 * `File` a real `<input type="file">` holds, structured-cloned by a real
 * `postMessage` out of a real sandboxed `srcdoc` frame (opaque origin, as
 * the file page's), answered by the renderer's own bridge code on the host
 * page, and sent by the browser's own `fetch` as the upload's raw body. The
 * unit suite answers each half against a stand-in for the other; this
 * proves what arrives at the upload endpoint is the file the page chose —
 * its name, and bytes with the same SHA-256 — and that the token travels in
 * the header and never into the frame.
 *
 * The server is answered here: the hosted MCP endpoint and the upload
 * endpoint, routed by the test, recording what reached them.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_ORIGIN = 'https://app.example';
const PAGE_PATH = 'Dashboards/Campaigns.html';
const TOKEN = 'upload-token-the-page-never-sees';

const HOST = `<!doctype html>
<html><body style="margin:0">
<iframe id="f" sandbox="allow-scripts" style="display:block;width:640px;height:200px;border:0"></iframe>
</body></html>`;

let hostBundle: string | null = null;

/** The renderer's tool bridge, bundled for a browser page once per run. */
async function bridgeBundle(): Promise<string> {
  if (hostBundle) return hostBundle;
  const built = (await build({
    configFile: false,
    root: path.resolve(here, 'fixtures'),
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false,
      minify: false,
      lib: { entry: path.resolve(here, 'fixtures/page-tools-host.ts'), formats: ['iife'], name: 'PageToolsHostBundle', fileName: () => 'page-tools-host.js' },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[];
  const outputs = Array.isArray(built) ? built : [built];
  const chunk = outputs.flatMap((o) => o.output).find((o): o is Rollup.OutputChunk => o.type === 'chunk');
  if (!chunk) throw new Error('the host bundle produced no chunk');
  hostBundle = chunk.code;
  return hostBundle;
}

interface Received {
  tools: Array<{ name: string; arguments: unknown; page: string | undefined }>;
  /** Each read of a page of part addresses, with the token header it carried. */
  pages: Array<{ url: string; token: string | undefined }>;
  /** Each part the bucket took: its number, its bytes, and any credential the app might have put on it. */
  parts: Array<{ part: number; bytes: Buffer; token: string | undefined; authorization: string | undefined }>;
}

/** The bucket the parts go to: another origin than the app, as an object storage is. */
const BUCKET = 'https://bucket.example';
/** Parts of 1 MB, so a 2 MB file is sent in two. */
const PART_BYTES = 1024 * 1024;

/** The bytes the bucket holds for the upload: its parts, in order. */
const joined = (received: Received): Buffer => Buffer.concat([...received.parts].sort((a, b) => a.part - b.part).map((p) => p.bytes));

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

async function host(page: Page) {
  const received: Received = { tools: [], pages: [], parts: [] };
  let size = 0;
  const cors = { 'access-control-allow-origin': APP_ORIGIN, 'access-control-allow-methods': 'PUT, GET, HEAD', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'ETag' };
  await page.route(`${BUCKET}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const headers = req.headers();
    received.parts.push({
      part: Number(new URL(req.url()).searchParams.get('partNumber')),
      bytes: req.postDataBuffer() ?? Buffer.alloc(0),
      token: headers['x-upload-token'],
      authorization: headers.authorization,
    });
    return route.fulfill({ status: 200, headers: { ...cors, etag: '"e"' }, body: '' });
  });
  await page.route(`${APP_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') {
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: HOST });
    }
    if (url.pathname === '/api/mcp') {
      const rpc = req.postDataJSON() as { id: number; params: { name: string; arguments: Record<string, unknown> } };
      const { name, arguments: args } = rpc.params;
      received.tools.push({ name, arguments: args, page: req.headers()['x-bevel-page'] });
      const body = (args.body ?? {}) as Record<string, unknown>;
      if (name === 'request_file_upload') size = Number(body.size);
      const structuredContent =
        name === 'request_file_upload'
          ? { token: TOKEN, place: 'bucket', partBytes: PART_BYTES, parts: Math.ceil(size / PART_BYTES), uploadUrl: `https://hexis.public.example/api/agent/uploads/${TOKEN}` }
          : { path: 'p', count: 1, total: 1, files: [{ path: 'p', outcome: 'created' }] };
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: 'ok' }], structuredContent } }),
      });
    }
    if (url.pathname === '/api/agent/uploads' && req.method() === 'GET') {
      received.pages.push({ url: req.url(), token: req.headers()['x-upload-token'] });
      const count = Math.ceil(size / PART_BYTES);
      const parts = Array.from({ length: count }, (_, i) => ({
        part: i + 1,
        bytes: i + 1 < count ? PART_BYTES : size - (count - 1) * PART_BYTES,
        url: `${BUCKET}/tenant/space/file/state?partNumber=${i + 1}&uploadId=u1&X-Amz-Signature=s`,
      }));
      return route.fulfill({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parts }) });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`${APP_ORIGIN}/`);
  await page.addScriptTag({ content: await bridgeBundle() });
  // What the renderer does with a frame's message (`HtmlRenderer.tsx`): only
  // from its own frame, parsed by `asToolCall`, answered by `answerToolCall`
  // with the page's client, the reply posted back to that frame. Allow is
  // given, so the upload runs; the card itself is the unit suite's.
  await page.evaluate((pagePath) => {
    const w = window as unknown as HostWindow;
    const frame = document.getElementById('f') as HTMLIFrameElement;
    const client = new w.PageToolsHost.PageToolsClient(pagePath, (input, init) => fetch(input, init));
    // Nothing remembered: this browser has allowed no page before.
    const consent = new w.PageToolsHost.PageConsent(() => Promise.resolve(true), { remembered: () => false, remember: () => undefined });
    w.posted = [];
    window.addEventListener('message', (event) => {
      if (event.source !== frame.contentWindow) return;
      const call = w.PageToolsHost.asToolCall(event.data);
      if (!call) return;
      const [file, options] = call.args;
      w.posted.push({
        fn: call.fn,
        isFile: file instanceof File,
        isBlob: file instanceof Blob,
        name: file instanceof File ? file.name : null,
        size: file instanceof Blob ? file.size : -1,
        options,
      });
      void w.PageToolsHost.answerToolCall(call, client, consent).then((reply) => frame.contentWindow!.postMessage(reply, '*'));
    });
  }, PAGE_PATH);
  const srcdoc = await buildSandboxedHtmlIn(page, {
    title: 'Campaigns',
    libModuleSources: [],
    bodyHtml: '<input id="pick" type="file">',
    toolBridge: true,
  });
  await page.evaluate((doc) => {
    (document.getElementById('f') as HTMLIFrameElement).srcdoc = doc;
  }, srcdoc);
  const frame = page.frameLocator('#f');
  await expect(frame.locator('#pick')).toBeAttached();
  // Everything the frame is ever told, so the test can say the token was never among it.
  await frame.locator('body').evaluate(() => {
    const w = window as unknown as { heard: string[] };
    w.heard = [];
    window.addEventListener('message', (event) => w.heard.push(JSON.stringify(event.data)));
  });
  const posted = () => page.evaluate(() => (window as unknown as HostWindow).posted);
  const heard = () => frame.locator('body').evaluate(() => (window as unknown as { heard: string[] }).heard);
  return { frame, received, posted, heard };
}

test.setTimeout(90_000);

test('a File from the page\'s input arrives at the bucket in parts with its bytes, the token in the header only', async ({ page }) => {
  const h = await host(page);
  const bytes = randomBytes(2 * 1024 * 1024);
  await h.frame.locator('#pick').setInputFiles({
    name: 'Easter plan.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: bytes,
  });

  const answer = await h.frame.locator('#pick').evaluate((input: HTMLInputElement) =>
    (window as unknown as { bevel: { tools: { uploadFile: (f: File, o: unknown) => Promise<unknown> } } }).bevel.tools.uploadFile(
      input.files![0]!,
      { branch: 'main', destination: 'Data/Campaigns/Easter' },
    ),
  );

  // The parent received the File itself, cloned whole by the browser.
  expect(await h.posted()).toEqual([
    {
      fn: 'uploadFile',
      isFile: true,
      isBlob: true,
      name: 'Easter plan.xlsx',
      size: bytes.length,
      options: { branch: 'main', destination: 'Data/Campaigns/Easter' },
    },
  ]);
  // The three steps, in order, as the page; the bucket got the very bytes chosen, in two parts.
  expect(h.received.tools.map((t) => t.name)).toEqual(['request_file_upload', 'apply_file_upload']);
  expect(h.received.tools.every((t) => t.page === encodeURIComponent(PAGE_PATH))).toBe(true);
  expect(h.received.tools[0]!.arguments).toEqual({ body: { branch: 'main', path: 'Data/Campaigns/Easter/Easter plan.xlsx', size: bytes.length } });
  expect(h.received.tools[1]!.arguments).toEqual({ body: { token: TOKEN, all: true } });
  // The part addresses read on the app's own origin, the token in the header and never in the address.
  expect(h.received.pages).toEqual([{ url: `${APP_ORIGIN}/api/agent/uploads?from=1&count=20`, token: TOKEN }]);
  // Each part at its own length: a wrong cut could still join to the same bytes.
  expect([...h.received.parts].sort((a, b) => a.part - b.part).map((p) => [p.part, p.bytes.length])).toEqual([
    [1, PART_BYTES],
    [2, PART_BYTES],
  ]);
  expect(sha(joined(h.received))).toBe(sha(bytes));
  // A part carries no credential of the app: its address carries its own.
  expect(h.received.parts.every((p) => p.token === undefined && p.authorization === undefined)).toBe(true);
  // The page got the apply's answer, and never the token.
  expect(answer).toEqual({ path: 'p', count: 1, total: 1, files: [{ path: 'p', outcome: 'created' }] });
  const heard = await h.heard();
  expect(heard.length).toBeGreaterThan(0);
  expect(heard.join('\n')).not.toContain(TOKEN);
});

test('a Blob built in the page, with a `name` option, arrives under that name with its bytes', async ({ page }) => {
  const h = await host(page);
  const answer = await h.frame.locator('body').evaluate(() => {
    const data = new Uint8Array(300_000);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 31 + 7) % 256;
    return (window as unknown as { bevel: { tools: { uploadFile: (f: Blob, o: unknown) => Promise<unknown> } } }).bevel.tools.uploadFile(
      new Blob([data], { type: 'text/csv' }),
      { branch: 'main', destination: 'Data/Exports', name: 'rows.csv', mode: 'overwrite' },
    );
  });
  const expected = Buffer.alloc(300_000);
  for (let i = 0; i < expected.length; i += 1) expected[i] = (i * 31 + 7) % 256;

  expect(await h.posted()).toEqual([
    {
      fn: 'uploadFile',
      isFile: false,
      isBlob: true,
      name: null,
      size: expected.length,
      options: { branch: 'main', destination: 'Data/Exports', name: 'rows.csv', mode: 'overwrite' },
    },
  ]);
  expect(sha(joined(h.received))).toBe(sha(expected));
  expect(h.received.tools[0]!.arguments).toEqual({ body: { branch: 'main', path: 'Data/Exports/rows.csv', size: expected.length, mode: 'overwrite' } });
  expect(h.received.tools[1]!.arguments).toEqual({ body: { token: TOKEN, all: true } });
  expect((answer as { count: number }).count).toBe(1);
});
