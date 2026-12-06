// Third recheck: what the earlier scripts do not cover. The closed page with an edit in the Knowledge row,
// the Save bar's note and shadow in every state, the open heads, and boxes for the marked pictures.
// Writes measures/new.json. Run with Node where `playwright` resolves.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/short-page-recheck-3';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?';
const res = {};
const browser = await chromium.launch();
const ready = async (page) => { await page.waitForSelector('section.mock-row >> nth=5'); await page.waitForTimeout(700); };
const bar = () => { const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
  const row = document.querySelector('section.mock-row[data-open]'); if (!row) return null; const h = row.querySelector(':scope > .mock-save'); const head = row.querySelector(':scope > .mock-head');
  if (!h) return { head: head.innerText.replace(/\s+/g, ' '), headBox: box(head), row: box(row), bar: null };
  const cs = getComputedStyle(h); const kids = [...h.querySelectorAll('*')].filter((e) => e.children.length === 0 && e.innerText && e.innerText.trim());
  const texts = kids.map((e) => ({ t: e.innerText.trim(), box: box(e), colour: getComputedStyle(e).color, size: getComputedStyle(e).fontSize, role: e.closest('[role]')?.getAttribute('role') || null }));
  const r = h.getBoundingClientRect(); const rb = row.getBoundingClientRect();
  return { head: head.innerText.replace(/\s+/g, ' '), headBox: box(head), headH: Math.round(head.getBoundingClientRect().height), row: box(row), bar: box(h), position: cs.position, shadow: cs.boxShadow, overContent: Math.round(rb.bottom - r.bottom) > 2, barText: h.innerText.replace(/\s+/g, ' '), lines: Math.round((h.querySelector('span,p,div')?.getBoundingClientRect().height || 0)), texts, save: box(h.querySelector('button')) }; };
for (const [width, height] of [[1440, 900], [700, 900], [375, 812]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 }); const page = await ctx.newPage();
  const r = (res[`${width}x${height}`] = {});
  for (const [k, q] of [['audit', 's=ok&o=audit'], ['audit-unsaved', 's=ok&o=audit&u=audit'], ['audit-saving', 's=ok&o=audit&u=audit&save=saving'], ['audit-saved', 's=ok&o=audit&u=audit&save=saved'], ['audit-save-failed', 's=ok&o=audit&u=audit&save=failed'], ['kb', 's=ok&o=kb'], ['kb-unsaved', 's=ok&o=kb&u=kb'], ['kb-saving', 's=ok&o=kb&u=kb&save=saving'], ['kb-saved', 's=ok&o=kb&u=kb&save=saved'], ['kb-saved-restart', 's=ok&o=kb&u=kb&save=restart'], ['kb-save-failed', 's=ok&o=kb&u=kb&save=failed'], ['sso', 's=ok&o=sso'], ['marketplace', 's=ok&o=marketplace'], ['told', 's=ok&o=told'], ['apps', 's=open&o=apps']]) {
    await page.goto(BASE + q); await ready(page); r[k] = await page.evaluate(bar);
  }
  for (const [k, q] of [['closed-unsaved-kb', 's=ok&u=kb'], ['closed-unsaved-both', 's=ok&u=audit,kb'], ['closed-unsaved', 's=ok&u=audit']]) {
    await page.goto(BASE + q); await ready(page);
    r[k] = await page.evaluate(() => [...document.querySelectorAll('section.mock-row > .mock-head')].map((h) => { const s = h.querySelector('.mock-status'); const b = s?.getBoundingClientRect(); const lh = s ? parseFloat(getComputedStyle(s).lineHeight) || 17 : 17; return { text: h.innerText.replace(/\s+/g, ' '), status: s ? [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)] : null, lines: s ? Math.round(b.height / lh) : 0, headH: Math.round(h.getBoundingClientRect().height) }; }));
    r[k + '-fits'] = await page.evaluate(() => { const c = document.querySelector('.overflow-y-auto'); return c.scrollHeight <= c.clientHeight; });
    if (k !== 'closed-unsaved') await page.screenshot({ path: `${OUT}/screenshots/x-${k}-${width}.png` });
  }
  // the secret dialog's closed row, and the Register dialog's hint
  await page.goto(BASE + 's=reveal&o=apps'); await ready(page); await page.waitForSelector('[role="dialog"]');
  r.revealSummary = await page.evaluate(() => { const s = document.querySelector('[role="dialog"] summary'); const b = s.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(s); const rects = [...range.getClientRects()].filter((x) => x.width > 2); const tops = [...new Set(rects.map((x) => Math.round(x.top)))]; return { text: s.innerText.replace(/\s+/g, ' '), box: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)], lines: tops.length }; });
  await page.goto(BASE + 's=other&o=apps'); await ready(page); await page.waitForSelector('[role="dialog"]');
  r.registerDialog = await page.evaluate(() => { const d = document.querySelector('[role="dialog"]'); return { text: d.innerText.replace(/\s+/g, ' '), labels: [...d.querySelectorAll('label')].map((l) => l.innerText.replace(/\s+/g, ' ')), box: (() => { const b = d.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; })() }; });
  // type in the Knowledge row: does the mock's note follow (it should not: static)
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/measures/new.json`, JSON.stringify(res, null, 1));
for (const [w, r] of Object.entries(res)) { console.log('==', w);
  for (const [k, v] of Object.entries(r)) { if (v && v.head !== undefined) console.log(' ', k, '| head:', v.head, v.headH ?? '', '| bar:', v.bar ? `${v.barText} | pos ${v.position} | shadow ${v.shadow === 'none' ? 'none' : 'yes'} | over content ${v.overContent} | bar ${v.bar} | save ${v.save}` : 'none'); else console.log(' ', k, JSON.stringify(v).slice(0, 420)); } }
