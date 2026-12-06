// Recheck extras: is the first screen of the saved Knowledge row the same picture as the row never edited;
// does the stuck Save bar cover the field that has keyboard focus; two rows with edits. Writes measures/extra.json.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/short-page-recheck-3';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?';
const res = {};
const browser = await chromium.launch();
const ready = async (page) => { await page.waitForSelector('section.mock-row >> nth=5'); await page.waitForTimeout(700); };
for (const [width, height] of [[1440, 900], [375, 812]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const r = (res[`${width}x${height}`] = {});
  await page.goto(BASE + 's=ok&o=kb'); await ready(page);
  const a = await page.screenshot();
  await page.goto(BASE + 's=ok&o=kb&u=kb&save=saved'); await ready(page);
  const b = await page.screenshot();
  r.kbSavedSameAsClean = Buffer.compare(a, b) === 0;
  // Tab through the Knowledge row with an edit: is the focused control ever under the stuck Save bar
  await page.goto(BASE + 's=ok&o=kb&u=kb'); await ready(page);
  await page.keyboard.press('Tab');
  const covered = [];
  for (let i = 0; i < 22; i++) {
    await page.keyboard.press('Tab'); await page.waitForTimeout(60);
    const f = await page.evaluate(() => { const el = document.activeElement; const bar = document.querySelector('section.mock-row[data-open] > .mock-save'); if (!el || !bar) return null; const e = el.getBoundingClientRect(); const s = bar.getBoundingClientRect(); return { name: (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.value || el.tagName).trim().slice(0, 40), top: Math.round(e.top), bottom: Math.round(e.bottom), barTop: Math.round(s.top), inBar: bar.contains(el), under: !bar.contains(el) && e.bottom > s.top + 1 && e.top < s.bottom, head: el.classList.contains('mock-head') }; });
    if (!f) break; covered.push(f); if (f.head) break;
  }
  r.kbUnsavedTab = covered.map((f) => `${f.name} [${f.top}-${f.bottom}, bar ${f.barTop}]${f.under ? ' UNDER THE BAR' : ''}${f.inBar ? ' (in bar)' : ''}`);
  // Two rows drawn with edits
  await page.goto(BASE + 's=ok&u=audit,kb'); await ready(page);
  r.twoUnsaved = await page.evaluate(() => [...document.querySelectorAll('section.mock-row > .mock-head')].map((h) => h.innerText.replace(/\s+/g, ' ')));
  await page.screenshot({ path: `${OUT}/screenshots/x-two-unsaved-${width}.png` });
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/measures/extra.json`, JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
