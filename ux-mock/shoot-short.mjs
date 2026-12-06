// Screenshots of the shorter-page proposal (ux-mock/Shorter-Page.md). Start the mock first, then:
//   node ux-mock/shoot-short.mjs [names] [widths] [out dir]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = require('playwright-core'));
}

const here = dirname(fileURLToPath(import.meta.url));
// name -> query. v=short: every section a closed row; o= opens one. v=lean: the leaner section on the long page.
const SHOTS = {
  closed: 'v=short&s=open',
  'closed-soon': 'v=short&s=extended',
  apps: 'v=short&s=open&o=apps',
  'apps-extended': 'v=short&s=extended&o=apps',
  'apps-menu': 'v=short&s=menu&o=apps',
  'apps-register': 'v=short&s=register-form&o=apps',
  'apps-register-other': 'v=short&s=other&o=apps',
  'apps-empty': 'v=short&s=empty&o=apps',
  audit: 'v=short&s=open&o=audit',
  sso: 'v=short&s=open&o=sso',
  kb: 'v=short&s=open&o=kb',
  told: 'v=short&s=open&o=told',
  'lean-long': 'v=lean&s=open',
};
const names = (process.argv[2] || Object.keys(SHOTS).join(',')).split(',');
const widths = (process.argv[3] || '1440,700,375').split(',').map(Number);
const out = resolve(process.argv[4] || `${here}/shots-round-4`);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
for (const w of widths) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 860 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  for (const name of names) {
    await page.setViewportSize({ width: w, height: 860 });
    await page.goto(`http://127.0.0.1:5181/mock-app-reg.html?${SHOTS[name]}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLElement && !a.closest('[role=dialog]')) a.blur(); getSelection()?.removeAllRanges(); });
    await page.mouse.move(2, 2);
    const dialog = await page.evaluate(() => !!document.querySelector('[role=dialog]'));
    const lean = name === 'lean-long';
    // How tall the page is against the window it opened in, before the window grows.
    const screens = await page.evaluate(() => { const c = document.querySelector('.overflow-y-auto'); return +(c.scrollHeight / c.clientHeight).toFixed(2); });
    if (!dialog) {
      const extra = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('body *')].filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight)));
      if (extra > 0) await page.setViewportSize({ width: w, height: 860 + extra + 8 });
    } else {
      await page.evaluate(() => document.querySelector('[data-testid=app-registrations-row]')?.scrollIntoView({ block: 'center' }));
    }
    await page.waitForTimeout(250);
    const height = page.viewportSize().height;
    const cut = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => ['hidden', 'clip'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && e.innerText.trim()).map((e) => e.innerText.trim().slice(0, 60)));
    const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => `${e.tagName} ${(e.innerText ?? '').trim().slice(0, 40)}`).slice(0, 5));
    const box = await page.evaluate(() => {
      const r = (q) => document.querySelector(q)?.getBoundingClientRect();
      const col = r('[data-testid=agent-instructions-section]');
      const sec = r('[data-testid=app-registrations-row]');
      const menu = r('[role=menu]');
      return { left: col.left, right: col.right, toldTop: col.top, bottom: Math.max(sec.bottom, col.bottom, menu?.bottom ?? 0) };
    });
    const x = w >= 1000 ? Math.max(0, Math.floor(box.left - 48)) : 0;
    const width = w >= 1000 ? Math.min(w - x, Math.ceil(box.right - box.left + 96)) : w;
    const top = lean ? Math.max(0, Math.floor(box.toldTop - 28)) : 0;
    const clip = dialog ? undefined : { x, y: top, width, height: Math.min(height, Math.ceil(box.bottom) + 40) - top };
    await page.screenshot({ path: `${out}/${name}-${w}.png`, fullPage: false, clip });
    console.log(name, w, `screens=${screens}`, 'cut:', JSON.stringify(cut), 'wide:', JSON.stringify(wide), 'errors:', JSON.stringify(errors.splice(0)));
  }
  await ctx.close();
}
await browser.close();
