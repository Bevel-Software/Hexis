// Second recheck of the shorter page (the first recheck's plan, with the Knowledge row's save states added). Writes plan.json (every state at 1440, 700, 375 by 900)
// and plan-phone.json (the closed page and three open states at 375 by 812).
// Run: node make-plan.mjs, then node <audit-tools>/capture.mjs plan.json
import fs from 'node:fs';
const APPS = '[data-testid="app-registrations-row"]';
const SHELL = '.mock-shell';
const OPENROW = 'section.mock-row[data-open]';
const ready = [{ waitFor: 'section.mock-row >> nth=5' }, { wait: 500 }];
const rowRects = {
  shell: SHELL,
  title: 'h1',
  rowKb: 'section.mock-row >> nth=0',
  rowSso: 'section.mock-row >> nth=1',
  rowAudit: 'section.mock-row >> nth=2',
  rowMarket: 'section.mock-row >> nth=3',
  rowTold: 'section.mock-row >> nth=4',
  rowApps: APPS,
  headApps: `${APPS} > .mock-head`,
  statusApps: `${APPS} > .mock-head .mock-status`,
  statusMarket: 'section.mock-row >> nth=3 >> .mock-status',
  statusTold: 'section.mock-row >> nth=4 >> .mock-status',
  statusSso: 'section.mock-row >> nth=1 >> .mock-status',
  statusAudit: 'section.mock-row >> nth=2 >> .mock-status',
  openRow: OPENROW,
  openHead: `${OPENROW} > .mock-head`,
  save: `${OPENROW} .mock-save button`,
  saveHolder: `${OPENROW} > .mock-save`,
  dialog: '[role="dialog"]',
  list: 'ul[aria-label="App registrations"]',
  extend: 'role=button[name="Extend 1 year"]',
  register: 'role=button[name="Register app"]',
  menu: '[role="menu"]',
};
const st = (name, q, area, extra = {}) => ({ name, goto: `/mock-app-reg.html?${q}`, settle: 900, steps: ready, area, rects: rowRects, ...extra });
const closed = [
  st('closed', 's=open', SHELL),
  st('closed-soon', 's=extended', SHELL),
  st('closed-ok', 's=ok', SHELL),
  st('closed-error', 's=error', SHELL),
  st('closed-fresh', 'd=fresh&s=empty', SHELL),
  st('closed-unverified', 'd=unverified&s=ok', SHELL),
  st('closed-unsaved', 's=ok&u=audit', SHELL),
  st('closed-long', 's=long', SHELL),
];
const existing = [
  st('kb', 's=ok&o=kb', OPENROW),
  st('kb-tall', 's=ok&o=kb', OPENROW, { tall: true }),
  st('kb-unsaved', 's=ok&o=kb&u=kb', OPENROW),
  st('kb-unsaved-tall', 's=ok&o=kb&u=kb', OPENROW, { tall: true }),
  st('kb-saving', 's=ok&o=kb&u=kb&save=saving', OPENROW),
  st('kb-saved', 's=ok&o=kb&u=kb&save=saved', OPENROW),
  st('kb-saved-restart', 's=ok&o=kb&u=kb&save=restart', OPENROW),
  st('kb-save-failed', 's=ok&o=kb&u=kb&save=failed', OPENROW),
  st('sso', 's=ok&o=sso', OPENROW),
  st('sso-tall', 's=ok&o=sso', OPENROW, { tall: true }),
  st('sso-unverified', 'd=unverified&s=ok&o=sso', OPENROW),
  st('audit', 's=ok&o=audit', OPENROW),
  st('audit-unsaved', 's=ok&o=audit&u=audit', OPENROW),
  st('audit-saving', 's=ok&o=audit&u=audit&save=saving', OPENROW),
  st('audit-saved', 's=ok&o=audit&u=audit&save=saved', OPENROW),
  st('audit-save-failed', 's=ok&o=audit&u=audit&save=failed', OPENROW),
  st('marketplace', 's=ok&o=marketplace', OPENROW),
  st('told', 's=ok&o=told', OPENROW),
  st('fresh-sso', 'd=fresh&s=empty&o=sso', OPENROW),
  st('fresh-audit', 'd=fresh&s=empty&o=audit', OPENROW),
  st('fresh-told', 'd=fresh&s=empty&o=told', OPENROW),
  st('fresh-marketplace', 'd=fresh&s=empty&o=marketplace', OPENROW),
  st('hash-marketplace', 's=ok#marketplace', OPENROW),
  st('hash-apps', 's=open#app-registrations', OPENROW),
];
const apps = ['open', 'ok', 'long', 'empty', 'error', 'menu', 'extending', 'extend-failed', 'extended', 'register-form', 'other', 'registering', 'register-failed', 'reveal', 'reveal-values', 'registered', 'confirm-secret', 'reveal-other', 'values', 'confirm-remove']
  .map((s) => st(`apps-${s}`, `s=${s}&o=apps`, APPS));
apps.push(st('apps-fresh-empty', 'd=fresh&s=empty&o=apps', APPS));
const today = [
  { name: 'today', goto: '/mock-app-reg.html?s=today', settle: 900, steps: [{ waitFor: 'text=What agents are told' }, { wait: 500 }], area: '.overflow-y-auto section', rects: { title: 'h1', save: 'role=button[name="Save and continue"]' } },
  { name: 'today-tall', goto: '/mock-app-reg.html?s=today', settle: 900, steps: [{ waitFor: 'text=What agents are told' }, { wait: 500 }], area: '.overflow-y-auto section', tall: true, rects: { title: 'h1', save: 'role=button[name="Save and continue"]' } },
];
const base = { baseUrl: 'http://127.0.0.1:5181', out: '.', height: 900, scale: 1, timeout: 8000 };
fs.writeFileSync('plan.json', JSON.stringify({ ...base, widths: [1440, 700, 375], area: SHELL, states: [...closed, ...existing, ...apps, ...today] }, null, 1));
const phone = closed.map((s) => ({ ...s, name: `${s.name}-h812` }));
phone.push(st('apps-open-h812', 's=open&o=apps', APPS), st('apps-long-h812', 's=long&o=apps', APPS), st('kb-unsaved-h812', 's=ok&o=kb&u=kb', OPENROW), st('sso-h812', 's=ok&o=sso', OPENROW), st('audit-unsaved-h812', 's=ok&o=audit&u=audit', OPENROW), st('audit-save-failed-h812', 's=ok&o=audit&u=audit&save=failed', OPENROW), st('kb-saved-h812', 's=ok&o=kb&u=kb&save=saved', OPENROW), st('kb-saved-restart-h812', 's=ok&o=kb&u=kb&save=restart', OPENROW), st('kb-save-failed-h812', 's=ok&o=kb&u=kb&save=failed', OPENROW), st('audit-saved-h812', 's=ok&o=audit&u=audit&save=saved', OPENROW), st('apps-menu-h812', 's=menu&o=apps', APPS), st('apps-extend-failed-h812', 's=extend-failed&o=apps', APPS));
fs.writeFileSync('plan-phone.json', JSON.stringify({ ...base, height: 812, widths: [375], area: SHELL, states: phone }, null, 1));
console.log('states', closed.length + existing.length + apps.length + today.length, 'phone', phone.length);
