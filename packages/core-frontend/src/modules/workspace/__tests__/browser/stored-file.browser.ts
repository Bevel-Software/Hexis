import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rollup } from 'vite';
import type { StoredFileHost } from './fixtures/stored-file-host';

/**
 * A file the object storage keeps, opened and downloaded by the app's own code
 * in a real browser: two servers on two origins, the app's answering with a
 * redirect to the bucket's link, as `GET /workspace/:id/file/raw` does. What
 * only a browser can answer: that the app's own reads send the bucket no
 * session, that the redirect is a request the bucket's CORS rule lets the page
 * read, and that a download is the browser's own, with none of the file in the
 * page.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
type HostWindow = Window & { StoredFileHost: StoredFileHost };

async function bundle(): Promise<string> {
  const built = (await build({
    configFile: false,
    root: path.resolve(here, 'fixtures'),
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false,
      minify: false,
      lib: { entry: path.resolve(here, 'fixtures/stored-file-host.ts'), formats: ['iife'], name: 'StoredFileHostBundle', fileName: () => 'host.js' },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[];
  const chunk = (Array.isArray(built) ? built : [built]).flatMap((o) => o.output).find((o): o is Rollup.OutputChunk => o.type === 'chunk');
  if (!chunk) throw new Error('the host bundle produced no chunk');
  return chunk.code;
}

const listen = async (host: string, answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; origin: string }> => {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://${host}:${(server.address() as AddressInfo).port}` };
};

const BYTES = randomBytes(3 * 1024 * 1024);
const TEXT = '{"in":"the bucket"}';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><script>fetch("/ran")</script></svg>';
let script: string;
let app: { server: Server; origin: string };
let bucket: { server: Server; origin: string };
/** Every request that reached the bucket. */
let reached: Array<{ method: string; url: string; authorization?: string; cookie?: string }>;

test.beforeAll(async () => {
  script = await bundle();
});

test.beforeEach(async () => {
  reached = [];
  // Another host than the app, as a bucket is: a cookie is sent to every port of its host.
  bucket = await listen('localhost', (req, res) => {
    const url = new URL(req.url!, 'http://bucket');
    reached.push({ method: req.method!, url: url.pathname, authorization: req.headers.authorization, cookie: req.headers.cookie });
    // The rule Hexis sets on the bucket: the app's origin, and no credentials.
    if (req.headers.origin === app.origin) res.setHeader('access-control-allow-origin', app.origin);
    const as = url.searchParams.get('as');
    if (as) res.setHeader('content-disposition', as);
    const svg = url.pathname.endsWith('.svg');
    res.setHeader('content-type', svg ? 'image/svg+xml' : 'application/octet-stream');
    res.end(svg ? SVG : url.pathname === '/kept/data.json' ? TEXT : BYTES);
  });
  app = await listen('127.0.0.1', (req, res) => {
    const url = new URL(req.url!, 'http://app');
    if (url.pathname === '/') {
      res.setHeader('content-type', 'text/html');
      res.setHeader('set-cookie', 'bevel_token=session; HttpOnly; SameSite=Lax; Path=/');
      return res.end('<!doctype html><p>the app</p>');
    }
    // The bearer the page sends, else the cookie a browser's own request carries.
    if (req.headers.authorization !== 'Bearer session' && !req.headers.cookie?.includes('bevel_token=session')) {
      return res.writeHead(401).end();
    }
    const name = url.searchParams.get('path')?.split('/').pop();
    const link = `${bucket.origin}/kept/${name}?signature=s`;
    if (url.pathname === '/api/workspace/ws/file/raw') {
      const as = url.searchParams.get('download') === '1' || name?.endsWith('.svg') ? `attachment; filename="${name}"` : 'inline';
      return res.writeHead(302, { location: `${link}&as=${encodeURIComponent(as)}`, 'cache-control': 'no-store' }).end();
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ content: null, stored: { url: link, bytes: TEXT.length, state: 'k@', text: true } }));
  });
});

test.afterEach(() => {
  for (const { server } of [app, bucket]) {
    server.closeAllConnections();
    server.close();
  }
});

async function openApp(page: Page): Promise<void> {
  await page.goto(`${app.origin}/`);
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as HostWindow).StoredFileHost.setToken('session'));
}

/** One plain `GET`, with nothing of the session: a preflight would be an `OPTIONS` before it. */
const onePlainGet = (url: string) => [{ method: 'GET', url, authorization: undefined, cookie: undefined }];

test('a viewer reads the file through the redirect, and the text of one that is text from its link', async ({ page }) => {
  // On the app's own host, whose cookie goes to every port of it: only how the app asks keeps the session from this bucket.
  bucket.origin = bucket.origin.replace('localhost', '127.0.0.1');
  await openApp(page);
  // A request that takes the cookie along is seen with it here.
  await page.evaluate((url) => fetch(url, { credentials: 'include' }).catch(() => undefined), `${bucket.origin}/kept/pic.png`);
  expect(reached.map((r) => r.cookie)).toEqual(['bevel_token=session']);

  reached = [];
  const bytes = await page.evaluate(async () => {
    const { authFetch, rawFileUrl } = (window as unknown as HostWindow).StoredFileHost;
    const res = await authFetch(rawFileUrl('ws', 'kb/pic.png'));
    return { ok: res.ok, size: (await res.blob()).size };
  });
  expect(bytes).toEqual({ ok: true, size: BYTES.byteLength });
  expect(reached).toEqual(onePlainGet('/kept/pic.png'));

  reached = [];
  expect(await page.evaluate(() => (window as unknown as HostWindow).StoredFileHost.readFile('ws', 'kb/data.json'))).toBe(TEXT);
  expect(reached).toEqual(onePlainGet('/kept/data.json'));
});

test('an SVG is drawn on a page, and opened in a tab it is saved, not run', async ({ page, context }) => {
  await openApp(page);
  const src = await page.evaluate(() => (window as unknown as HostWindow).StoredFileHost.rawFileUrl('ws', 'kb/pic.svg'));
  const width = await page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img.naturalWidth;
  }, src);
  expect(width).toBe(40);

  const tab = await context.newPage();
  const downloading = tab.waitForEvent('download');
  // The navigation ends as a download, which `goto` reports as a failure.
  await tab.goto(`${app.origin}${src}`).catch(() => undefined);
  expect((await downloading).suggestedFilename()).toBe('pic.svg');
  expect(reached.map((r) => r.url)).toEqual(['/kept/pic.svg', '/kept/pic.svg']);
});

test('a download is the browser\'s own, from the bucket, under the file\'s name', async ({ page }) => {
  await openApp(page);
  const downloading = page.waitForEvent('download');
  const outcome = await page.evaluate(() => {
    const { downloadViaBlob, rawFileUrl } = (window as unknown as HostWindow).StoredFileHost;
    return downloadViaBlob(rawFileUrl('ws', 'kb/master.psd', { download: true }), 'master.psd');
  });
  expect(outcome).toEqual({ ok: true });
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('master.psd');
  expect((await readFile(await download.path())).equals(BYTES)).toBe(true);
  // Fetched once, by the download: the page asked the app only, and is still there.
  expect(reached).toEqual(onePlainGet('/kept/master.psd'));
  expect(page.url()).toBe(`${app.origin}/`);
});
