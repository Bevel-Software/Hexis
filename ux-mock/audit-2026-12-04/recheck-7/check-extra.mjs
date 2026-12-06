// Seventh recheck, new: the closed row after New secret opened by a click (a state the reader can reach),
// the redirect field typed into and read back, and Tab order inside the dialog after New secret.
// Writes measures/extra.json and two screenshots. Run with Node where `playwright` resolves.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/noop.js');
const { chromium } = require('playwright');
const OUT = '/home/user/Hexis/ux-mock/audit-2026-12-04/recheck-7';
const BASE = 'http://127.0.0.1:5181/mock-app-reg.html?s=';
const b = await chromium.launch();
const out = {};
for (const w of [1440, 375]) {
  const p = await (await b.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 1 })).newPage();
  const o = (out[w] = {});
  await p.goto(BASE + 'reveal-other'); await p.waitForSelector('[role="dialog"]'); await p.waitForTimeout(600);
  // Tab order inside the dialog
  const trail = [];
  for (let i = 0; i < 4; i++) { await p.keyboard.press('Tab'); trail.push(await p.evaluate(() => { const a = document.activeElement; return (a.getAttribute('aria-label') || a.innerText || a.tagName).trim().slice(0, 60) + (a.closest('[role="dialog"]') ? '' : ' (outside)'); })); }
  o.tabTrail = trail;
  await p.goto(BASE + 'reveal-other'); await p.waitForSelector('[role="dialog"]'); await p.waitForTimeout(600);
  const summary = p.locator('[role="dialog"]').getByText('Not changed:', { exact: false }).first();
  await summary.click(); await p.waitForTimeout(500);
  o.opened = await p.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    const copies = [...d.querySelectorAll('button')].filter((x) => /^Copy/.test(x.getAttribute('aria-label') || '')).map((x) => x.getAttribute('aria-label'));
    const r = d.getBoundingClientRect();
    return { copies, dialog: [Math.round(r.y), Math.round(r.height)], innerHeight, text: d.innerText.slice(0, 700) };
  });
  await p.screenshot({ path: `${OUT}/screenshots/x-reveal-other-opened-${w}.png` });
  // The add form: type into both fields, then click away, read back
  await p.goto(BASE + 'open'); await p.waitForSelector('text=What agents are told'); await p.waitForTimeout(500);
  await p.fill('role=textbox[name="Name"s]', 'Helpdesk assistant (EU)');
  await p.fill('role=textbox[name="Redirect URL, not needed for Copilot"s]', 'https://helpdesk.acme.com/callback');
  await p.mouse.click(5, 5); await p.waitForTimeout(300);
  o.typed = await p.evaluate(() => [...document.querySelectorAll('[data-testid="app-registrations-row"] label')].map((l) => ({ label: l.querySelector('span').innerText, value: l.querySelector('input').value })));
  o.registerEnabled = !(await p.locator('role=button[name="Register"]').isDisabled());
  await p.close();
}
await b.close();
fs.writeFileSync(`${OUT}/measures/extra.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
