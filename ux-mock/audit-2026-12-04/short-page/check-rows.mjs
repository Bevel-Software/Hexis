// Short-page audit: the row frame. Fits one screen, open and close by click and keyboard,
// independence, scroll steadiness, where Save sits, what typing does, the deep link, head geometry.
// Writes measures/rows.json. Run with Node where `playwright` resolves.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/short-page';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?';
const res = {};
const browser = await chromium.launch();
const ready = async (page) => { await page.waitForSelector('section.mock-row >> nth=5'); await page.waitForTimeout(700); };
const heads = () => [...document.querySelectorAll('section.mock-row > .mock-head')].map((h) => {
  const r = h.getBoundingClientRect();
  const [title, status] = h.querySelectorAll(':scope > span > span');
  const chev = h.querySelector('svg').getBoundingClientRect();
  const t = title.getBoundingClientRect(); const s = status.getBoundingClientRect();
  return { title: title.innerText, status: status.innerText, expanded: h.getAttribute('aria-expanded'),
    box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
    titleX: Math.round(t.left), statusLeft: Math.round(s.left), statusRight: Math.round(s.right), statusTop: Math.round(s.top - r.top), titleTop: Math.round(t.top - r.top),
    statusUnder: s.top > t.bottom - 2, chevronX: Math.round(chev.left),
    titleSize: getComputedStyle(title).fontSize, statusSize: getComputedStyle(status).fontSize, statusColour: getComputedStyle(status.querySelector('span') || status).color };
});
const page0 = () => { const c = document.querySelector('.overflow-y-auto'); const last = [...document.querySelectorAll('section.mock-row')].pop().getBoundingClientRect(); return { scrollHeight: c.scrollHeight, clientHeight: c.clientHeight, lastRowBottom: Math.round(last.bottom), fits: c.scrollHeight <= c.clientHeight, overflowX: document.documentElement.scrollWidth > innerWidth + 1 }; };
const focusInfo = () => { const el = document.activeElement; if (!el || el === document.body) return { name: null }; const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  return { name: (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.value || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 60), tag: el.tagName.toLowerCase(), ring: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0, box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }; };

