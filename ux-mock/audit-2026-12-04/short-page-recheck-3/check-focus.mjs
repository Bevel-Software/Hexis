// Second recheck: Tab through the Knowledge row in every state where the Save bar is stuck, at three sizes.
// Is the focused control ever under the bar? Writes measures/focus.json.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/short-page-recheck-3';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?';
const res = {};
const browser = await chromium.launch();
for (const [width, height] of [[1440, 900], [700, 900], [375, 812], [375, 667]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const [name, q] of [['kb-unsaved', 's=ok&o=kb&u=kb'], ['kb-saved', 's=ok&o=kb&u=kb&save=saved'], ['kb-saved-restart', 's=ok&o=kb&u=kb&save=restart'], ['kb-save-failed', 's=ok&o=kb&u=kb&save=failed']]) {
    await page.goto(BASE + q); await page.waitForSelector('section.mock-row >> nth=5'); await page.waitForTimeout(600);
    await page.keyboard.press('Tab');
    const stops = [];
    for (let i = 0; i < 24; i++) {
      await page.keyboard.press('Tab'); await page.waitForTimeout(60);
      const f = await page.evaluate(() => { const el = document.activeElement; const bar = document.querySelector('section.mock-row[data-open] > .mock-save'); if (!el || !bar) return null; const e = el.getBoundingClientRect(); const s = bar.getBoundingClientRect(); return { name: (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.value || el.tagName).trim().slice(0, 30), top: Math.round(e.top), bottom: Math.round(e.bottom), barTop: Math.round(s.top), stuck: getComputedStyle(bar).position, under: !bar.contains(el) && e.bottom > s.top + 1 && e.top < s.bottom, head: el.classList.contains('mock-head') }; });
      if (!f) break; stops.push(f); if (f.head) break;
    }
    const note = await page.evaluate(() => { const n = document.querySelector('section.mock-row[data-open] > .mock-save [role=status], section.mock-row[data-open] > .mock-save [role=alert]'); if (!n) return null; const b = n.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(n).lineHeight); return { text: n.innerText, lines: Math.round(b.height / lh) }; });
    res[`${name} ${width}x${height}`] = { stops: stops.length, under: stops.filter((s) => s.under).map((s) => `${s.name} [${s.top}-${s.bottom}, bar ${s.barTop}]`), note };
  }
  // after load, before any key: the note in view?
  for (const [name, q] of [['kb-saved', 's=ok&o=kb&u=kb&save=saved'], ['kb-saved-restart', 's=ok&o=kb&u=kb&save=restart'], ['kb-save-failed', 's=ok&o=kb&u=kb&save=failed']]) {
    await page.goto(BASE + q); await page.waitForSelector('section.mock-row >> nth=5'); await page.waitForTimeout(600);
    res[`${name} ${width}x${height}`].noteInView = await page.evaluate(() => { const n = document.querySelector('section.mock-row[data-open] > .mock-save [role=status], section.mock-row[data-open] > .mock-save [role=alert]'); const b = n.getBoundingClientRect(); return { y: Math.round(b.top), bottom: Math.round(b.bottom), inView: b.top >= 0 && b.bottom <= innerHeight }; });
  }
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/measures/focus.json`, JSON.stringify(res, null, 1));
for (const [k, v] of Object.entries(res)) console.log(k, '| stops', v.stops, '| under', JSON.stringify(v.under), '| note', JSON.stringify(v.note), JSON.stringify(v.noteInView || ''));
