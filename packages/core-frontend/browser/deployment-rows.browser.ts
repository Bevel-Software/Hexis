import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { compile } from 'tailwindcss';
import { build, type Rollup } from 'vite';

/**
 * The Deployment page's closed rows, in a real browser.
 *
 * Two things the unit suite's happy-dom cannot answer, because it lays
 * nothing out and gives `<summary>` no keyboard behaviour of its own:
 *
 *  - whether the page, every row closed, fits one screen at 1440 by 900,
 *    700 by 900 and 375 by 812, with nothing running out sideways;
 *  - whether each row's head is one Tab stop, Enter and Space open and close
 *    it, opening one closes the open one, and focus stays on the head.
 *
 * So they are asked of Chromium, over the REAL page (`DeploymentPage` with
 * its form, Marketplace row and App registrations), with the app's own
 * stylesheet compiled for it. What the page asks the server is answered at
 * the network, where the server would answer it (Round-Trip Through the Real
 * Intermediary).
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ORIGIN = 'http://deploy.test';

/** The page, bundled for a browser once per run. */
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
      lib: { entry: path.resolve(here, 'fixtures/deployment-page.tsx'), formats: ['iife'], name: 'DeploymentPage', fileName: () => 'deployment.js' },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[];
  const outputs = Array.isArray(built) ? built : [built];
  const chunk = outputs.flatMap((o) => o.output).find((o): o is Rollup.OutputChunk => o.type === 'chunk');
  if (!chunk) throw new Error('the page bundle produced no chunk');
  pageBundle = chunk.code;
  return pageBundle;
}

/** What `compile` takes from a loaded plugin (`@plugin "@tailwindcss/typography"`). */
type TailwindModule = Awaited<ReturnType<NonNullable<NonNullable<Parameters<typeof compile>[1]>['loadModule']>>>['module'];

/**
 * The app's stylesheet, `src/index.css`, as the app loads it: Tailwind, the
 * design tokens, the typography plugin and the shell's base rules, built for
 * every class the bundle names.
 */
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

const setting = (key: string, section: string, value: string, extra: Record<string, unknown> = {}) => ({
  key,
  section,
  source: value ? 'stored' : 'unset',
  value,
  configured: value !== '',
  secret: false,
  restartToApply: false,
  ...extra,
});

/**
 * A deployment that is set up, each row showing the longer of the saved
 * statuses the Specification's table words for it: the provider still to
 * verify (with its dot), no retention, Marketplace off, and a
 * long repository address. A row is as tall as its status wraps, so this is
 * the page with nothing being edited at its tallest, short of a longer address.
 */
const STATUS = {
  complete: true,
  awaitingRestart: false,
  isAdmin: true,
  oidcVerification: 'unverified',
  settings: [
    setting('kbRepoUrl', 'knowledge-base', 'https://github.com/acme-corporation/company-knowledge-base.git'),
    setting('gitToken', 'knowledge-base', '', { secret: true, configured: true, value: undefined, source: 'stored' }),
    setting('defaultBranch', 'knowledge-base', 'main'),
    setting('protectedBranches', 'knowledge-base', 'main'),
    setting('oidcIssuerUrl', 'sign-in', 'https://login.example.com'),
    setting('oidcClientId', 'sign-in', 'hexis'),
    setting('oidcClientSecret', 'sign-in', '', { secret: true, configured: true, value: undefined }),
    setting('oidcProviderLabel', 'sign-in', 'Okta'),
    setting('auditRetentionDays', 'audit', ''),
  ],
};

/**
 * One registration whose secret expired, under a long name with no place to
 * break: the closed row's status must wrap it, never cut it.
 */
const APP_REGISTRATIONS = {
  registrations: [
    {
      clientId: '7f3a2c1e-58b4-4d0a-9c6e-2b1f0e9d4a77',
      name: 'acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026',
      createdAt: new Date(Date.now() - 36 * 86_400_000).toISOString(),
      // Expired six days ago, whenever the suite runs.
      secretExpiresAt: new Date(Date.now() - 6 * 86_400_000).toISOString(),
      people: 14,
      lastUsedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(),
      forCopilot: true,
    },
  ],
  setup: {
    baseUrl: 'https://acme.hexis.software',
    authorizationEndpoint: 'https://acme.hexis.software/authorize',
    tokenEndpoint: 'https://acme.hexis.software/token',
    scope: 'mcp',
  },
};

/** What the server answers, by path. Anything else is a 404, so a request nobody expected shows. */
const ROUTES: Record<string, unknown> = {
  '/api/setup/status': STATUS,
  '/api/github-facade/registration': { registered: false },
  '/api/admin/app-registrations': APP_REGISTRATIONS,
};

