// Recheck of the shorter page: the row frame. Based on the earlier audit's check-rows.mjs, with the
// acceptance checks of F44, F49, F50, F51, F55 and F56 added. Writes measures/rows.json.
// Run with Node where `playwright` resolves.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/short-page-recheck-3';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?';
const res = {};
const browser = await chromium.launch();
const ready = async (page) => { await page.waitForSelector('section.mock-row >> nth=5'); await page.waitForTimeout(700); };
const heads = () => [...document.querySelectorAll('section.mock-row > .mock-head')].map((h) => {
  const r = h.getBoundingClientRect();
  const [title, status] = h.querySelectorAll(':scope > span > span');
  const chev = h.querySelector('svg').getBoundingClientRect();
  const t = title.getBoundingClientRect(); const s = status.getBoundingClientRect();
  const lh = parseFloat(getComputedStyle(status).lineHeight) || 17;
  return { title: title.innerText, status: status.innerText, expanded: h.getAttribute('aria-expanded'),
    box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
    titleX: Math.round(t.left), statusLeft: Math.round(s.left), statusRight: Math.round(s.right), statusTop: Math.round(s.top - r.top), titleTop: Math.round(t.top - r.top),
    statusUnder: s.top > t.bottom - 2, statusLines: Math.round(s.height / lh), chevronX: Math.round(chev.left),
    titleSize: getComputedStyle(title).fontSize, statusSize: getComputedStyle(status).fontSize, statusColour: getComputedStyle(status.querySelector('span:not([aria-hidden])') || status).color,
    dot: !!status.querySelector('[aria-hidden]') };
});
const page0 = () => { const c = document.querySelector('.overflow-y-auto'); const last = [...document.querySelectorAll('section.mock-row')].pop().getBoundingClientRect(); return { scrollHeight: c.scrollHeight, clientHeight: c.clientHeight, scrollTop: Math.round(c.scrollTop), lastRowBottom: Math.round(last.bottom), fits: c.scrollHeight <= c.clientHeight, overflowX: document.documentElement.scrollWidth > innerWidth + 1 }; };
const focusInfo = () => { const el = document.activeElement; if (!el || el === document.body) return { name: null }; const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  return { name: (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.value || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 70), tag: el.tagName.toLowerCase(), ring: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0, box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], inView: r.top >= 0 && r.bottom <= innerHeight }; };
const openCount = () => document.querySelectorAll('section.mock-row[data-open]').length;
const headTop = (n) => { const r = document.querySelectorAll('section.mock-row > .mock-head')[n].getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), inView: r.top >= 0 && r.bottom <= innerHeight }; };
const saveInfo = (vh) => {
  const rows = [...document.querySelectorAll('section.mock-row[data-open]')].map((row) => {
    const b = row.getBoundingClientRect();
    const holder = row.querySelector(':scope > .mock-save');
    const save = holder?.querySelector('button');
    const sb = save?.getBoundingClientRect();
    const note = holder?.querySelector('[role="status"]'); const alert = holder?.querySelector('[role="alert"]');
    const actions = [...row.querySelectorAll('button')].filter((x) => x.offsetParent && !x.classList.contains('mock-head')).map((x) => { const xb = x.getBoundingClientRect(); return { label: (x.getAttribute('aria-label') || x.innerText).trim().slice(0, 40), y: Math.round(xb.top), x: Math.round(xb.left), disabled: x.disabled, bg: getComputedStyle(x).backgroundColor }; });
    const fields = [...row.querySelectorAll('input,textarea,select')].filter((x) => x.offsetParent);
    const lastField = fields.length ? Math.round(fields[fields.length - 1].getBoundingClientRect().bottom) : null;
    return { title: row.querySelector('.mock-head span span').innerText, head: row.querySelector('.mock-head').innerText.replace(/\s+/g, ' '), top: Math.round(b.top), height: Math.round(b.height), bottom: Math.round(b.bottom),
      save: sb ? { label: save.innerText, x: Math.round(sb.left), y: Math.round(sb.top), right: Math.round(sb.right), w: Math.round(sb.width), h: Math.round(sb.height), inView: sb.bottom <= vh && sb.top >= 0, disabled: save.disabled, bg: getComputedStyle(save).backgroundColor, colour: getComputedStyle(save).color, opacity: getComputedStyle(save).opacity, sticky: getComputedStyle(holder).position, dirty: holder.hasAttribute('data-dirty'), belowLastField: lastField ? Math.round(sb.top - lastField) : null, gapToRowBottom: Math.round(b.bottom - sb.bottom),
        note: note ? { text: note.innerText, colour: getComputedStyle(note).color, x: Math.round(note.getBoundingClientRect().left), y: Math.round(note.getBoundingClientRect().top) } : null,
        alert: alert ? { text: alert.innerText, y: Math.round(alert.getBoundingClientRect().top), inView: alert.getBoundingClientRect().bottom <= vh } : null } : null,
      actions };
  });
  const c = document.querySelector('.overflow-y-auto');
  return { open: rows.length, rows, screens: Math.round((c.scrollHeight / c.clientHeight) * 100) / 100 };
};

