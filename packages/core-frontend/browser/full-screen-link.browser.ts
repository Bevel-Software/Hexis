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
 * waits, what lies on top of what, and what a modal cover keeps the keyboard
 * out of. So the REAL app shell is opened at the link in Chromium, with its own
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
function answer(method: string, url: URL): unknown {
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
    // Nobody is editing, so whoever asks for a page gets it.
    case '/api/workspace/main/workflow/locks':
      return method === 'GET' ? { lock: null } : { acquired: true, lock: { holderUserId: 'u-ada', holderName: 'Ada', acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() } };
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
    /** What had the focus the moment the cover or the page last came or went, before the browser could paint. */
    focusOnceChanged: Element | null;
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
      // A modal dialog makes everything outside it inert, and lies above it all.
      const modal = document.querySelector(':modal');
      const reachable = [...document.querySelectorAll('a[href], button, input, select, textarea, iframe, [tabindex]')]
        .filter((el) => !el.closest(OURS) && !el.closest('[inert]') && (!modal || modal.contains(el)) && el.checkVisibility({ visibilityProperty: true }))
        .map((el) => `reachable: ${name(el)}`);
      const onTop: string[] = [];
      // From the very edge: a closed drawer is one pixel wide there.
      for (let x = 0; x < innerWidth; x += innerWidth / 8) {
        for (let y = 0; y < innerHeight; y += innerHeight / 8) {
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
    window.focusOnceChanged = null;
    let filledBy: Element | null = null;
    // Called as soon as a change to the page is done, ahead of the next frame.
    new MutationObserver(() => {
      const now = document.querySelector('[data-full-screen-loading]') ?? document.querySelector('[data-full-screen]');
      if (now !== filledBy) window.focusOnceChanged = document.activeElement;
      filledBy = now;
    }).observe(document, { childList: true, subtree: true, attributeFilter: ['data-full-screen'] });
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
    const body = answer(route.request().method(), url);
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
/** The focus went to where it is now together with that change: no frame between had it on nothing. */
const focusCameAtOnce = (page: Page) => page.evaluate(() => window.focusOnceChanged === document.activeElement);
/** Go to a full-screen link inside the running app, as Back does. */
const follow = (page: Page, link: string) =>
  page.evaluate((to) => {
    history.pushState(null, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, link);

/** Takes everything but the cover out of the picture. */
const COVER_ALONE = `
  body * { visibility: hidden !important; }
  [data-full-screen-loading], [data-full-screen-loading] * { visibility: visible !important; }
`;

/**
 * How many pixels differ between two pictures of the window. Up to 4 of 255 in
 * a channel is none: the corner of a focus ring comes out 2 apart from one shot
 * to the next. The faintest thing of the app, a closed drawer's edge on the
 * canvas, is 11.
 */
function pixelsApart(page: Page, one: Buffer, other: Buffer): Promise<number> {
  return page.evaluate(async (shots) => {
    const [a, b] = await Promise.all(
      shots.map(async (shot) => {
        const image = new Image();
        image.src = `data:image/png;base64,${shot}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      }),
    );
    if (a.length !== b.length) throw new Error('the two pictures are not the same size');
    const apart = new Set<number>();
    a.forEach((value, i) => Math.abs(value - b[i]) > 4 && apart.add(i >> 2));
    return apart.size;
  }, [one.toString('base64'), other.toString('base64')]);
}

/**
 * The cover is up, alone: nothing of the app shows or can be reached, and Tab
 * finds only the way out. What shows is asked of the pixels too, since a cover
 * can lie on top of the app and still let it through.
 */
async function expectOnlyTheCover(page: Page) {
  await expect(cover(page)).toBeVisible();
  await expect(exit(page)).toBeFocused();
  expect(await page.evaluate(() => window.showsOfTheApp())).toEqual([]);
  const painted = await page.screenshot({ animations: 'disabled' });
  const alone = await page.screenshot({ animations: 'disabled', style: COVER_ALONE });
  expect(await pixelsApart(page, painted, alone), 'pixels that are not the cover').toBe(0);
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

/** At this width the sidebar is a drawer, on a layer of its own above the page. */
const PHONE = { width: 390, height: 844 };
const WINDOWS = [
  { on: 'a desktop', size: { width: 1280, height: 720 } },
  { on: 'a phone', size: PHONE },
];

for (const { by, at, waits, says } of LINKS) {
  for (const { on, size } of WINDOWS) test(`a full-screen link to a page by ${by} shows nothing of the app on the way to the page, on ${on}`, async ({ page }) => {
    await page.setViewportSize(size);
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
    expect(await focusCameAtOnce(page)).toBe(true);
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

for (const { how, leave } of [
  { how: 'Escape', leave: (page: Page) => page.keyboard.press('Escape') },
  { how: 'its Exit button', leave: (page: Page) => exit(page).click() },
]) test(`leaving the cover by ${how} gives the focus back to where it was in the app`, async ({ page }) => {
  const server = await open(page, '/knowledge/KnowledgeBase', [READ]);
  const control = page.getByRole('banner').getByRole('button').first();
  await control.focus();
  await follow(page, '/knowledge/KnowledgeBase/roadmap-page?fullscreen=1');
  await server.asked(READ);
  await expectOnlyTheCover(page);
  await leave(page);
  await expect(cover(page)).toHaveCount(0);
  await expect(control).toBeFocused();
  expect(await focusCameAtOnce(page)).toBe(true);
});

test('leaving the page gives the focus to the way back in', async ({ page }) => {
  await open(page, '/knowledge/KnowledgeBase/roadmap-page?fullscreen=1');
  await expect(view(page)).toContainText('The plan for the year.');
  await exit(page).click();
  await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toBeFocused();
  expect(await focusCameAtOnce(page)).toBe(true);
});

test('a question the app has put on the body goes under the cover, and out of reach', async ({ page }) => {
  const read = `${READ}path=${encodeURIComponent(NOTES)}`;
  const server = await open(page, '/knowledge/KnowledgeBase/roadmap-page', [read]);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.locator('textarea').fill('Not saved yet.');
  await page.getByRole('button', { name: /^Close / }).first().click();
  const question = page.locator('body > div', { hasText: 'Unsaved changes' }).last();
  await expect(question).toBeVisible();
  expect(await question.evaluate((el) => el.closest('#root') === null)).toBe(true);
  await follow(page, '/skills-and-tools/Plugins/plugin-notes?fullscreen=1');
  await server.asked(read);
  await expect(question).toBeAttached();
  await expectOnlyTheCover(page);
});

for (const { by, at } of LINKS.slice(0, 2)) test(`a file that could not be opened does not stay on screen while a full-screen link by ${by} loads`, async ({ page }) => {
  const read = `${READ}path=${encodeURIComponent(PAGE)}`;
  const server = await open(page, '/knowledge/KnowledgeBase/Reports/Gone.md', [read]);
  await expect(page.getByText('File not found')).toBeVisible();
  await follow(page, `${at}?fullscreen=1`);
  await server.asked(read);
  await expectOnlyTheCover(page);
  server.release(read);
  await expect(view(page)).toContainText('The plan for the year.');
});

test('a sidebar open on a phone goes away under the cover', async ({ page }) => {
  await page.setViewportSize(PHONE);
  const server = await open(page, '/knowledge/KnowledgeBase', [READ]);
  await page.getByRole('button', { name: 'Show sidebar' }).click();
  await expect(page.locator('[data-sidebar-backdrop]')).toBeVisible();
  // Every frame while the drawer slides shut, from the first one with the cover.
  const seen = await page.evaluate(async () => {
    const frame = () => new Promise((next) => requestAnimationFrame(next));
    history.pushState(null, '', '/knowledge/KnowledgeBase/roadmap-page?fullscreen=1');
    dispatchEvent(new PopStateEvent('popstate'));
    while (!document.querySelector('[data-full-screen-loading]')) await frame();
    const shown: string[] = [];
    for (const end = performance.now() + 500; performance.now() < end; await frame()) shown.push(...window.showsOfTheApp());
    return shown;
  });
  expect(seen).toEqual([]);
  await server.asked(READ);
  await expectOnlyTheCover(page);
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
