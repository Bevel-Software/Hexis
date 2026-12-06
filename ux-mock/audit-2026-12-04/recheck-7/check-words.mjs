// Seventh recheck: copied from the sixth (output path changed; the closed row after New secret is found by its new words).
// Copied from the fifth recheck for the sixth (output path changed). Fifth recheck: the add form's labels, the last line of wrapped dialog lines, and text scans.
// Writes measures/words.json. Run with Node where `playwright` resolves.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/recheck-7';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?s=';
const STATES = ['open', 'other', 'long', 'menu', 'extending', 'extend-failed', 'extended', 'confirm-secret', 'confirm-remove',
  'values', 'registering', 'register-failed', 'reveal', 'reveal-values', 'reveal-other', 'registered', 'empty', 'error'];
const b = await chromium.launch();
const out = {};
for (const w of [1440, 700, 375]) {
  const p = await (await b.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 1 })).newPage();
  const go = async (s) => { await p.goto(BASE + s); await p.waitForSelector('text=What agents are told'); await p.waitForTimeout(500); };
  const o = (out[w] = {});
  // 1. The add form: group label, field labels, fields, Register
  await go('other');
  o.form = await p.evaluate(() => {
    const sec = document.querySelector('[data-testid="app-registrations-row"]');
    const box = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
    const style = (e) => { const c = getComputedStyle(e); return `${c.fontSize} ${c.fontWeight} ${c.color}`; };
    const group = [...sec.querySelectorAll('div')].find((d) => d.innerText.trim() === 'New registration' && d.children.length === 0);
    const labels = [...sec.querySelectorAll('label')].map((l) => {
      const span = l.querySelector('span'); const input = l.querySelector('input');
      return { text: span.innerText, span: box(span), spanStyle: style(span), input: box(input), value: input.value, placeholder: input.placeholder };
    });
    const reg = [...sec.querySelectorAll('button')].find((x) => /Regist/.test(x.innerText));
    const list = sec.querySelector('ul');
    return { group: group ? { box: box(group), style: style(group) } : null, labels, register: box(reg), listBottom: list ? Math.round(list.getBoundingClientRect().bottom) : null };
  });
  // 2. Wrapped dialog lines: how many lines, and the words on the last one
  const lastLine = (sel, match) => p.evaluate(([sel, match]) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.innerText.includes(match));
    if (!el) return null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const words = [];
    let n; while ((n = walker.nextNode())) {
      const re = /\S+/g; let m;
      while ((m = re.exec(n.textContent))) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const rr = r.getClientRects()[0]; if (rr) words.push({ w: m[0], top: Math.round(rr.top) }); }
    }
    const tops = [...new Set(words.map((x) => x.top))].sort((a, b) => a - b);
    return { lines: tops.length, lastLine: words.filter((x) => x.top === tops[tops.length - 1]).map((x) => x.w).join(' '), text: el.innerText };
  }, [sel, match]);
  await go('values');
  o.valuesSecretLine = await lastLine('[role="dialog"] p', 'Lost it?');
  o.valuesHint = await lastLine('[role="dialog"] p', 'Same field names');
  for (const s of ['reveal', 'reveal-other']) {
    await go(s);
    o[`${s}-hint`] = await lastLine('[role="dialog"] p', 'Lost it?');
    o[`${s}-summary`] = await lastLine('[role="dialog"] summary, [role="dialog"] button', s === 'reveal-other' ? 'Not changed' : 'Paste these too');
  }
  // 3. Text scans across every state: dashes, "·", "portal"
  if (w === 1440) {
    o.scan = {};
    for (const s of STATES) {
      await go(s);
      o.scan[s] = await p.evaluate(() => {
        const sec = document.querySelector('[data-testid="app-registrations-row"]');
        const dlg = document.querySelector('[role="dialog"]');
        const note = document.querySelector('[data-testid="app-registrations-notice"]');
        const t = [sec?.innerText, dlg?.innerText, note?.innerText].filter(Boolean).join('\n');
        return { dash: /[–—]/.test(t), dot: /·/.test(t), portal: (t.match(/portal/gi) || []).length, address: (t.match(/dev\.teams\.microsoft\.com/g) || []).length, links: dlg ? dlg.querySelectorAll('a').length : null, dialog: dlg ? dlg.innerText.slice(0, 400) : null };
      });
    }
  }
}
await b.close();
fs.writeFileSync(`${OUT}/measures/words.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
