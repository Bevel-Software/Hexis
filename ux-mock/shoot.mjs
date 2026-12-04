// Screenshots of the mock. Start the mock first (see HANDOFF.md), then:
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
const ALL = 'today,member,closed,closed-ok,closed-error,open,open-no-expiry,long,other,menu,extending,extend-failed,extended,confirm-secret,confirm-remove,values,registering,register-failed,reveal,reveal-values,reveal-other,registered,empty,error';
const screens = (process.argv[2] || ALL).split(',');
const widths = (process.argv[3] || '1440,700,375').split(',').map(Number);
const out = resolve(process.argv[4] || `${here}/shots-round-2`);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
for (const w of widths) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 860 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  for (const s of screens) {
    await page.setViewportSize({ width: w, height: 860 });
    await page.goto(`http://127.0.0.1:5181/mock-app-reg.html?s=${s}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLTextAreaElement) a.setSelectionRange(0, 0); if (a instanceof HTMLElement) a.blur(); getSelection()?.removeAllRanges(); });
    await page.mouse.move(2, 2);
    // Grow the window until nothing scrolls, so a screenshot never stops mid-list.
    const extra = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('body *')].filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight)));
    if (extra > 0) {
      await page.setViewportSize({ width: w, height: 860 + extra + 8 });
      await page.waitForTimeout(200);
    }
    const height = page.viewportSize().height;
    // Text that is cut by its own box, and anything wider than the window.
    const cut = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => ['hidden', 'clip'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && e.innerText.trim()).map((e) => e.innerText.trim().slice(0, 60)));
    const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => `${e.tagName} ${(e.innerText ?? '').trim().slice(0, 40)}`).slice(0, 5));
    const stillScrolls = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1).length);
    const bottom = await page.evaluate(() => Math.max(...[...document.querySelectorAll('details, section, [role=menu]')].map((e) => e.getBoundingClientRect().bottom)));
    const dialog = await page.evaluate(() => !!document.querySelector('[role=dialog]'));
    // Crop to the content, and at 1440 to the page's one 800px column. A dialog keeps the whole window.
    const clip = dialog ? undefined : { x: w === 1440 ? 320 : 0, y: 0, width: w === 1440 ? 800 : w, height: Math.min(height, Math.ceil(bottom) + 36) };
    await page.screenshot({ path: `${out}/${s}-${w}.png`, fullPage: false, clip });
    console.log(s, w, `h=${height}`, 'cut:', JSON.stringify(cut), 'wide:', JSON.stringify(wide), 'scrolls:', stillScrolls, 'errors:', JSON.stringify(errors.splice(0)));
  }
  await ctx.close();
}
await browser.close();