const TITLES = [
  'Knowledge, skills & tools',
  'Single sign-on',
  'Audit log',
  'Marketplace',
  'App registrations',
] as const;

async function mount(
  page: Page,
  size: { width: number; height: number },
  { at = '/deployment', routes = ROUTES, firstRun = false }: { at?: string; routes?: Record<string, unknown>; firstRun?: boolean } = {},
) {
  await page.setViewportSize(size);
  const [script, style] = await Promise.all([bundle(), css()]);
  await page.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/deployment') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><meta charset="utf-8"><style>${style}</style><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div></body></html>`,
      });
    }
    if (pathname === '/deployment.js') return route.fulfill({ contentType: 'text/javascript', body: script });
    if (pathname in routes) return route.fulfill({ contentType: 'application/json', body: JSON.stringify(routes[pathname]) });
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  await page.goto(`${ORIGIN}${at}`);
  await page.addScriptTag({ url: `${ORIGIN}/deployment.js` });
  if (firstRun) {
    // The same form, before the deployment is set up: no rows, every section laid open.
    await page.evaluate(() => window.mountFirstRunSetup());
    return;
  }
  await page.evaluate(() => window.mountDeploymentPage());
  // Every row has said its status: the page is as it settles.
  await expect(page.getByTestId('row-status')).toHaveCount(TITLES.length);
}

/** The head of the row with this title. */
const head = (page: Page, title: string) =>
  page.locator('details[name="deployment"]', { has: page.locator(`summary :text-is("${title}")`) }).locator('> summary');
const isOpen = (page: Page, title: string) =>
  page.locator('details[name="deployment"]', { has: page.locator(`summary :text-is("${title}")`) })
    .evaluate((el) => (el as HTMLDetailsElement).open);
/** The title of the row whose head has focus, or null. */
const focusedHead = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (el?.tagName !== 'SUMMARY') return null;
    const id = el.parentElement?.getAttribute('aria-labelledby');
    return id ? (document.getElementById(id)?.textContent ?? null) : null;
  });

// Bundling the page with vite takes most of this, more under a parallel run.
test.setTimeout(120_000);
// This file's tests run in order, in one worker, so the page (the whole
// Deployment page, much larger than the other suites' entries) is bundled
// once per run, not once per test at the same time as the other suites'.
test.describe.configure({ mode: 'default' });

for (const size of [
  { width: 1440, height: 900 },
  { width: 700, height: 900 },
  { width: 375, height: 812 },
]) {
  test(`every row closed, the page fits one screen at ${size.width} by ${size.height}, nothing sideways`, async ({ page }) => {
    await mount(page, size);
    const rows = page.locator('details[name="deployment"]');
    await expect(rows).toHaveCount(TITLES.length);
    for (const title of TITLES) expect(await isOpen(page, title)).toBe(false);

    const fit = await page.evaluate(() => {
      // The page scrolls in its shell (`PageShell`'s column), not the document.
      const shell = document.querySelector('#root > div') as HTMLElement;
      const rows = Array.from(document.querySelectorAll('details[name="deployment"]'));
      return {
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        lastRowBottom: rows.at(-1)!.getBoundingClientRect().bottom,
        shellScrolls: shell.scrollHeight > shell.clientHeight,
        shellSideways: shell.scrollWidth > shell.clientWidth,
        documentSideways: document.documentElement.scrollWidth > window.innerWidth,
        // A status cut short: its text wider than the box that holds it.
        cut: Array.from(document.querySelectorAll('[data-testid="row-status"] > span:last-child'))
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.textContent),
      };
    });
    expect(fit.lastRowBottom).toBeLessThanOrEqual(fit.innerHeight);
    expect(fit.shellScrolls).toBe(false);
    expect(fit.shellSideways).toBe(false);
    expect(fit.documentSideways).toBe(false);
    expect(fit.cut).toEqual([]);

    if (size.width === 1440) {
      // A status that fits beside its title stays there, at the right.
      for (const title of TITLES.slice(0, -1)) {
        const side = await head(page, title).evaluate((summary) => {
          const title = document.getElementById(summary.parentElement!.getAttribute('aria-labelledby')!)!.getBoundingClientRect();
          const status = summary.querySelector('[data-testid="row-status"]')!.getBoundingClientRect();
          return { besideTitle: status.top < title.bottom && status.left > title.right };
        });
        expect(side.besideTitle, title).toBe(true);
      }
    }
  });
}

/**
 * One registration whose secret expires soon, under a long name of words: the
 * status has a dot and is wider than the room beside the title.
 */
