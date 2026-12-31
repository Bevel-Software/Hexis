import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { compile } from 'tailwindcss';
import { build, type Rollup } from 'vite';

/**
 * A full-screen link (`?fullscreen=1`) on a slow server, in a real browser.
 *
 * What the unit suite's happy-dom cannot answer: what is painted between two
 * waits, what lies on top of what, and what `inert` keeps the keyboard out
 * of. So the REAL app shell is opened at the link in Chromium, with its own
 * stylesheet, and every answer the way to the page waits on is held back and
 * let go one at a time, at the network (Round-Trip Through the Real
 * Intermediary).
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ORIGIN = 'http://link.test';

/** The app, bundled for a browser once per run. */
let appBundle: string | undefined;
async function bundle(): Promise<string> {
  if (appBundle) return appBundle;
  const built = (await build({
    configFile: false,
    root: path.resolve(here, 'fixtures'),
    logLevel: 'silent',
    esbuild: { jsx: 'automatic' },
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.DEMO_EXPIRY': '""' },
    build: {
      write: false,
      minify: false,
      lib: { entry: path.resolve(here, 'fixtures/full-screen-link.tsx'), formats: ['iife'], name: 'FullScreenLink', fileName: () => 'app.js' },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[];
  const outputs = Array.isArray(built) ? built : [built];
  const chunk = outputs.flatMap((o) => o.output).find((o): o is Rollup.OutputChunk => o.type === 'chunk');
  if (!chunk) throw new Error('the app bundle produced no chunk');
  appBundle = chunk.code;
  return appBundle;
}

/** What `compile` takes from a loaded plugin (`@plugin "@tailwindcss/typography"`). */
type TailwindModule = Awaited<ReturnType<NonNullable<NonNullable<Parameters<typeof compile>[1]>['loadModule']>>>['module'];

/** The app's stylesheet, `src/index.css`, built for every class the bundle names. */
let stylesheet: string | undefined;
async function css(): Promise<string> {
  if (stylesheet) return stylesheet;
  const appCss = path.resolve(here, '../src/index.css');
  const tailwindCss = require.resolve('tailwindcss/index.css');
  const compiled = await compile(readFileSync(appCss, 'utf8'), {
    base: path.dirname(appCss),
    loadStylesheet: async (id, base) => {
      const file = id === 'tailwindcss' ? tailwindCss : path.resolve(base, id);
      return { path: file, base: path.dirname(file), content: readFileSync(file, 'utf8') };
    },
    loadModule: async (id, base) => {
      const file = require.resolve(id, { paths: [base] });
      const loaded = (await import(file)) as { default: TailwindModule };
      return { path: file, base: path.dirname(file), module: loaded.default };
    },
  });
  const candidates = Array.from(new Set((await bundle()).split(/[\s"'`,;{}()<>=]+/).filter(Boolean)));
  stylesheet = compiled.build(candidates);
  return stylesheet;
}

const KB = 'knowledge-base';
/** The page the links lead to, and a file of Skills & Tools that is no skill's. Each has an id. */
const PAGE = `${KB}/KnowledgeBase/Reports/Roadmap.md`;
const NOTES = `${KB}/Plugins/notes.md`;
const IDS: Record<string, string> = { 'roadmap-page': PAGE, 'plugin-notes': NOTES };
const TEXT: Record<string, string> = { [PAGE]: '# Roadmap\n\nThe plan for the year.\n', [NOTES]: '# Notes\n\nThe plan for the plugins.\n' };

const file = (relativePath: string) => ({ name: path.posix.basename(relativePath), relativePath, type: 'file' });
const folder = (relativePath: string, children: unknown[]) => ({ name: path.posix.basename(relativePath) || '.', relativePath, type: 'directory', children });
const TREE = folder('.', [
  folder(KB, [folder(`${KB}/KnowledgeBase`, [folder(`${KB}/KnowledgeBase/Reports`, [file(PAGE)])]), folder(`${KB}/Plugins`, [file(NOTES)])]),
]);
const space = (id: string, name: string, app: string) => ({
  id, name, app, description: '', owned: false, kind: 'space', source: 'hexis', repositoryKey: 'primary', defaultBranch: 'main', folder: name, mirror: null,
});

/** What the server answers at `url`; undefined is a 404. */
function answer(url: URL): unknown {
  const { pathname, searchParams } = url;
  switch (pathname) {
    case '/api/config':
      return { branchModel: { defaultBranch: 'main', protectedBranches: ['main'] }, kbDirName: KB };
    case '/api/auth/me':
      return { id: 'u-ada', email: 'ada@example.com', name: 'Ada', onboardingDone: true };
    case '/api/setup/status':
      return { complete: true, isAdmin: false };
    case '/api/spaces':
      return { spaces: [space('sp-kb', 'KnowledgeBase', 'knowledge'), space('sp-plugins', 'Plugins', 'skills')], mayManage: false };
    case '/api/workspace':
      return { workspace: { id: 'main', kbDirName: KB }, fileTree: TREE };
    case '/api/workspace/main/files':
      return TREE;
    case '/api/workspace/main/workflow/branch-status':
      return { branch: 'main', hasUpstream: true, unmergedFromUpstream: false };
    case '/api/workspace/main/workflow/branches':
      return [];
    case '/api/workspace/main/file': {
      const content = TEXT[searchParams.get('path') ?? ''];
      return content === undefined ? undefined : { content };
    }
    case '/api/workspace/main/resolve-path': {
      const id = Object.keys(IDS).find((key) => IDS[key] === searchParams.get('path'));
      return id && { id };
    }
    default: {
      const id = /^\/api\/workspace\/main\/resolve-id\/([^/]+)$/.exec(pathname)?.[1];
      return id && IDS[id] && { workspacePath: IDS[id] };
    }
  }
}

/** The answers a test holds back, by the start of their path. */
const SIGN_IN = '/api/auth/me';
const SETUP = '/api/setup/status';
const SPACES = '/api/spaces';
const ID = '/api/workspace/main/resolve-id/';
const READ = '/api/workspace/main/file?';

declare global {
  interface Window {
    /** What the watcher saw of the app, in the frames before the page was there. Empty is what a full-screen link promises. */
    seenOfTheApp: string[];
    /** The app's controls that can be reached now, and what of it lies on top at a point of the window. */
    showsOfTheApp(): string[];
  }
}

/**
 * Open `at` with the answers in `held` kept back, watching every frame from
 * the first. `release` lets one go, once the app has asked for it.
 */
async function open(page: Page, at: string, held: readonly string[] = []) {
  const [script, style] = await Promise.all([bundle(), css()]);
  const gates = new Map(
    held.map((prefix) => {
      let asked = () => {};
      let release = () => {};
      return [prefix, { asked: new Promise<void>((r) => (asked = r)), go: new Promise<void>((r) => (release = r)), ask: () => asked(), release: () => release() }];
    }),
  );
  await page.addInitScript(() => {
    localStorage.setItem('bevel_token', 'session');
    const OURS = '[data-full-screen-loading], [data-full-screen]';
    window.showsOfTheApp = () => {
      const name = (el: Element) => `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? ''}`;
      const reachable = [...document.querySelectorAll('a[href], button, input, select, textarea, iframe, [tabindex]')]
        .filter((el) => !el.closest(OURS) && !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true }))
        .map((el) => `reachable: ${name(el)}`);
      const onTop: string[] = [];
      for (let x = 5; x < innerWidth; x += innerWidth / 8) {
        for (let y = 5; y < innerHeight; y += innerHeight / 8) {
          const el = document.elementFromPoint(x, y);
          if (el && !el.closest(OURS)) onTop.push(`on top: ${name(el)}`);
        }
      }
      return [...reachable, ...onTop];
    };
    window.seenOfTheApp = [];
    const watch = () => {
      if (document.querySelector('[data-full-screen]')) return;
      // From the frame the app draws its first thing in.
      if (document.getElementById('root')?.hasChildNodes()) window.seenOfTheApp.push(...window.showsOfTheApp());
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
    if (!url.pathname.startsWith('/api/')) {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><meta charset="utf-8"><style>${style}</style><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
      });
    }
    const gate = [...gates].find(([prefix]) => `${url.pathname}${url.search}`.startsWith(prefix))?.[1];
    if (gate) {
      gate.ask();
      await gate.go;
    }
    const body = answer(url);
    return route.fulfill({ status: body === undefined ? 404 : 200, contentType: 'application/json', body: JSON.stringify(body ?? {}) });
  });
  await page.goto(`${ORIGIN}${at}`);
  return {
    /** Wait until the app waits on this answer. */
    asked: (prefix: string) => gates.get(prefix)!.asked,
    release: (prefix: string) => gates.get(prefix)!.release(),
  };
}

const cover = (page: Page) => page.locator('[data-full-screen-loading]');
const view = (page: Page) => page.locator('[data-full-screen]');
const exit = (page: Page) => page.getByRole('button', { name: 'Exit full screen' });
const address = (page: Page) => page.evaluate(() => location.pathname + location.search);

/** The cover is up, alone: nothing of the app shows or can be reached, and Tab finds only the way out. */
async function expectOnlyTheCover(page: Page) {
  await expect(cover(page)).toBeVisible();
  await expect(exit(page)).toBeFocused();
  expect(await page.evaluate(() => window.showsOfTheApp())).toEqual([]);
  for (const key of ['Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest('[data-full-screen-loading]') !== null)).toBe(true);
  }
  await exit(page).focus();
}

// In order, in one worker: the app is bundled once per run, not once per test.
test.describe.configure({ mode: 'default' });
// Bundling the whole app takes a while, more under a parallel run.
test.beforeAll(async () => {
  test.setTimeout(180_000);
  await css();
});

const LINKS = [
  { by: 'its address', at: '/knowledge/KnowledgeBase/Reports/Roadmap.md', waits: [SIGN_IN, SETUP, SPACES, READ], says: 'The plan for the year.' },
  { by: 'its id', at: '/knowledge/KnowledgeBase/roadmap-page', waits: [SIGN_IN, SETUP, SPACES, ID, READ], says: 'The plan for the year.' },
  { by: 'its id, from before spaces', at: '/workspace/main/roadmap-page', waits: [SIGN_IN, SETUP, SPACES, ID, READ], says: 'The plan for the year.' },
  { by: 'its id, in Skills & Tools', at: '/skills-and-tools/Plugins/plugin-notes', waits: [SIGN_IN, SETUP, SPACES, ID, READ], says: 'The plan for the plugins.' },
];

for (const { by, at, waits, says } of LINKS) {
  test(`a full-screen link to a page by ${by} shows nothing of the app on the way to the page`, async ({ page }) => {
    const server = await open(page, `${at}?fullscreen=1`, waits);
    await expect(cover(page)).toBeVisible();
    // One cover from the first wait to the last: the element is never another one.
    const first = await cover(page).elementHandle();
    for (const wait of waits) {
      await server.asked(wait);
      await expectOnlyTheCover(page);
      expect(await first!.evaluate((el) => el.isConnected)).toBe(true);
      server.release(wait);
    }
    await expect(view(page)).toContainText(says);
    await expect(cover(page)).toHaveCount(0);
    // The page has the focus the cover had, and no frame on the way showed the app.
    await expect(exit(page)).toBeFocused();
    expect(await page.evaluate(() => window.seenOfTheApp)).toEqual([]);
  });

  // From the last two waits: the address is put right after each of them.
  for (const last of waits.slice(-2)) test(`leaving full screen on the way to a page by ${by} stays left (${last})`, async ({ page }) => {
    const server = await open(page, `${at}?fullscreen=1`, [last]);
    await server.asked(last);
    await expect(exit(page)).toBeFocused();
    await exit(page).click();
    await expect(cover(page)).toHaveCount(0);
    expect(await address(page)).not.toContain('fullscreen');

    server.release(last);
    await expect(page.getByText(says)).toBeVisible();
    // Settled on the address by id, where every one of these links ends.
    await expect.poll(() => address(page)).toMatch(/\/(roadmap-page|plugin-notes)$/);
    await expect(view(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible();
    // The app is there again, for the keyboard too.
    expect(await page.evaluate(() => window.showsOfTheApp().filter((what) => what.startsWith('reachable')).length)).toBeGreaterThan(0);
  });
}

test('leaving the cover gives the focus back to where it was in the app', async ({ page }) => {
  const server = await open(page, '/knowledge/KnowledgeBase', [READ]);
  const control = page.getByRole('banner').getByRole('button').first();
  await control.focus();
  // A full-screen link followed inside the app.
  await page.evaluate(() => {
    history.pushState(null, '', '/knowledge/KnowledgeBase/roadmap-page?fullscreen=1');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await server.asked(READ);
  await expectOnlyTheCover(page);
  await page.keyboard.press('Escape');
  await expect(cover(page)).toHaveCount(0);
  await expect(control).toBeFocused();
});

test('a link that does not ask for full screen waits in the app, as it did', async ({ page }) => {
  const server = await open(page, '/knowledge/KnowledgeBase/roadmap-page', [SPACES, READ]);
  await server.asked(SPACES);
  await expect(page.getByText('Loading…')).toBeVisible();
  await expect(cover(page)).toHaveCount(0);
  server.release(SPACES);
  await server.asked(READ);
  await expect(page.getByText('Opening Roadmap.md…')).toBeVisible();
  await expect(cover(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.showsOfTheApp().length)).toBeGreaterThan(0);
  server.release(READ);
  await expect(page.getByText('The plan for the year.')).toBeVisible();
  await expect(view(page)).toHaveCount(0);
});
