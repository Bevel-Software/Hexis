// Recheck of the shorter page: the App registrations row and its dialogs. The earlier audit's check-apps.mjs
// with the output path changed. Its measures also answer the checks of F53, F54, F57 and F58.
// Runs the acceptance checks of the earlier findings that still apply to the carried-over parts, plus Escape,
// Tab and first focus in every dialog, a refused copy, and a text scan. Writes measures/apps.json.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/short-page-recheck-3';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?o=apps&s=';
const res = {};
const browser = await chromium.launch();
const APPS = '[data-testid="app-registrations-row"]';
const focusName = () => { const a = document.activeElement; return a && a !== document.body ? (a.getAttribute('aria-label') || a.innerText || a.placeholder || a.tagName).trim().replace(/\s+/g, ' ').slice(0, 50) : null; };
const linesOf = (el) => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const words = []; let n;
  while ((n = walker.nextNode())) { const re = /\S+/g; let m; while ((m = re.exec(n.textContent))) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const rr = r.getClientRects()[0]; if (rr) words.push({ w: m[0], top: Math.round(rr.top) }); } }
  const tops = [...new Set(words.map((x) => x.top))].sort((a, b) => a - b);
  return { text: el.innerText.replace(/\s+/g, ' '), lines: tops.length, lastLine: words.filter((x) => x.top === tops[tops.length - 1]).map((x) => x.w).join(' ') };
};
for (const width of [1440, 700, 375]) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const page = await ctx.newPage();
  const r = (res[width] = {});
  const go = async (s) => { await page.goto(BASE + s); await page.waitForSelector(`${APPS}[data-open]`); await page.waitForTimeout(600); };
  // F18, F19, F23, F25, F30: where each registration and its Extend sit, relative to the row's top
  for (const s of ['open', 'extending', 'extended', 'extend-failed', 'ok', 'registered']) {
    await go(s);
    r[`rows-${s}`] = await page.evaluate((linesSrc) => {
      const linesOf = eval(linesSrc);
      const sec = document.querySelector('[data-testid="app-registrations-row"]');
      const top = sec.getBoundingClientRect().top;
      const items = [...sec.querySelectorAll('ul[aria-label="App registrations"] > li')].map((li) => {
        const b = li.getBoundingClientRect(); const btn = [...li.querySelectorAll('button')].find((x) => /Extend/.test(x.innerText)); const more = li.querySelector('button[aria-haspopup]').getBoundingClientRect();
        const line = li.querySelector('.text-meta > span');
        return { name: li.querySelector('.line-clamp-2').innerText, top: Math.round(b.top - top), height: Math.round(b.height), extend: btn ? [Math.round(btn.getBoundingClientRect().left), Math.round(btn.getBoundingClientRect().top - top), Math.round(btn.getBoundingClientRect().width), Math.round(btn.getBoundingClientRect().height), btn.disabled ? 'disabled' : 'on'] : null, more: [Math.round(more.left), Math.round(more.top - top), Math.round(more.width), Math.round(more.height)], line: linesOf(line), lineColour: getComputedStyle(line).color };
      });
      const hint = sec.querySelector('p');
      const reg = [...sec.querySelectorAll('button')].find((x) => x.innerText.trim() === 'Register app').getBoundingClientRect();
      return { head: sec.querySelector('.mock-head').innerText.replace(/\s+/g, ' '), hint: linesOf(hint), hintHeight: Math.round(hint.getBoundingClientRect().height), items, register: [Math.round(reg.left), Math.round(reg.top - top), Math.round(reg.width), Math.round(reg.height)], rowHeight: Math.round(sec.getBoundingClientRect().height), anyDot: /[·—–]/.test(sec.innerText) };
    }, `(${linesOf.toString()})`);
  }
  // F05, F20: long names
  await go('long');
  r.long = await page.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > innerWidth + 1, items: [...document.querySelectorAll('ul[aria-label="App registrations"] > li')].map((li) => { const n = li.querySelector('.line-clamp-2'); const nb = n.getBoundingClientRect(); const btn = [...li.querySelectorAll('button')].find((x) => /Extend/.test(x.innerText)); return { nameRight: Math.round(nb.right), extendLeft: btn ? Math.round(btn.getBoundingClientRect().left) : null, nameLines: Math.round(nb.height / parseFloat(getComputedStyle(n).lineHeight)), cut: n.scrollHeight > n.clientHeight + 1, title: n.getAttribute('title') === n.innerText }; }) }));
  // F08: the menu
  await go('menu');
  r.menu = await page.evaluate(() => { const m = document.querySelector('[role="menu"]'); const b = m.getBoundingClientRect(); const btn = document.querySelector('[data-testid="app-registrations-row"] button[aria-expanded="true"][aria-haspopup]').getBoundingClientRect();
    return { items: [...m.querySelectorAll('[role="menuitem"]')].map((i) => ({ t: i.innerText.trim(), icon: !!i.querySelector('svg'), iconX: Math.round(i.querySelector('svg')?.getBoundingClientRect().left), h: Math.round(i.getBoundingClientRect().height), colour: getComputedStyle(i).color })), gapUnderButton: Math.round(b.top - btn.bottom), rightEdges: [Math.round(b.right), Math.round(btn.right)], inView: b.right <= innerWidth && b.left >= 0 && b.bottom <= innerHeight, box: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)] }; });
  // Register dialog: F07, F32, first focus, Tab stays inside, Escape
  await go('register-form'); await page.waitForSelector('[role="dialog"]');
  const regBtn = page.locator('[role="dialog"] >> role=button[name="Register"]');
  const d0 = await regBtn.isDisabled();
  const focus0 = await page.evaluate(focusName);
  await page.locator('[role="dialog"] input').nth(0).fill('Acme Copilot (EU)');
  const d1 = await regBtn.isDisabled();
  await page.locator('[role="dialog"] input').nth(1).fill('https://helpdesk.acme.com/callback');
  const labels = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] label')].map((l) => ({ label: l.querySelector('span').innerText, value: l.querySelector('input').value, labelVisible: l.querySelector('span').getBoundingClientRect().height > 0 })));
  const walk = []; for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); walk.push(await page.evaluate(() => { const a = document.activeElement; const dlg = document.querySelector('[role="dialog"]'); return `${(a.getAttribute('aria-label') || a.innerText || a.placeholder || a.tagName).trim().slice(0, 30)}${dlg.contains(a) ? '' : ' [OUTSIDE]'}`; })); }
  const dlgBox = await page.evaluate(() => { const b = document.querySelector('[role="dialog"]').getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; });
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  r.register = { disabledEmpty: d0, firstFocus: focus0, disabledAfterName: d1, labels, tabWalk: walk, box: dlgBox, stillOpenAfterEscape: (await page.locator('[role="dialog"]').count()) > 0 };
  // Every dialog: first focus, each help line on its own, Tab stays inside, Escape
  for (const s of ['reveal', 'reveal-values', 'reveal-other', 'values', 'confirm-secret', 'confirm-remove', 'register-failed', 'registering', 'other']) {
    await go(s); await page.waitForSelector('[role="dialog"]'); await page.waitForTimeout(300);
    const info = await page.evaluate((linesSrc) => {
      const linesOf = eval(linesSrc);
      const dlg = [...document.querySelectorAll('[role="dialog"]')].pop(); const b = dlg.getBoundingClientRect();
      const blocks = [...dlg.querySelectorAll('p > span.block, p:not(:has(span.block)), summary, [role="alert"]')].filter((e) => e.innerText.trim()).map(linesOf);
      const a = document.activeElement;
      const title = dlg.querySelector('h2, h3, [id]');
      return { box: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)], inView: b.bottom <= innerHeight && b.top >= 0, title: title?.innerText, titleTop: Math.round(title?.getBoundingClientRect().top), blocks, firstFocus: a ? (a.getAttribute('aria-label') || a.innerText || a.placeholder || a.tagName).trim().slice(0, 40) : null, focusInside: dlg.contains(a), links: dlg.querySelectorAll('a').length, portal: (dlg.innerText.match(/portal/gi) || []).length, text: dlg.innerText.replace(/\s+/g, ' ').slice(0, 700), badChars: (dlg.innerText.match(/[—–·]/g) || []).join(''), modal: dlg.getAttribute('aria-modal'), label: dlg.getAttribute('aria-labelledby') || dlg.getAttribute('aria-label'), buttons: [...dlg.querySelectorAll('button')].filter((x) => x.offsetParent).map((x) => { const xb = x.getBoundingClientRect(); return `${(x.getAttribute('aria-label') || x.innerText).trim().slice(0, 28)} ${Math.round(xb.width)}x${Math.round(xb.height)}${x.disabled ? ' off' : ''}`; }) };
    }, `(${linesOf.toString()})`);
    const walk2 = []; for (let i = 0; i < 9; i++) { await page.keyboard.press('Tab'); walk2.push(await page.evaluate(() => { const a = document.activeElement; const dlg = [...document.querySelectorAll('[role="dialog"]')].pop(); return `${(a.getAttribute('aria-label') || a.innerText || a.placeholder || a.tagName).trim().slice(0, 26)}${dlg.contains(a) ? '' : ' [OUTSIDE]'}`; })); }
    await page.keyboard.press('Escape'); await page.waitForTimeout(450);
    r[`dialog-${s}`] = { ...info, tabWalk: walk2, stillOpenAfterEscape: (await page.locator('[role="dialog"]').count()) > 0, focusAfterEscape: await page.evaluate(focusName) };
  }
  // F41: the row behind the dialog after New secret, and the closed row opened by a click
  await go('reveal-other'); await page.waitForSelector('[role="dialog"]');
  const behind = await page.evaluate(() => [...document.querySelectorAll('ul[aria-label="App registrations"] > li')].map((li) => li.innerText.replace(/\s+/g, ' ').slice(0, 80)));
  await page.locator('[role="dialog"] summary').click(); await page.waitForTimeout(400);
  r.revealOtherOpened = { behind, copyButtons: await page.locator('[role="dialog"] button[aria-label^="Copy"]').count(), dialogInView: await page.evaluate(() => { const b = document.querySelector('[role="dialog"]').getBoundingClientRect(); return b.bottom <= innerHeight && b.top >= 0; }), doneInView: await page.evaluate(() => { const d = [...document.querySelectorAll('[role="dialog"] button')].find((x) => /Done/.test(x.innerText)).getBoundingClientRect(); return d.bottom <= innerHeight; }) };
  if (width !== 700) await page.screenshot({ path: `${OUT}/screenshots/x-reveal-other-opened-${width}.png` });
  // Text scan of the proposal's own words: heads and the App registrations row in every state
  const scan = {};
  for (const s of ['open', 'ok', 'long', 'empty', 'error', 'menu', 'extending', 'extend-failed', 'extended', 'registered']) {
    await go(s);
    scan[s] = await page.evaluate(() => { const heads = [...document.querySelectorAll('section.mock-row > .mock-head')].map((h) => h.innerText).join(' | '); const row = document.querySelector('[data-testid="app-registrations-row"]').innerText; return { bad: ((heads + row).match(/[—–·]/g) || []).join(''), people: (row.match(/\b(users|people)\b/g) || []).join(',') }; });
  }
  r.scan = scan;
  await ctx.close();
}
// A browser that refuses the clipboard: the secret's copy button
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(BASE + 'reveal'); await page.waitForSelector('[role="dialog"]'); await page.waitForTimeout(600);
  await page.click('role=button[name="Copy client secret"]'); await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/screenshots/x-reveal-copy-refused-1440.png` });
  await page.waitForTimeout(2500);
  res.copyRefused = await page.evaluate(() => ({ text: document.querySelector('[role="dialog"]').innerText.replace(/\s+/g, ' ').slice(0, 500), selection: String(getSelection()) }));
  await ctx.close();
}
// A browser that allows it: what the button says after a copy
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const page = await ctx.newPage();
  await page.goto(BASE + 'reveal'); await page.waitForSelector('[role="dialog"]'); await page.waitForTimeout(600);
  await page.click('role=button[name="Copy client secret"]'); await page.waitForTimeout(300);
  res.copyAllowed = await page.evaluate(async () => ({ clipboard: await navigator.clipboard.readText().catch((e) => 'ERR ' + e.message), buttons: [...document.querySelectorAll('[role="dialog"] button')].map((x) => (x.getAttribute('aria-label') || x.innerText).trim().slice(0, 30)), status: [...document.querySelectorAll('[role="dialog"] [role="status"], [role="dialog"] [aria-live]')].map((x) => x.innerText) }));
  await page.screenshot({ path: `${OUT}/screenshots/x-reveal-copied-1440.png` });
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/measures/apps.json`, JSON.stringify(res, null, 1));
console.log('written');