const CLOSED = { closed: 's=open', 'closed-soon': 's=extended', 'closed-ok': 's=ok', 'closed-error': 's=error', 'closed-fresh': 'd=fresh&s=empty', 'closed-unverified': 'd=unverified&s=ok', 'closed-unsaved': 's=ok&u=audit' };
for (const [width, height] of [[1440, 900], [700, 900], [375, 812]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const r = (res[`${width}x${height}`] = {});
  // 1. Every closed state: does the page fit one screen, and what do the heads say and measure
  for (const [name, q] of Object.entries(CLOSED)) {
    await page.goto(BASE + q); await ready(page);
    r[name] = { page: await page.evaluate(page0), heads: await page.evaluate(heads) };
  }
  // 2. Click every head, one after the other, never closing: do they stack, how long is the page
  await page.goto(BASE + 's=open'); await ready(page);
  const stack = [];
  for (let i = 0; i < 6; i++) {
    const before = await page.evaluate((n) => Math.round(document.querySelectorAll('section.mock-row > .mock-head')[n].getBoundingClientRect().top), i);
    await page.locator('section.mock-row > .mock-head').nth(i).click(); await page.waitForTimeout(250);
    const after = await page.evaluate((n) => Math.round(document.querySelectorAll('section.mock-row > .mock-head')[n].getBoundingClientRect().top), i);
    stack.push({ clicked: i, headTopBefore: before, headTopAfter: after, open: await page.evaluate(() => document.querySelectorAll('section.mock-row[data-open]').length), ...(await page.evaluate(page0)) });
  }
  r.stackByClick = stack;
  r.stackScreens = Math.round((stack[5].scrollHeight / height) * 100) / 100;
  // then close them all again by click
  for (let i = 5; i >= 0; i--) { await page.locator('section.mock-row > .mock-head').nth(i).click(); await page.waitForTimeout(120); }
  r.closedAgain = await page.evaluate(() => document.querySelectorAll('section.mock-row[data-open]').length);
  // 3. Keyboard: Tab through the closed page; Enter and Space on a head; focus after; Tab into the open row
  await page.goto(BASE + 's=open'); await ready(page);
  const walk = [];
  for (let i = 0; i < 7; i++) { await page.keyboard.press('Tab'); walk.push(await page.evaluate(focusInfo)); }
  r.tabClosed = walk.map((w) => `${w.name}${w.ring ? ' [ring]' : ' [no ring]'}`);
  await page.goto(BASE + 's=open'); await ready(page);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab'); // App registrations
  const onApps = await page.evaluate(focusInfo);
  await page.keyboard.press('Enter'); await page.waitForTimeout(300);
  const afterEnter = { focus: await page.evaluate(focusInfo), open: await page.evaluate(() => document.querySelector('[data-testid="app-registrations-row"]').hasAttribute('data-open')) };
  if (width === 1440) await page.screenshot({ path: `${OUT}/screenshots/x-keys-apps-open-${width}.png` });
  const into = [];
  for (let i = 0; i < 7; i++) { await page.keyboard.press('Tab'); into.push((await page.evaluate(focusInfo)).name); }
  await page.keyboard.press('Shift+Tab');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+Tab');
  const back = await page.evaluate(focusInfo);
  await page.keyboard.press('Space'); await page.waitForTimeout(300);
  const afterSpace = { focus: await page.evaluate(focusInfo), open: await page.evaluate(() => document.querySelector('[data-testid="app-registrations-row"]').hasAttribute('data-open')) };
  r.keyboard = { onApps, afterEnter, tabIntoRow: into, backOnHead: back, afterSpace };
  // 4. Audit log: type, read the head, close, open again, read the field. And where Save sits.
  await page.goto(BASE + 's=ok&o=audit'); await ready(page);
  const field = page.locator('section.mock-row[data-open] input').first();
  const before = { value: await field.inputValue(), head: await page.locator('section.mock-row[data-open] > .mock-head').innerText() };
  await field.fill('90'); await page.waitForTimeout(300);
  const typed = { value: await field.inputValue(), head: await page.locator('section.mock-row[data-open] > .mock-head').innerText() };
  await page.locator('section.mock-row[data-open] > .mock-head').click(); await page.waitForTimeout(250);
  const closedHead = await page.locator('section.mock-row >> nth=2').locator('.mock-head').innerText();
  await page.locator('section.mock-row >> nth=2').locator('.mock-head').click(); await page.waitForTimeout(250);
  const reopened = { value: await page.locator('section.mock-row[data-open] input').first().inputValue() };
  await page.reload(); await ready(page);
  const reloaded = { value: await page.locator('section.mock-row[data-open] input').first().inputValue() };
  r.auditTyping = { before, typed, closedHead: closedHead.replace(/\s+/g, ' '), reopened, reloaded };
  // 5. Save: where it sits in each open form row, and whether it is in view when the row opens
  for (const [name, q] of Object.entries({ kb: 's=ok&o=kb', sso: 's=ok&o=sso', audit: 's=ok&o=audit', 'audit-unsaved': 's=ok&o=audit&u=audit', marketplace: 's=ok&o=marketplace', told: 's=ok&o=told', apps: 's=open&o=apps', 'two-open': 's=open&o=audit,apps' })) {
    await page.goto(BASE + q); await ready(page);
    r[`open-${name}`] = await page.evaluate((vh) => {
      const rows = [...document.querySelectorAll('section.mock-row[data-open]')].map((row) => {
        const b = row.getBoundingClientRect();
        const save = row.querySelector('.mock-save button');
        const sb = save?.getBoundingClientRect();
        const bg = save ? getComputedStyle(save).backgroundColor : null;
        const actions = [...row.querySelectorAll('button')].filter((x) => x.offsetParent && !x.classList.contains('mock-head')).map((x) => { const xb = x.getBoundingClientRect(); return { label: (x.getAttribute('aria-label') || x.innerText).trim().slice(0, 40), y: Math.round(xb.top), x: Math.round(xb.left), disabled: x.disabled }; });
        const fields = [...row.querySelectorAll('input,textarea,select')].filter((x) => x.offsetParent);
        const lastField = fields.length ? Math.round(fields[fields.length - 1].getBoundingClientRect().bottom) : null;
        return { title: row.querySelector('.mock-head span span').innerText, top: Math.round(b.top), height: Math.round(b.height), bottom: Math.round(b.bottom),
          save: sb ? { x: Math.round(sb.left), y: Math.round(sb.top), right: Math.round(sb.right), w: Math.round(sb.width), h: Math.round(sb.height), inView: sb.bottom <= vh, disabled: save.disabled, bg, rightInsetFromRow: Math.round(b.right - sb.right), belowLastField: lastField ? Math.round(sb.top - lastField) : null, gapToRowBottom: Math.round(b.bottom - sb.bottom) } : null,
          actions };
      });
      const c = document.querySelector('.overflow-y-auto');
      return { rows, screens: Math.round((c.scrollHeight / c.clientHeight) * 100) / 100, appsHeadInView: document.querySelector('[data-testid="app-registrations-row"] > .mock-head').getBoundingClientRect().bottom <= vh };
    }, height);
  }
  // 6. The product's own link into this page: /deployment#marketplace. Does the row open?
  await page.goto(BASE + 's=ok#marketplace'); await ready(page);
  r.hashMarketplace = await page.evaluate(() => ({ hash: location.hash, marketplaceOpen: document.getElementById('marketplace').hasAttribute('data-open'), anyOpen: document.querySelectorAll('section.mock-row[data-open]').length }));
  // 7. Hover on a head, and the pointer
  await page.goto(BASE + 's=open'); await ready(page);
  const h = page.locator('section.mock-row > .mock-head').nth(2);
  const bg0 = await h.evaluate((e) => getComputedStyle(e).backgroundColor);
  await h.hover(); await page.waitForTimeout(250);
  r.hover = { before: bg0, after: await h.evaluate((e) => getComputedStyle(e).backgroundColor), cursor: await h.evaluate((e) => getComputedStyle(e).cursor) };
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/measures/rows.json`, JSON.stringify(res, null, 1));
const brief = {};
for (const [k, v] of Object.entries(res)) {
  brief[k] = { fits: Object.fromEntries(Object.keys(CLOSED).map((n) => [n, `${v[n].page.fits ? 'fits' : 'SCROLLS'} (last row ends ${v[n].page.lastRowBottom})`])), stackScreens: v.stackScreens, stackOpen: v.stackByClick.map((s) => s.open).join(','), headMoved: v.stackByClick.map((s) => s.headTopAfter - s.headTopBefore).join(','), closedAgain: v.closedAgain, tabClosed: v.tabClosed, keyboard: v.keyboard, auditTyping: v.auditTyping, hash: v.hashMarketplace, hover: v.hover };
}
console.log(JSON.stringify(brief, null, 1));
