import { expect, test, type Page } from '@playwright/test';
import { buildSandboxedHtmlIn } from './fixtures/sandboxed-document';

/**
 * An image in an HTML page's frame, in a real browser, over a real sandboxed
 * `srcdoc` frame under the policy the sandbox builder writes.
 *
 * What a stand-in document cannot answer: that the browser lets an `<img>`
 * of the frame load from the server's download links, served the way that
 * route serves them (an attachment, `nosniff`, no credentials on the
 * request), and that it still refuses every other address, the same server's
 * included.
 */

const SERVER = 'https://kb.test';
const LINK = `${SERVER}/api/agent/downloads/one-time-token`;
const ELSEWHERE_ON_THE_SERVER = `${SERVER}/api/workspaces/main/raw?path=q3.png`;
const ANOTHER_SERVER = 'https://elsewhere.test/q3.png';

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const HOST = `<!doctype html>
<html><body style="margin:0">
<iframe id="page" sandbox="allow-scripts" style="width:600px;height:200px"></iframe>
</body></html>`;

/** A page that sets one address as an image's `src` and says how the load ended. */
const pageBody = (src: string) => `<img id="shown" width="40" height="40">
<p id="state">loading</p>
<script type="module">
  const img = document.getElementById('shown');
  const state = document.getElementById('state');
  img.addEventListener('load', () => { state.textContent = 'loaded ' + img.naturalWidth; });
  img.addEventListener('error', () => { state.textContent = 'refused'; });
  img.src = ${JSON.stringify(src)};
</script>`;

/** Mount a page that shows `src`, in a frame built with or without the address its images may load from. */
async function show(page: Page, src: string, imageSources: string[] | undefined) {
  const asked: string[] = [];
  // The download route's own answer: an attachment of the file's type, never cached, never sniffed.
  await page.route(/^https:\/\/(kb|elsewhere|storage)\.test\//, async (route) => {
    asked.push(route.request().url());
    await route.fulfill({
      status: 200,
      body: PNG,
      headers: {
        'Content-Type': 'image/png',
        'Content-Disposition': 'attachment; filename="q3.png"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
  await page.setContent(HOST);
  const doc = await buildSandboxedHtmlIn(page, { title: 'page', libModuleSources: [], bodyHtml: pageBody(src), imageSources });
  await page.evaluate((srcdoc) => {
    (document.getElementById('page') as HTMLIFrameElement).srcdoc = srcdoc;
  }, doc);
  const state = page.frameLocator('#page').locator('#state');
  await expect(state).not.toHaveText('loading');
  return { state: await state.textContent(), asked };
}

/** What the server names: its own download address, and the folder of the bucket its object storage answers files from. */
const SOURCES = [`${SERVER}/api/agent/downloads/`, 'https://storage.test/bucket/tenant/'];
/** A link the object storage signed, and the same bucket outside this deployment's folder. */
const STORAGE_LINK = 'https://storage.test/bucket/tenant/space/file/state?X-Amz-Expires=900&X-Amz-Signature=abc';
const ELSEWHERE_IN_THE_BUCKET = 'https://storage.test/bucket/another-tenant/q3.png';

test("an image of the page loads from one of the server's download links", async ({ page }) => {
  const { state, asked } = await show(page, LINK, SOURCES);
  expect(state).toBe('loaded 1');
  expect(asked).toEqual([LINK]);
});

test("an image of the page loads from the object storage's own link", async ({ page }) => {
  const { state, asked } = await show(page, STORAGE_LINK, SOURCES);
  expect(state).toBe('loaded 1');
  expect(asked).toEqual([STORAGE_LINK]);
});

test('no other folder of the bucket loads', async ({ page }) => {
  const { state, asked } = await show(page, ELSEWHERE_IN_THE_BUCKET, SOURCES);
  expect(state).toBe('refused');
  expect(asked).toEqual([]);
});

test('no other address of the same server loads, and no request for it leaves the frame', async ({ page }) => {
  const { state, asked } = await show(page, ELSEWHERE_ON_THE_SERVER, SOURCES);
  expect(state).toBe('refused');
  expect(asked).toEqual([]);
});

test('no other server loads', async ({ page }) => {
  const { state, asked } = await show(page, ANOTHER_SERVER, SOURCES);
  expect(state).toBe('refused');
  expect(asked).toEqual([]);
});

test('a frame built without the address loads no link at all', async ({ page }) => {
  const { state, asked } = await show(page, LINK, undefined);
  expect(state).toBe('refused');
  expect(asked).toEqual([]);
});
