// Seventh recheck: copied from the sixth, output path changed.
// Sixth recheck, new: each line of the dialog hints on its own (the hint is now two block lines, which
// check-words.mjs reads as one), with the words on its last line; and where focus sits when each
// secret dialog opens. Writes measures/lines.json. Run with Node where `playwright` resolves.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/recheck-7';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?s=';
const b = await chromium.launch();
const out = {};
for (const w of [1440, 700, 375]) {
  const p = await (await b.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 1 })).newPage();
  const o = (out[w] = {});
  for (const s of ['reveal', 'reveal-values', 'reveal-other', 'values']) {
    await p.goto(BASE + s); await p.waitForSelector('[role="dialog"]'); await p.waitForTimeout(600);
    o[s] = await p.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"]');
      const lines = (el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const words = []; let n;
        while ((n = walker.nextNode())) {
          const re = /\S+/g; let m;
          while ((m = re.exec(n.textContent))) {
            const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
            const rr = r.getClientRects()[0]; if (rr) words.push({ w: m[0], top: Math.round(rr.top) });
          }
        }
        const tops = [...new Set(words.map((x) => x.top))].sort((a, b) => a - b);
        return { text: el.innerText, lines: tops.length, lastLine: words.filter((x) => x.top === tops[tops.length - 1]).map((x) => x.w).join(' ') };
      };
      // every block of help text: the hint's own lines (spans), other paragraphs, and the closed row's summary
      const blocks = [...dlg.querySelectorAll('p > span.block, p:not(:has(span.block)), summary, button[aria-expanded]')]
        .filter((e) => e.innerText.trim() && !/^(Done|Copy)/.test(e.innerText.trim()));
      const a = document.activeElement;
      return { blocks: blocks.map(lines), focus: a ? (a.getAttribute('aria-label') || a.innerText || a.tagName).trim().slice(0, 40) : null };
    });
  }
  await p.close();
}
await b.close();
fs.writeFileSync(`${OUT}/measures/lines.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
