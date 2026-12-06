// Screenshots of the chosen design, the shorter Deployment page. Start the mock first (see HANDOFF.md), then:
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
// name -> query. s= the App registrations state, o= the row open, u= a row with an edit not saved (save= where its
// Save stands), d= a data variant.
export const SHOTS = {
  // The page, all rows closed.
  closed: 's=open',
  'closed-soon': 's=extended',
  'closed-ok': 's=ok',
  'closed-error': 's=error',
  'closed-fresh': 'd=fresh&s=empty',
  'closed-unverified': 'd=unverified&s=ok',
  'closed-unsaved': 's=ok&u=audit',
  'closed-long': 's=long',
  // The existing sections, open. Their content is the page's own.
  kb: 's=ok&o=kb',
  sso: 's=ok&o=sso',
  'sso-unverified': 'd=unverified&s=ok&o=sso',
  audit: 's=ok&o=audit',
  'audit-unsaved': 's=ok&o=audit&u=audit',
  'audit-saving': 's=ok&o=audit&u=audit&save=saving',
  'audit-saved': 's=ok&o=audit&u=audit&save=saved',
  'audit-save-failed': 's=ok&o=audit&u=audit&save=failed',
  'kb-unsaved': 's=ok&o=kb&u=kb',
  'kb-saved-restart': 's=ok&o=kb&u=kb&save=restart',
  'kb-save-failed': 's=ok&o=kb&u=kb&save=failed',
  marketplace: 's=ok&o=marketplace',
  told: 's=ok&o=told',
  // App registrations, open.
  apps: 's=open&o=apps',
  'apps-ok': 's=ok&o=apps',
  'apps-long': 's=long&o=apps',
  'apps-empty': 's=empty&o=apps',
  'apps-error': 's=error&o=apps',
  'apps-menu': 's=menu&o=apps',
  'apps-extending': 's=extending&o=apps',
  'apps-extend-failed': 's=extend-failed&o=apps',
  'apps-extended': 's=extended&o=apps',
  'apps-register': 's=register-form&o=apps',
  'apps-register-other': 's=other&o=apps',
  'apps-registering': 's=registering&o=apps',
  'apps-register-failed': 's=register-failed&o=apps',
  'apps-reveal': 's=reveal&o=apps',
  'apps-reveal-values': 's=reveal-values&o=apps',
  'apps-registered': 's=registered&o=apps',
  'apps-confirm-secret': 's=confirm-secret&o=apps',
  'apps-reveal-other': 's=reveal-other&o=apps',
  'apps-values': 's=values&o=apps',
  'apps-confirm-remove': 's=confirm-remove&o=apps',
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const names = (process.argv[2] || Object.keys(SHOTS).join(',')).split(',');
  const widths = (process.argv[3] || '1440,700,375').split(',').map(Number);
  const out = resolve(process.argv[4] || `${here}/shots-round-5`);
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
      await page.waitForSelector('.mock-head');
      await page.waitForTimeout(700);
      await page.evaluate(() => { const a = document.activeElement; if (a instanceof HTMLElement && !a.closest('[role=dialog]')) a.blur(); getSelection()?.removeAllRanges(); });
      await page.mouse.move(2, 2);
      const dialog = await page.evaluate(() => !!document.querySelector('[role=dialog]'));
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
      // Text cut by its own box, and anything wider than the window.
      const cut = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => ['hidden', 'clip'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && e.innerText.trim()).map((e) => e.innerText.trim().slice(0, 60)));
      const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => `${e.tagName} ${(e.innerText ?? '').trim().slice(0, 40)}`).slice(0, 5));
      const box = await page.evaluate(() => {
        const shell = document.querySelector('.mock-shell').getBoundingClientRect();
        const bottoms = [...document.querySelectorAll('section.mock-row, [role=menu]')].map((e) => e.getBoundingClientRect().bottom);
        return { left: shell.left, right: shell.right, bottom: Math.max(...bottoms) };
      });
      // The page's one column, down to the end of the last row. A dialog keeps the whole window.
      const clip = dialog ? undefined : { x: Math.max(0, Math.floor(box.left)), y: 0, width: Math.min(w, Math.ceil(box.right - box.left)), height: Math.min(height, Math.ceil(box.bottom) + 40) };
      await page.screenshot({ path: `${out}/${name}-${w}.png`, fullPage: false, clip });
      console.log(name, w, `screens=${screens}`, 'cut:', JSON.stringify(cut), 'wide:', JSON.stringify(wide), 'errors:', JSON.stringify(errors.splice(0)));
    }
    await ctx.close();
  }
  await browser.close();
}
