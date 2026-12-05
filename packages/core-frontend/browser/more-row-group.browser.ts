import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rollup } from 'vite';

/**
 * Closed rows of one group close each other, in a real browser.
 *
 * `MoreRow` does not close anything itself: rows of a group are `<details>`
 * sharing a `name`, and the BROWSER shuts the open one when another of the
 * group opens (the HTML exclusive accordion). The unit suite's happy-dom
 * does not implement that, so it can only check the attribute; whether the
 * closing happens is asked of Chromium, over the real component
 * (Round-Trip Through the Real Intermediary). External agent access and the
 * connect-your-agent picker rely on it for their rows.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

let pageBundle: string | undefined;
async function bundle(): Promise<string> {
  if (pageBundle) return pageBundle;
  const built = (await build({
    configFile: false,
    root: path.resolve(here, 'fixtures'),
    logLevel: 'silent',
    esbuild: { jsx: 'automatic' },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      minify: false,
      lib: { entry: path.resolve(here, 'fixtures/more-rows.tsx'), formats: ['iife'], name: 'MoreRows', fileName: () => 'more-rows.js' },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[];
  const outputs = Array.isArray(built) ? built : [built];
  const chunk = outputs.flatMap((o) => o.output).find((o): o is Rollup.OutputChunk => o.type === 'chunk');
  if (!chunk) throw new Error('the page bundle produced no chunk');
  pageBundle = chunk.code;
  return pageBundle;
}

async function mount(page: Page) {
  await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
  await page.addScriptTag({ content: await bundle() });
  await page.evaluate(() => window.mountMoreRows());
  await page.waitForSelector('[data-testid="elsewhere"]');
}

/** Whether the row with this test id is open, as the browser holds it. */
const isOpen = (page: Page, id: string) =>
  page.locator(`[data-testid="${id}"]`).evaluate((el) => (el as HTMLDetailsElement).open);

/** Open a row the way a reader does: a click on its title. */
const open = (page: Page, title: string) => page.locator('summary', { hasText: title }).click();

// Bundling the component with vite takes most of this, more under a parallel run.
test.setTimeout(90_000);

test('opening a row closes the open row of its group, and only of its group', async ({ page }) => {
  await mount(page);

  await open(page, 'Elsewhere');
  await open(page, 'First');
  expect(await isOpen(page, 'first')).toBe(true);

  await open(page, 'Second');
  expect(await isOpen(page, 'second')).toBe(true);
  expect(await isOpen(page, 'first')).toBe(false);
  // Another group is not this group's business.
  expect(await isOpen(page, 'elsewhere')).toBe(true);
});
