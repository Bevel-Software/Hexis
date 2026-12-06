// Screenshots of the FIRST audited design (the long page), kept for comparison: shots-round-3.
// The chosen design, the shorter page, is shot by shoot-short.mjs. Start the mock first (see HANDOFF.md), then:
//   node ux-mock/shoot.mjs [screens] [widths] [out dir]
// Needs playwright (or playwright-core with CHROME_PATH set) resolvable by Node.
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
const ALL = 'today,page,first,first-soon,open,open-no-expiry,long,other,menu,extending,extend-failed,extended,confirm-secret,confirm-remove,values,registering,register-failed,reveal,reveal-values,reveal-other,registered,empty,error';
const screens = (process.argv[2] || ALL).split(',');
const widths = (process.argv[3] || '1440,700,375').split(',').map(Number);
const out = resolve(process.argv[4] || `${here}/shots-round-3`);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
for (const w of widths) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 860 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  for (const s of screens) {
    // `page` is the open state shown whole, to say where the section sits; `today` is the page as it is.
    const whole = s === 'page' || s === 'today';
    // `first` and `first-soon`: the page's first screen as it opens, with the line at the top.
    const first = s.startsWith('first');
    const state = { page: 'open', first: 'open', 'first-soon': 'extended' }[s] ?? s;
    await page.setViewportSize({ width: w, height: 860 });
    // v=long: the first audited design, kept for comparison. The chosen design is shot by shoot-short.mjs.
    await page.goto(`http://127.0.0.1:5181/mock-app-reg.html?v=long&s=${state}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLTextAreaElement) a.setSelectionRange(0, 0); if (a instanceof HTMLElement) a.blur(); getSelection()?.removeAllRanges(); });
    await page.mouse.move(2, 2);
    const dialog = await page.evaluate(() => !!document.querySelector('[role=dialog]'));
    if (first) {
      // The window as it opens: no growing, no scrolling.
    } else if (dialog) {
      // Under a dialog: the section in view behind it, and the window grown only for the dialog's own scroll.
      await page.evaluate(() => document.querySelector('[data-testid=app-registrations-row]')?.scrollIntoView({ block: 'center' }));
      const extra = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('[role=dialog] *, [role=dialog]')].filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight)));
      if (extra > 0) await page.setViewportSize({ width: w, height: 860 + extra + 8 });
    } else {
      // Grow the window until nothing scrolls, so a screenshot never stops mid-list.
      const extra = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('body *')].filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight)));
      if (extra > 0) await page.setViewportSize({ width: w, height: 860 + extra + 8 });
    }
    await page.waitForTimeout(200);
    const height = page.viewportSize().height;
    // Text that is cut by its own box, and anything wider than the window.
    const cut = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => ['hidden', 'clip'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && e.innerText.trim()).map((e) => e.innerText.trim().slice(0, 60)));
    const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => `${e.tagName} ${(e.innerText ?? '').trim().slice(0, 40)}`).slice(0, 5));
    const stillScrolls = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1).length);
    // The page's column, and the part of the page to show: from "What agents are told" (where the section
    // sits) to the end of the section, or the whole page for `page` and `today`.
    const box = await page.evaluate(() => {
      const r = (q) => document.querySelector(q)?.getBoundingClientRect();
      const col = r('[data-testid=agent-instructions-section]');
      const sec = r('[data-testid=app-registrations-row]');
      const menu = r('[role=menu]');
      const main = r('main') ?? r('h1');
      return { left: col.left, right: col.right, top: col.top, bottom: Math.max(sec?.bottom ?? col.bottom, menu?.bottom ?? 0), pageBottom: Math.max(sec?.bottom ?? 0, col.bottom), title: main?.top ?? 0 };
    });
    const x = w >= 1000 ? Math.max(0, Math.floor(box.left - 48)) : 0;
    const width = w >= 1000 ? Math.min(w - x, Math.ceil(box.right - box.left + 96)) : w;
    const clip = dialog
      ? undefined
      : first
        ? { x, y: 0, width, height }
      : whole
        ? { x, y: 0, width, height: Math.min(height, Math.ceil(box.pageBottom) + 40) }
        : { x, y: Math.max(0, Math.floor(box.top - 28)), width, height: Math.min(height, Math.ceil(box.bottom) + 36) - Math.max(0, Math.floor(box.top - 28)) };
    await page.screenshot({ path: `${out}/${s}-${w}.png`, fullPage: false, clip });
    console.log(s, w, `h=${height}`, 'cut:', JSON.stringify(cut), 'wide:', JSON.stringify(wide), 'scrolls:', stillScrolls, 'errors:', JSON.stringify(errors.splice(0)));
  }
  await ctx.close();
}
await browser.close();