const LONG_EXPIRING = {
  ...APP_REGISTRATIONS,
  registrations: [
    {
      ...APP_REGISTRATIONS.registrations[0],
      name: 'Acme Corporation Customer Support Copilot for the European Union Region Including Germany France Netherlands Belgium Luxembourg and Austria Production Tenant',
      secretExpiresAt: new Date(Date.now() + 9.5 * 86_400_000).toISOString(),
    },
  ],
};

for (const [label, registrations] of [
  ['expired, one unbroken word', APP_REGISTRATIONS],
  ['expiring soon, many words', LONG_EXPIRING],
] as const) {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 700, height: 900 },
    { width: 375, height: 812 },
  ]) {
    test(`a long App registrations status (${label}) goes on its own line under a one-line title at ${size.width}`, async ({ page }) => {
      await mount(page, size, { routes: { ...ROUTES, '/api/admin/app-registrations': registrations } });
      const box = await head(page, 'App registrations').evaluate((summary) => {
        const rect = (el: Element | null) => el!.getBoundingClientRect();
        const titleId = summary.parentElement!.getAttribute('aria-labelledby')!;
        const title = document.getElementById(titleId)!;
        const status = summary.querySelector('[data-testid="row-status"]')!;
        const text = status.querySelector(':scope > span:last-child')!;
        const dot = status.querySelector('[data-testid="row-status-dot"]');
        return {
          titleLines: title.getClientRects().length === 1 ? Math.round(rect(title).height / parseFloat(getComputedStyle(title).lineHeight)) : -1,
          titleBottom: rect(title).bottom,
          titleLeft: rect(title).left,
          statusTop: rect(status).top,
          statusLeft: rect(status).left,
          textLeft: rect(text).left,
          textTop: rect(text).top,
          dot: dot ? { right: rect(dot).right, top: rect(dot).top } : null,
          cut: text.scrollWidth > text.clientWidth + 1,
        };
      });
      expect(box.titleLines).toBe(1);
      // Under the title, from the same left edge.
      expect(box.statusTop).toBeGreaterThanOrEqual(box.titleBottom - 1);
      expect(Math.abs(box.statusLeft - box.titleLeft)).toBeLessThanOrEqual(1);
      expect(box.cut).toBe(false);
      if (label.startsWith('expiring')) {
        // The dot is beside its text, on its first line.
        expect(box.dot).not.toBeNull();
        expect(box.textLeft - box.dot!.right).toBeGreaterThanOrEqual(0);
        expect(box.textLeft - box.dot!.right).toBeLessThanOrEqual(8);
        expect(box.dot!.top - box.textTop).toBeGreaterThanOrEqual(0);
        expect(box.dot!.top - box.textTop).toBeLessThanOrEqual(10);
      }
    });
  }
}

/**
 * Every paragraph on screen inside `scope` that is laid out as a block in a
 * block: how wide it is, and how much room its parent gives it. Such a
 * paragraph is as wide as its room unless something holds it to a narrower
 * measure, or lets it run past.
 */
const paragraphs = (scope: Locator) =>
  scope.evaluate((root) =>
    Array.from(root.querySelectorAll('p'))
      .filter((p) => !p.closest('summary') && p.getClientRects().length > 0)
      .filter((p) => getComputedStyle(p).display === 'block' && ['block', 'flow-root', 'list-item'].includes(getComputedStyle(p.parentElement!).display))
      .map((p) => {
        const style = getComputedStyle(p.parentElement!);
        return {
          text: (p.textContent ?? '').slice(0, 40),
          width: p.getBoundingClientRect().width,
          room: p.parentElement!.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        };
      }),
  );

test('an open row\'s text runs the full width it is given, at 1440: every row, and each way of connecting a repository', async ({ page }) => {
  // A deployment that offers every way of connecting, so the Knowledge row has its tabs.
  const routes = {
    ...ROUTES,
    '/api/setup/status': { ...STATUS, repository: { mode: 'token', chosen: 'token', modes: ['managed', 'github-app', 'token'] } },
    '/api/setup/github-app': { registeredBy: null, app: null, installation: null, repository: null },
  };
  await mount(page, { width: 1440, height: 900 }, { routes });
  const row = (title: string) => page.locator('details[name="deployment"]', { has: page.locator(`summary :text-is("${title}")`) });
  const measured: Record<string, number> = {};
  const check = async (label: string, title: string) => {
    const found = await paragraphs(row(title));
    measured[label] = found.length;
    for (const p of found) expect(Math.abs(p.room - p.width), `${label}: "${p.text}"`).toBeLessThanOrEqual(1);
  };

  for (const title of TITLES) {
    await head(page, title).click();
    expect(await isOpen(page, title)).toBe(true);
    if (title !== TITLES[0]) {
      await check(title, title);
      continue;
    }
    const tabs = row(title).getByRole('tab');
    const count = await tabs.count();
    expect(count).toBe(3);
    for (let i = 0; i < count; i++) {
      await tabs.nth(i).click();
      await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
      await check(`${title} / ${await tabs.nth(i).textContent()}`, title);
    }
  }
  // Each of them has an introduction to measure.
  for (const [label, count] of Object.entries(measured)) expect(count, label).toBeGreaterThan(0);
});

