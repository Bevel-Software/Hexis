import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
const require = createRequire('/private/tmp/claude-501/s/194900727644/scratchpad/hexis-mock/node_modules/.pnpm/playwright-core@1.64.0/node_modules/playwright-core/');
const { chromium } = require('playwright-core');
const exe = execSync("find ~/Library/Caches/ms-playwright/chromium_headless_shell-1248 -type f \\( -name headless_shell -o -name chrome-headless-shell \\) | head -1", { shell: '/bin/zsh' }).toString().trim();
const out = '/private/tmp/claude-501/s/194900727644/scratchpad/shots';
const screens = (process.argv[2] ?? 'today,closed,open').split(',');
const widths = (process.argv[3] ?? '1440').split(',').map(Number);
const browser = await chromium.launch({ executablePath: exe });
for (const w of widths) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 860 }, deviceScaleFactor: w === 1440 ? 2 : 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  for (const s of screens) {
    await page.goto(`http://127.0.0.1:5181/mock-app-reg.html?s=${s}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLTextAreaElement) a.setSelectionRange(0, 0); if (a instanceof HTMLElement) a.blur(); getSelection()?.removeAllRanges(); });
    await page.mouse.move(2, 2);
    const cut = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => ['hidden', 'clip'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && e.innerText.trim()).map((e) => e.innerText.trim().slice(0, 60)));
    const file = `${out}/${s}-${w}.png`;
    const bottom = await page.evaluate(() => Math.max(...[...document.querySelectorAll('details, section, [role=menu]')].map((e) => e.getBoundingClientRect().bottom)));
    const dialog = await page.evaluate(() => !!document.querySelector('[role=dialog]'));
    const clip = dialog || w !== 1440 ? undefined : { x: 320, y: 0, width: 800, height: Math.min(860, Math.ceil(bottom) + 36) };
    await page.screenshot({ path: file, fullPage: false, clip });
    console.log(s, w, 'cut:', JSON.stringify(cut), 'errors:', JSON.stringify(errors.splice(0)));
  }
  await ctx.close();
}
await browser.close();
