// Recheck: two pictures and a few boxes for the marked pictures. Writes measures/boxes.json.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/short-page-recheck-2';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?';
const box = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
const res = {};
const browser = await chromium.launch();
const ready = async (page) => { await page.waitForSelector('section.mock-row >> nth=5'); await page.waitForTimeout(700); };
{
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 }); const page = await ctx.newPage();
  await page.goto(BASE + 's=ok&o=kb&u=kb'); await ready(page);
  for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
  await page.waitForTimeout(200);
  res.focusUnderBar375 = await page.evaluate(`(() => { const box = ${box.toString()}; return { focus: box(document.activeElement), name: document.activeElement.value, bar: box(document.querySelector('section.mock-row[data-open] > .mock-save')) }; })()`);
  await page.screenshot({ path: `${OUT}/screenshots/x-kb-unsaved-focus-under-bar-375.png` });
  await page.goto(BASE + 's=extend-failed&o=apps'); await ready(page);
  res.extendFailedLine375 = await page.evaluate(`(() => { const box = ${box.toString()}; return box(document.querySelector('ul[aria-label="App registrations"] [role="alert"]')); })()`);
  await ctx.close();
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }); const page = await ctx.newPage();
  await page.goto(BASE + 's=other&o=apps'); await ready(page); await page.waitForSelector('[role="dialog"]');
  res.redirectLabel1440 = await page.evaluate(`(() => { const box = ${box.toString()}; const l = document.querySelectorAll('[role="dialog"] label')[1]; return { label: box(l.querySelector('span')), field: box(l.querySelector('input')) }; })()`);
  for (const [k, q] of [['audit', 's=ok&o=audit'], ['audit-unsaved', 's=ok&o=audit&u=audit'], ['audit-saving', 's=ok&o=audit&u=audit&save=saving'], ['audit-saved', 's=ok&o=audit&u=audit&save=saved'], ['audit-save-failed', 's=ok&o=audit&u=audit&save=failed']]) {
    await page.goto(BASE + q); await ready(page);
    res[`save-${k}`] = await page.evaluate(`(() => { const box = ${box.toString()}; const row = document.querySelector('section.mock-row[data-open]'); return { save: box(row.querySelector('.mock-save button')), row: box(row), alert: row.querySelector('.mock-save [role=alert]') ? box(row.querySelector('.mock-save [role=alert]')) : null }; })()`);
  }
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/measures/boxes.json`, JSON.stringify(res, null, 1));
console.log(JSON.stringify(res));
