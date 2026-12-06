// Seventh recheck: copied from the sixth, output path changed.
// Geometry checks, copied from the fifth recheck for the sixth (output path changed). From the fourth recheck for the fifth (name field, reveal-other and output path changed)
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const b = await chromium.launch(); const out = {};
for (const w of [1440, 700, 375]) {
  const p = await (await b.newContext({ viewport: { width: w, height: 900 } })).newPage();
  const go = async (s) => { await p.goto('http://127.0.0.1:5181/mock-app-reg.html?s=' + s); await p.waitForSelector('text=What agents are told'); await p.waitForTimeout(500); };
  const o = (out[w] = {});
  for (const s of ['open', 'error']) {
    await go(s);
    o['f02-' + s] = await p.evaluate(() => {
      const sec = document.querySelector('[data-testid="app-registrations-row"]');
      const hint = sec.querySelector('p'); const h = hint.getBoundingClientRect();
      const next = sec.querySelector('ul') || sec.querySelector('[role="alert"]');
      const name = [...sec.querySelectorAll('label')].find((l) => l.innerText.trim().startsWith('Name')).querySelector('input').getBoundingClientRect();
      return { hintBottom: Math.round(h.bottom), hintHeight: Math.round(h.height), nextTop: Math.round(next.getBoundingClientRect().top), nextIs: next.tagName + (next.getAttribute('role') ? ':' + next.getAttribute('role') : ''), nameTop: Math.round(name.top) };
    });
  }
  await go('long');
  o.f05 = await p.evaluate(() => [...document.querySelectorAll('ul[aria-label="App registrations"] > li')].map((li) => {
    const n = li.querySelector('.line-clamp-2').getBoundingClientRect(); const btn = [...li.querySelectorAll('button')].find((x) => /Extend/.test(x.innerText));
    return { nameRight: Math.round(n.right), extendLeft: btn ? Math.round(btn.getBoundingClientRect().left) : null, nameLines: Math.round(n.height / 19.5) };
  }));
  for (const s of ['reveal', 'values', 'reveal-values', 'reveal-other']) {
    await go(s);
    o['hint-' + s] = await p.evaluate(() => [...document.querySelectorAll('[role="dialog"] p')].map((x) => ({ text: x.innerText.slice(0, 50), h: Math.round(x.getBoundingClientRect().height) })));
    o['title-' + s] = await p.evaluate(() => Math.round(document.querySelector('[role="dialog"] h2, [role="dialog"] [id]')?.getBoundingClientRect().top));
  }
  await go('menu');
  o.menu = await p.evaluate(() => { const m = document.querySelector('[role="menu"]'); const r = m.getBoundingClientRect(); const btn = document.querySelector('[aria-expanded="true"]').getBoundingClientRect();
    return { items: [...m.querySelectorAll('[role="menuitem"]')].map((i) => ({ t: i.innerText, icon: !!i.querySelector('svg'), x: Math.round(i.querySelector('svg')?.getBoundingClientRect().left) })), menuTop: Math.round(r.top), btnBottom: Math.round(btn.bottom), inView: r.right <= innerWidth && r.left >= 0 }; });
  // the notice: gap to the next card and to the title
  await go('open');
  o.noticeGap = await p.evaluate(() => { const n = document.querySelector('[data-testid="app-registrations-notice"]').getBoundingClientRect(); const h1 = document.querySelector('h1').getBoundingClientRect();
    const cards = [...document.querySelectorAll('section, div')].filter((e) => e.getBoundingClientRect().top > n.bottom + 2 && getComputedStyle(e).borderTopWidth === '1px').map((e) => Math.round(e.getBoundingClientRect().top)).sort((a, b) => a - b);
    const btn = [...document.querySelectorAll('[data-testid="app-registrations-notice"] button')][0].getBoundingClientRect();
    return { titleBottom: Math.round(h1.bottom), noticeTop: Math.round(n.top), noticeBottom: Math.round(n.bottom), nextBorderedTop: cards[0], goBtn: [Math.round(btn.width), Math.round(btn.height)] }; });
  // reduced motion: does Go to it still animate?
  await p.emulateMedia({ reducedMotion: 'reduce' }); await go('open');
  await p.click('[data-testid="app-registrations-notice"] >> role=button[name="Go to it"]');
  const t0 = await p.evaluate(() => document.querySelector('.overflow-y-auto').scrollTop); await p.waitForTimeout(60);
  const t1 = await p.evaluate(() => document.querySelector('.overflow-y-auto').scrollTop); await p.waitForTimeout(1200);
  const t2 = await p.evaluate(() => document.querySelector('.overflow-y-auto').scrollTop);
  o.reducedMotion = { t0: Math.round(t0), t60ms: Math.round(t1), end: Math.round(t2) };
  await p.emulateMedia({ reducedMotion: 'no-preference' });
}
fs.writeFileSync('/home/user/Hexis/ux-mock/audit-2026-12-04/recheck-7/measures/geometry.json', JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1)); await b.close();
