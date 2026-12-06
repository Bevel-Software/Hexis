// Seventh recheck: copied from the sixth, output path changed.
// Behaviour checks, copied from the fifth recheck for the sixth (output path changed). From the fourth recheck for the fifth: "Go to it" by mouse and keyboard, focus after it,
// Register enabling, Escape on confirms, positions for F19, separators for F30.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/recheck-7';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?s=';
const res = {};
const browser = await chromium.launch();
const focusInfo = () => {
  const el = document.activeElement;
  const c = document.querySelector('.overflow-y-auto');
  const r = el ? el.getBoundingClientRect() : null;
  return { name: el && el !== document.body ? (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.tagName).trim().slice(0, 60) : null,
    box: r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null,
    scrollTop: c ? Math.round(c.scrollTop) : null,
    sectionTop: Math.round(document.querySelector('[data-testid="app-registrations-row"]')?.getBoundingClientRect().top ?? NaN) };
};
for (const width of [1440, 700, 375]) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const r = (res[width] = {});
  // 1. Go to it, by mouse
  for (const s of ['open', 'extended']) {
    await page.goto(BASE + s); await page.waitForSelector('text=What agents are told'); await page.waitForTimeout(700);
    await page.click('[data-testid="app-registrations-notice"] >> role=button[name="Go to it"]');
    await page.waitForTimeout(1500);
    const land = await page.evaluate(() => {
      const q = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
      const ext = [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === 'Extend 1 year').map((b) => { const x = b.getBoundingClientRect(); return [Math.round(x.x), Math.round(x.y)]; });
      const save = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Save and continue')?.getBoundingClientRect();
      return { section: q('[data-testid="app-registrations-row"]'), extends: ext, saveBottom: save ? Math.round(save.bottom) : null, innerHeight };
    });
    r[`goClick-${s}`] = { ...land, focus: await page.evaluate(focusInfo) };
    await page.screenshot({ path: `${OUT}/screenshots/x-goto-click-${s}-${width}.png` });
  }
  // 2. Keyboard: Tab from the top, Enter on Go to it, then Tab twice
  await page.goto(BASE + 'open'); await page.waitForSelector('text=What agents are told'); await page.waitForTimeout(700);
  const walk = [];
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Tab'); walk.push(await page.evaluate(focusInfo)); }
  r.tabFromTop = walk;
  await page.goto(BASE + 'open'); await page.waitForSelector('text=What agents are told'); await page.waitForTimeout(700);
  await page.keyboard.press('Tab');
  const onGo = await page.evaluate(focusInfo);
  await page.keyboard.press('Enter'); await page.waitForTimeout(1500);
  const afterEnter = await page.evaluate(focusInfo);
  await page.screenshot({ path: `${OUT}/screenshots/x-goto-keys-enter-${width}.png` });
  await page.keyboard.press('Tab'); await page.waitForTimeout(800);
  const afterTab = await page.evaluate(focusInfo);
  await page.screenshot({ path: `${OUT}/screenshots/x-goto-keys-tab-${width}.png` });
  // how many Tab presses from Go to it to the first Extend
  let n = 1, name = afterTab.name;
  while (name !== 'Extend 1 year' && n < 80) { await page.keyboard.press('Tab'); n++; name = (await page.evaluate(focusInfo)).name; }
  r.keyboardGo = { onGo, afterEnter, afterTab, tabsFromGoToFirstExtend: n };
  // 2b (fifth recheck). The same with the amber line, and Space as well as Enter, and Shift+Tab back
  for (const [s, key] of [['extended', 'Enter'], ['open', 'Space']]) {
    await page.goto(BASE + s); await page.waitForSelector('text=What agents are told'); await page.waitForTimeout(700);
    await page.keyboard.press('Tab');
    const on = await page.evaluate(focusInfo);
    await page.keyboard.press(key); await page.waitForTimeout(1500);
    const after = await page.evaluate(focusInfo);
    await page.keyboard.press('Tab'); await page.waitForTimeout(800);
    const tab = await page.evaluate(focusInfo);
    await page.keyboard.press('Shift+Tab'); await page.waitForTimeout(800);
    const back = await page.evaluate(focusInfo);
    await page.keyboard.press('Shift+Tab'); await page.waitForTimeout(800);
    const back2 = await page.evaluate(focusInfo);
    r[`keyboardGo-${s}-${key}`] = { on, after, tab, shiftTab: back, shiftTab2: back2 };
  }
  // 3. Register enabling
  await page.goto(BASE + 'open'); await page.waitForSelector('text=What agents are told'); await page.waitForTimeout(500);
  const reg = () => page.locator('role=button[name="Register"]').isDisabled();
  const before = await reg();
  await page.fill('role=textbox[name="Name"s]', 'Acme Copilot (EU)');
  const afterName = await reg();
  r.register = { disabledEmpty: before, disabledAfterName: afterName };
  // 4. Escape on the confirms
  for (const s of ['confirm-secret', 'confirm-remove', 'values', 'reveal']) {
    await page.goto(BASE + s); await page.waitForSelector('[role="dialog"]'); await page.waitForTimeout(500);
    await page.keyboard.press('Escape'); await page.waitForTimeout(500);
    r[`escape-${s}`] = { dialogStillOpen: await page.locator('[role="dialog"]').count() > 0 };
  }
  // 5. Positions for F19: every Extend button's y relative to the section top, in open, extending, extended
  for (const s of ['open', 'extending', 'extended', 'extend-failed']) {
    await page.goto(BASE + s); await page.waitForSelector('text=What agents are told'); await page.waitForTimeout(600);
    r[`rows-${s}`] = await page.evaluate(() => {
      const sec = document.querySelector('[data-testid="app-registrations-row"]').getBoundingClientRect().top;
      const items = [...document.querySelectorAll('ul[aria-label="App registrations"] > li')].map((li) => {
        const b = li.getBoundingClientRect();
        const btn = [...li.querySelectorAll('button')].find((x) => /Extend/.test(x.innerText));
        // lines of the two text lines under the name
        const lines = [...li.querySelectorAll('.text-meta > span')].map((sp) => ({ text: sp.innerText, lines: Math.round(sp.getBoundingClientRect().height / parseFloat(getComputedStyle(sp).lineHeight)) }));
        return { top: Math.round(b.top - sec), height: Math.round(b.height), extendTop: btn ? Math.round(btn.getBoundingClientRect().top - sec) : null, lines };
      });
      const dots = /·/.test(document.querySelector('[data-testid="app-registrations-row"]').innerText);
      return { items, anyDot: dots };
    });
  }
  // 6. The notice's own text box: lines, and a word alone on the last line
  for (const s of ['open', 'extended', 'long']) {
    await page.goto(BASE + s); await page.waitForSelector('text=What agents are told'); await page.waitForTimeout(600);
    r[`notice-${s}`] = await page.evaluate(() => {
      const n = document.querySelector('[data-testid="app-registrations-notice"]');
      const span = n.querySelector('span');
      const range = document.createRange(); range.selectNodeContents(span);
      const rects = [...range.getClientRects()];
      const ys = [...new Set(rects.map((x) => Math.round(x.top)))];
      // words on the last line
      const words = span.innerText.split(/\s+/); let last = [];
      const lastTop = Math.max(...ys);
      const textNode = span.firstChild; let pos = 0; const r2 = document.createRange();
      for (const w of words) { const i = textNode.textContent.indexOf(w, pos); r2.setStart(textNode, i); r2.setEnd(textNode, i + w.length); if (Math.round(r2.getBoundingClientRect().top) === lastTop) last.push(w); pos = i + w.length; }
      const b = n.getBoundingClientRect();
      return { lines: ys.length, lastLine: last.join(' '), box: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)], role: n.getAttribute('role'), overflow: document.documentElement.scrollWidth > innerWidth };
    });
  }
  await ctx.close();
}
// 7. A browser that refuses the clipboard: the secret's copy button
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(BASE + 'reveal'); await page.waitForSelector('[role="dialog"]'); await page.waitForTimeout(600);
  await page.click('role=button[name="Copy client secret"]'); await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/screenshots/x-reveal-copy-refused-1440.png` });
  await page.waitForTimeout(2500);
  res.copyRefused = await page.evaluate(() => ({ text: document.querySelector('[role="dialog"]').innerText.slice(0, 600), selection: String(getSelection()) }));
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/measures/behaviour.json`, JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
