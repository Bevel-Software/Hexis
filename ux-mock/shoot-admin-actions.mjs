// Screenshots of the "Admin actions" proposal on the Audit log page. Start the mock first (see HANDOFF.md), then:
//   node ux-mock/shoot-admin-actions.mjs [names] [widths]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = require('playwright-core'));
}
const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = ['today', 'closed', 'closed-empty', 'open', 'empty', 'error', 'many', 'member'];
const names = (process.argv[2] || SHOTS.join(',')).split(',');
const widths = (process.argv[3] || '1440,700,375').split(',').map(Number);
const out = `${here}/shots-admin-actions`;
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
    await page.goto(`http://127.0.0.1:5181/mock-audit.html?s=${name}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('section[aria-label] ul li');
    if (name !== 'today' && name !== 'member') await page.waitForSelector('[data-testid=admin-actions-row]');
    await page.waitForTimeout(500);
    await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLElement) a.blur(); });
    await page.mouse.move(2, 2);
    const screens = await page.evaluate(() => { const c = [...document.querySelectorAll('body *')].find((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) && e.scrollHeight > 200); return c ? +(c.scrollHeight / c.clientHeight).toFixed(2) : 1; });
    const extra = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('body *')].filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight)));
    if (extra > 0) await page.setViewportSize({ width: w, height: 860 + extra + 8 });
    await page.waitForTimeout(200);
    const cut = await page.evaluate(() => [...document.querySelectorAll('[data-testid=admin-actions-row] *')].filter((e) => ['hidden', 'clip'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && e.innerText.trim()).map((e) => e.innerText.trim().slice(0, 60)));
    const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => `${e.tagName} ${(e.innerText ?? '').trim().slice(0, 40)}`).slice(0, 5));
    await page.screenshot({ path: `${out}/${name}-${w}.png`, fullPage: false });
    console.log(name, w, `screens=${screens}`, 'cut:', JSON.stringify(cut), 'wide:', JSON.stringify(wide), 'errors:', JSON.stringify(errors.splice(0)));
  }
  await ctx.close();
}
await browser.close();