const CLOSED = { closed: 's=open', 'closed-soon': 's=extended', 'closed-ok': 's=ok', 'closed-error': 's=error', 'closed-fresh': 'd=fresh&s=empty', 'closed-unverified': 'd=unverified&s=ok', 'closed-unsaved': 's=ok&u=audit', 'closed-long': 's=long' };
for (const [width, height] of [[1440, 900], [700, 900], [375, 812]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); }); page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  const r = (res[`${width}x${height}`] = {});
  // 1. Every closed state: does the page fit one screen, and what do the heads say and measure
  for (const [name, q] of Object.entries(CLOSED)) {
    await page.goto(BASE + q); await ready(page);
    r[name] = { page: await page.evaluate(page0), heads: await page.evaluate(heads) };
  }
  // 2. F44: click every head, one after the other, never closing. One open after each click; the clicked head in view.
  await page.goto(BASE + 's=open'); await ready(page);
  const stack = [];
  for (let i = 0; i < 6; i++) {
    const before = await page.evaluate(headTop, i);
    await page.locator('section.mock-row > .mock-head').nth(i).click(); await page.waitForTimeout(300);
    const after = await page.evaluate(headTop, i);
    stack.push({ clicked: i, headTopBefore: before.top, headTopAfter: after.top, headInView: after.inView, open: await page.evaluate(openCount), openTitle: await page.evaluate(() => document.querySelector('section.mock-row[data-open] .mock-head span span')?.innerText), ...(await page.evaluate(page0)) });
  }
  r.stackByClick = stack;
  // and back up: 4, 3, 2, 1, 0 (a tall row above closes when a lower one is open; then the other way round)
  const up = [];
  for (let i = 4; i >= 0; i--) {
    const before = await page.evaluate(headTop, i);
    await page.locator('section.mock-row > .mock-head').nth(i).click(); await page.waitForTimeout(300);
    const after = await page.evaluate(headTop, i);
    up.push({ clicked: i, headTopBefore: before.top, headTopAfter: after.top, headInView: after.inView, open: await page.evaluate(openCount), ...(await page.evaluate(page0)) });
  }
  r.stackBackUp = up;
  // the open row's own head closes it
  await page.locator('section.mock-row[data-open] > .mock-head').click(); await page.waitForTimeout(250);
  r.closedAgain = await page.evaluate(openCount);
  // 2b. The worst case for "the clicked row stays in view": the first row open, scrolled to its end, then the next head clicked
  await page.goto(BASE + 's=open&o=kb'); await ready(page);
  await page.evaluate(() => { const c = document.querySelector('.overflow-y-auto'); c.scrollTop = c.scrollHeight; }); await page.waitForTimeout(200);
  const pre = { page: await page.evaluate(page0), sso: await page.evaluate(headTop, 1), apps: await page.evaluate(headTop, 5) };
  await page.locator('section.mock-row > .mock-head').nth(5).click(); await page.waitForTimeout(350);
  r.fromBottomOfKbClickApps = { pre, post: { page: await page.evaluate(page0), apps: await page.evaluate(headTop, 5), open: await page.evaluate(openCount), extendInView: await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Extend 1 year/.test(x.innerText)); const rr = b?.getBoundingClientRect(); return rr ? rr.top >= 0 && rr.bottom <= innerHeight : null; }) } };
  if (width !== 700) await page.screenshot({ path: `${OUT}/screenshots/x-kb-bottom-then-apps-${width}.png` });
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
  for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+Tab');
  const back = await page.evaluate(focusInfo);
  await page.keyboard.press('Space'); await page.waitForTimeout(300);
  const afterSpace = { focus: await page.evaluate(focusInfo), open: await page.evaluate(() => document.querySelector('[data-testid="app-registrations-row"]').hasAttribute('data-open')) };
  // Keyboard, one open at a time: open the first row by keyboard, Tab on to the second head, Enter
  await page.goto(BASE + 's=open&o=sso'); await ready(page);
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  const onSso = await page.evaluate(focusInfo);
  const trail = [];
  for (let i = 0; i < 30; i++) { await page.keyboard.press('Tab'); const f = await page.evaluate(focusInfo); trail.push(`${f.name}${f.ring ? '' : ' [no ring]'}${f.inView ? '' : ' [out of view]'}`); if (f.name && f.name.startsWith('Audit log')) break; }
  await page.keyboard.press('Enter'); await page.waitForTimeout(350);
  const kbSwitch = { focus: await page.evaluate(focusInfo), open: await page.evaluate(openCount), openTitle: await page.evaluate(() => document.querySelector('section.mock-row[data-open] .mock-head span span')?.innerText) };
  r.keyboard = { onApps, afterEnter, tabIntoRow: into, backOnHead: back, afterSpace, onSso, trailThroughSso: trail, kbSwitch };
  // 4. Audit log: type, read the head and the Save, close, open again, read the field
  await page.goto(BASE + 's=ok&o=audit'); await ready(page);
  const field = page.locator('section.mock-row[data-open] input').first();
  const before = { value: await field.inputValue(), ...(await page.evaluate(saveInfo, height)).rows[0] };
  await field.fill('90'); await page.waitForTimeout(400);
  const typed = { value: await field.inputValue(), ...(await page.evaluate(saveInfo, height)).rows[0] };
  await page.locator('section.mock-row[data-open] > .mock-head').click(); await page.waitForTimeout(250);
  const closedHead = await page.locator('section.mock-row >> nth=2').locator('.mock-head').innerText();
  await page.locator('section.mock-row >> nth=2').locator('.mock-head').click(); await page.waitForTimeout(250);
  const reopened = { value: await page.locator('section.mock-row[data-open] input').first().inputValue() };
  await page.reload(); await ready(page);
  const reloaded = { value: await page.locator('section.mock-row[data-open] input').first().inputValue() };
  r.auditTyping = { before: { value: before.value, head: before.head, save: before.save }, typed: { value: typed.value, head: typed.head, save: typed.save }, closedHead: closedHead.replace(/\s+/g, ' '), reopened, reloaded };
  // 4b. The drawn unsaved row: click Save, then open another row and come back
  await page.goto(BASE + 's=ok&o=audit&u=audit'); await ready(page);
  const s0 = (await page.evaluate(saveInfo, height)).rows[0];
  await page.locator('section.mock-row[data-open] .mock-save button').click(); await page.waitForTimeout(500);
  const s1 = (await page.evaluate(saveInfo, height)).rows[0];
  await page.locator('section.mock-row > .mock-head').nth(1).click(); await page.waitForTimeout(300);
  const auditHeadWhileOther = (await page.locator('section.mock-row >> nth=2').locator('.mock-head').innerText()).replace(/\s+/g, ' ');
  r.unsavedClickSave = { before: { head: s0.head, save: s0.save }, afterClick: { head: s1.head, save: s1.save }, auditHeadAfterOpeningSso: auditHeadWhileOther, open: await page.evaluate(openCount) };
  // 5. Save: where it sits in each open form row, what it looks like, whether it is in view when the row opens
  const OPEN = { kb: 's=ok&o=kb', 'kb-unsaved': 's=ok&o=kb&u=kb', sso: 's=ok&o=sso', 'sso-unverified': 'd=unverified&s=ok&o=sso', audit: 's=ok&o=audit', 'audit-unsaved': 's=ok&o=audit&u=audit', 'audit-saving': 's=ok&o=audit&u=audit&save=saving', 'audit-saved': 's=ok&o=audit&u=audit&save=saved', 'audit-save-failed': 's=ok&o=audit&u=audit&save=failed', 'kb-saving': 's=ok&o=kb&u=kb&save=saving', 'kb-saved': 's=ok&o=kb&u=kb&save=saved', 'kb-save-failed': 's=ok&o=kb&u=kb&save=failed', 'kb-saved-restart': 's=ok&o=kb&u=kb&save=restart', 'sso-unsaved-none': 's=ok&o=sso', marketplace: 's=ok&o=marketplace', told: 's=ok&o=told', apps: 's=open&o=apps', 'two-asked': 's=open&o=audit,apps', 'fresh-marketplace': 'd=fresh&s=empty&o=marketplace', 'fresh-told': 'd=fresh&s=empty&o=told' };
  for (const [name, q] of Object.entries(OPEN)) {
    await page.goto(BASE + q); await ready(page);
    r[`open-${name}`] = await page.evaluate(saveInfo, height);
    if (/^kb-(saving|saved|save-failed|saved-restart)$/.test(name) && width !== 700) await page.screenshot({ path: `${OUT}/screenshots/x-${name}-${width}.png` });
  }
  // 5b. kb with an edit: scroll to the end of the row. Does the stuck Save cover a field or the next head?
  await page.goto(BASE + 's=ok&o=kb&u=kb'); await ready(page);
  await page.evaluate(() => { const c = document.querySelector('.overflow-y-auto'); c.scrollTop = c.scrollHeight; }); await page.waitForTimeout(250);
  r.kbUnsavedAtEnd = await page.evaluate(saveInfo, height);
  if (width !== 700) await page.screenshot({ path: `${OUT}/screenshots/x-kb-unsaved-end-${width}.png` });
  // 6. F51: links that name a section
  for (const [k, q, id] of [['hashMarketplace', 's=ok#marketplace', 'marketplace'], ['hashApps', 's=open#app-registrations', 'app-registrations'], ['hashAppsFromAudit', 's=open&o=audit#app-registrations', 'app-registrations']]) {
    await page.goto('about:blank'); await page.goto(BASE + q); await ready(page);
    r[k] = await page.evaluate((id) => { const el = document.getElementById(id); const hb = el?.querySelector('.mock-head').getBoundingClientRect(); return { hash: location.hash, rowOpen: !!el?.hasAttribute('data-open'), anyOpen: document.querySelectorAll('section.mock-row[data-open]').length, headTop: hb ? Math.round(hb.top) : null, headInView: hb ? hb.top >= 0 && hb.bottom <= innerHeight : null, scrollTop: Math.round(document.querySelector('.overflow-y-auto').scrollTop) }; }, id);
  }
  // 7. Hover on a head, and the pointer
  await page.goto(BASE + 's=open'); await ready(page);
  const h = page.locator('section.mock-row > .mock-head').nth(2);
  const bg0 = await h.evaluate((e) => getComputedStyle(e).backgroundColor);
  await h.hover(); await page.waitForTimeout(250);
  r.hover = { before: bg0, after: await h.evaluate((e) => getComputedStyle(e).backgroundColor), cursor: await h.evaluate((e) => getComputedStyle(e).cursor) };
  r.consoleErrors = errors;
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/measures/rows.json`, JSON.stringify(res, null, 1));
const brief = {};
for (const [k, v] of Object.entries(res)) {
  brief[k] = { fits: Object.fromEntries(Object.keys(CLOSED).map((n) => [n, `${v[n].page.fits ? 'fits' : 'SCROLLS'} (last row ends ${v[n].page.lastRowBottom})`])),
    stackOpen: v.stackByClick.map((s) => s.open).join(','), stackHeadInView: v.stackByClick.map((s) => s.headInView).join(','), stackHeadMoved: v.stackByClick.map((s) => s.headTopAfter - s.headTopBefore).join(','), stackScreens: v.stackByClick.map((s) => Math.round((s.scrollHeight / s.clientHeight) * 100) / 100).join(','),
    backUpOpen: v.stackBackUp.map((s) => s.open).join(','), backUpInView: v.stackBackUp.map((s) => s.headInView).join(','), backUpMoved: v.stackBackUp.map((s) => s.headTopAfter - s.headTopBefore).join(','), closedAgain: v.closedAgain,
    fromBottomOfKbClickApps: v.fromBottomOfKbClickApps, tabClosed: v.tabClosed, keyboard: v.keyboard, auditTyping: v.auditTyping, unsavedClickSave: v.unsavedClickSave,
    save: Object.fromEntries(Object.keys(v).filter((n) => n.startsWith('open-')).map((n) => [n, v[n].rows.map((x) => x.save ? `${x.save.label} y${x.save.y} ${x.save.inView ? 'in view' : 'OUT OF VIEW'} ${x.save.disabled ? 'off' : 'on'} ${x.save.bg} ${x.save.sticky}${x.save.note ? ' note:' + x.save.note.text : ''}${x.save.alert ? ' alert:' + x.save.alert.text : ''} | head: ${x.head}` : `no save | head: ${x.head}`).join(' || ') + ` | open ${v[n].open} | screens ${v[n].screens}`])),
    kbUnsavedAtEnd: v.kbUnsavedAtEnd.rows.map((x) => x.save), hashMarketplace: v.hashMarketplace, hashApps: v.hashApps, hashAppsFromAudit: v.hashAppsFromAudit, hover: v.hover, consoleErrors: v.consoleErrors };
}
console.log(JSON.stringify(brief, null, 1));