test('on the first-run screen, the same form, a section\'s introduction runs the full width of its section', async ({ page }) => {
  await mount(page, { width: 1440, height: 900 }, {
    firstRun: true,
    routes: { ...ROUTES, '/api/setup/status': { ...STATUS, complete: false } },
  });
  for (const opening of ['Where everything lives', 'Optional, and you can add it later']) {
    const intro = page.locator('p', { hasText: opening });
    await expect(intro).toBeVisible();
    const box = await intro.evaluate((p) => {
      const parent = p.parentElement!;
      const style = getComputedStyle(parent);
      return {
        width: p.getBoundingClientRect().width,
        room: parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      };
    });
    expect(Math.abs(box.room - box.width), opening).toBeLessThanOrEqual(1);
  }
});

test('each head is one Tab stop; Enter and Space open and close a row, one open at a time, focus kept on the head', async ({ page }) => {
  await mount(page, { width: 1440, height: 900 });

  // Closed rows: Tab goes from head to head, nothing in between.
  await head(page, TITLES[0]).focus();
  for (const title of TITLES.slice(1)) {
    await page.keyboard.press('Tab');
    expect(await focusedHead(page)).toBe(title);
  }

  // Enter opens the focused row; focus stays on its head.
  await head(page, 'Single sign-on').focus();
  await page.keyboard.press('Enter');
  expect(await isOpen(page, 'Single sign-on')).toBe(true);
  expect(await focusedHead(page)).toBe('Single sign-on');

  // Space on another head opens that row and closes the one that was open.
  await head(page, 'Audit log').focus();
  await page.keyboard.press('Space');
  expect(await isOpen(page, 'Audit log')).toBe(true);
  expect(await isOpen(page, 'Single sign-on')).toBe(false);
  expect(await focusedHead(page)).toBe('Audit log');

  // And Space again closes it, focus still on the head.
  await page.keyboard.press('Space');
  expect(await isOpen(page, 'Audit log')).toBe(false);
  expect(await focusedHead(page)).toBe('Audit log');

  // Enter on the first head, then on the last: still one open at a time.
  await head(page, TITLES[0]).focus();
  await page.keyboard.press('Enter');
  await head(page, 'App registrations').focus();
  await page.keyboard.press('Enter');
  expect(await isOpen(page, 'App registrations')).toBe(true);
  for (const title of TITLES.slice(0, -1)) expect(await isOpen(page, title)).toBe(false);
  expect(await focusedHead(page)).toBe('App registrations');
});

test('back from GitHub, the Knowledge row arrives open and in view on its GitHub tab, saying what came of it; a reload says it no more', async ({ page }) => {
  // A deployment on its address that also offers GitHub. At a phone's size
  // the opened row runs past the window, and the answer inside it is on screen.
  const routes = {
    ...ROUTES,
    '/api/setup/status': { ...STATUS, repository: { mode: 'token', chosen: 'token', modes: ['managed', 'github-app', 'token'] } },
    '/api/setup/github-app': { registeredBy: null, app: null, installation: null, repository: null },
  };
  const said = 'GitHub did not complete the connection. Start it again from here.';
  await mount(page, { width: 375, height: 812 }, { at: '/deployment?github=refused', routes });

  expect(await isOpen(page, 'Knowledge, skills & tools')).toBe(true);
  for (const title of TITLES.slice(1)) expect(await isOpen(page, title)).toBe(false);
  await expect(page.getByRole('tab', { name: 'GitHub' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(said)).toBeVisible();
  await expect(page.getByText(said)).toBeInViewport();
  await expect(head(page, 'Knowledge, skills & tools')).toBeInViewport();
  // Said once: the outcome is off the address.
  expect(new URL(page.url()).searchParams.has('github')).toBe(false);

  // The reload, at the address the page left.
  const { pathname, search } = new URL(page.url());
  expect(`${pathname}${search}`).toBe('/deployment');
  await mount(page, { width: 375, height: 812 }, { at: `${pathname}${search}`, routes });
  for (const title of TITLES) expect(await isOpen(page, title)).toBe(false);
  await expect(page.getByText(said)).toHaveCount(0);
});
