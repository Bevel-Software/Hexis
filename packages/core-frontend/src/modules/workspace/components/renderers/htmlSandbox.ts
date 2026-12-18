/**
 * Sandboxing utilities for the HTML renderer.
 *
 * The threat model: agent-authored HTML in the workspace is treated as
 * untrusted. It runs in an iframe with `sandbox="allow-scripts"` (no
 * `allow-same-origin`, no `allow-popups`, no `allow-top-navigation`,
 * no `allow-forms`) and a strict Content-Security-Policy that forbids
 * every request the document itself would make (fetch, XHR, sockets,
 * external scripts, styles, images, fonts, frames, form posts). The one
 * request neither refuses is the frame navigating ITSELF: a script can set
 * `location.href` to any address, with data in the URL, and the browser
 * sends it (CSP has no directive for a frame's own navigation, and the app
 * sets no `frame-src` on its pages). The data channel with the parent is
 * `postMessage`, which the parent validates.
 *
 * This module provides two pieces:
 *
 *   1. `sanitizeAgentHtml` — defense-in-depth pre-processing that strips
 *      external URLs (and dangerous elements like <script src>, <link>,
 *      <iframe>, <object>, <embed>, <base>, <meta>) from the agent's HTML
 *      before it is bundled into the srcdoc. CSP would block these at runtime
 *      anyway, but stripping ahead of time makes the bundled document
 *      smaller, easier to audit, and removes any chance a future CSP
 *      misconfiguration accidentally leaks something through.
 *
 *      An `<a href>` is the one exception, because a link is not a resource
 *      the document loads — it is an address the READER may choose to follow,
 *      and the parent, not the iframe, is what follows it. So a link to
 *      another document of the knowledge base, or to an `http:`, `https:` or
 *      `mailto:` address, keeps its href and reaches the parent through the
 *      nav bridge; see `isKeptLink`. Every other address is still removed.
 *
 *   2. `buildSandboxedHtml` — wraps the sanitized body and the inlined
 *      knowledge-base JS library into a complete HTML document with the
 *      strict CSP and a single inline `<script type="module">` containing
 *      the library code (so `window.bevel.buildGraph()` is callable from
 *      the agent's own scripts).
 */

import { sha256Base64, sha384Base64 } from '@bevel-software/platform-shared';
import { isPageLinkExternalHref, normalizeHref } from '../../../../shared/markdown/hrefs';
// The roots alone, not the spaces module: this file is bundled into the
// frame's builder, which loads without React or the app.
import { SPACE_APP_ROOT } from '../../../../shared/space-app-roots';

/** Where a file's own address in the app starts: the root of each app that holds spaces. */
const APP_ADDRESS_ROOTS = Object.values(SPACE_APP_ROOT);

const DROP_ELEMENTS = new Set([
  'link',
  'iframe',
  'object',
  'embed',
  'base',
  'applet',
  'frame',
  'frameset',
  'meta',
]);

const URL_ATTRIBUTES = [
  'src',
  'href',
  'action',
  'formaction',
  'background',
  'poster',
  'cite',
  'data',
  'srcset',
  'ping',
  'manifest',
  'archive',
  'codebase',
  'longdesc',
  'profile',
  'usemap',
];

/**
 * Decide whether a URL value is allowed to remain on a sanitized element.
 * Keep only fragment links and inline `data:image/*` URLs — every other
 * shape (absolute URL, protocol-relative, scheme-bearing, or plain
 * relative path that the browser would resolve against `about:srcdoc`)
 * is stripped.
 *
 * This governs every URL-bearing attribute EXCEPT an anchor's `href`, which
 * is a destination rather than a resource and has its own rule in
 * {@link isKeptLink}. In particular a `data:image/*` href is NOT a picture
 * the document shows, it is an address a click would try to open, so an
 * anchor does not get this allowance.
 */
function isAllowedUrl(rawUrl: string): boolean {
  const url = rawUrl.trim().toLowerCase();
  if (url === '') return true;
  if (url.startsWith('#')) return true;
  if (url.startsWith('data:image/')) return true;
  return false;
}

/** The scheme of a URL (`https:`), lower-cased, or null when it has none. */
function schemeOf(url: string): string | null {
  const match = /^[a-z][a-z0-9+.-]*:/i.exec(url);
  return match ? match[0].toLowerCase() : null;
}

/**
 * Decide whether an `<a href>` written in the page's markup keeps its address.
 * Three shapes survive:
 *
 *   - another document of the knowledge base — a `.md`, `.html` or `.htm`
 *     path, with an optional `#heading` (`../Reports/Q3.html#totals`);
 *   - a file's own address in the app, as a citation writes it
 *     (`/knowledge/<Space>/<path>`, or the same under `/skills-and-tools`);
 *   - an external `http:`, `https:` or `mailto:` address, per
 *     {@link isPageLinkExternalHref}.
 *
 * Everything else loses its href: any other scheme (`javascript:`, `data:`,
 * `file:`, `vbscript:`, an app's own `x-foo:`), protocol-relative `//host`,
 * and any other relative path — the iframe loads from `about:srcdoc`, where a
 * relative URL resolves to nothing the browser can fetch.
 *
 * A kept link is never followed by the browser: the sandbox forbids
 * navigating the top window, so the nav bridge in `buildSandboxedHtml` cancels
 * the click and hands the address to the parent, which resolves a document
 * against this page's own folder and opens an external address in a new tab
 * (`noopener,noreferrer`). This predicate is one of two gates on that path —
 * the other is `isOpenableExternalHref`, which guards the bridge against the
 * strings a page's SCRIPT can post without any anchor at all.
 *
 * The href is read through {@link normalizeHref}, the same rule the nav bridge
 * and the parent's resolver apply, so the string judged here is the string
 * followed: a padded `'  Board.html  '` is kept AND resolves against the
 * page's folder as `Board.html`, rather than becoming a filename with spaces
 * in it. HTML entities are already decoded by the time we see the value — it
 * comes out of `getAttribute`, past the parser.
 */
function isKeptLink(rawUrl: string): boolean {
  const url = normalizeHref(rawUrl);
  if (url === '') return true; // an anchor with nowhere to go; nothing to strip
  if (url.startsWith('#')) return true; // a section of this same page
  if (url.startsWith('//')) return false; // protocol-relative
  if (schemeOf(url)) return isPageLinkExternalHref(url);
  if (APP_ADDRESS_ROOTS.some((root) => url.startsWith(`${root}/`))) return true;
  return /\.(?:md|html|htm)(?:#|$)/i.test(url);
}

/**
 * Strip dangerous elements and external URL attributes from agent-authored
 * HTML. Returns the cleaned-up `<body>` inner HTML — the bundler wraps it
 * in our own `<html>` / `<head>` shell.
 */
export function sanitizeAgentHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  // Hoist <style> and inline <script> from <head> into the start of <body>.
  // The bundler emits its own <head> (CSP, charset, title), so we serialize
  // only the body's inner HTML at the end. Without this hoist, agent-authored
  // CSS in `<head><style>…</style></head>` — which is where most authors put
  // it — would be silently dropped, producing an unstyled page.
  const headHoist: Element[] = [];
  for (const el of Array.from(doc.head.children)) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'style' || (tag === 'script' && !el.hasAttribute('src'))) {
      headHoist.push(el);
    }
  }
  if (headHoist.length) doc.body.prepend(...headHoist);

  // Drop disallowed elements outright.
  for (const tag of DROP_ELEMENTS) {
    const els = doc.querySelectorAll(tag);
    for (let i = 0; i < els.length; i += 1) els[i].remove();
  }

  // Handle `<script>` tags. External `<script src>` is dropped outright (the
  // CSP would block it anyway, but stripping keeps the bundled doc clean).
  // Inline scripts are converted to `<script type="module">` so they execute
  // in source order *after* the knowledge-base library module — this
  // guarantees `window.bevel.buildGraph()` is defined by the time the agent's
  // code runs. Module scripts also implicitly defer until the document is
  // parsed, so DOM lookups like `document.getElementById('app')` work without
  // an explicit `DOMContentLoaded` wait.
  const scripts = doc.querySelectorAll('script');
  for (let i = 0; i < scripts.length; i += 1) {
    const el = scripts[i];
    if (el.hasAttribute('src')) {
      el.remove();
      continue;
    }
    el.setAttribute('type', 'module');
  }

  // Strip every URL-bearing attribute that points anywhere external. We
  // also strip relative paths because the iframe loads from `about:srcdoc`,
  // where relative URLs resolve to nothing useful — leaving them in just
  // produces broken-image icons and confuses the reader.
  const all = doc.querySelectorAll('*');
  for (let i = 0; i < all.length; i += 1) {
    const el = all[i];
    const isAnchor = el.tagName.toLowerCase() === 'a';
    for (const attr of URL_ATTRIBUTES) {
      if (!el.hasAttribute(attr)) continue;
      const value = el.getAttribute(attr) ?? '';
      // An anchor's `href` is a destination, not a resource, so `isKeptLink`
      // decides it ALONE — not as an exception layered on top of
      // `isAllowedUrl`. It keeps a link to another document of the knowledge
      // base or to an allowed external address (the runtime intercepts the
      // click and routes it through the parent — see the nav-bridge script in
      // `buildSandboxedHtml`), and it is stricter than `isAllowedUrl` about
      // `data:image/*`, which is a picture an `<img>` may show and not an
      // address a reader may be sent to.
      if (isAnchor && attr === 'href') {
        if (!isKeptLink(value)) el.removeAttribute(attr);
        continue;
      }
      if (!isAllowedUrl(value)) el.removeAttribute(attr);
    }
  }

  return doc.body.innerHTML;
}

/**
 * The fixed part of the Content-Security-Policy applied to the iframe
 * document. Pinned in code so the rules cannot drift between renderer and
 * audit. `script-src` is not here: it is computed per document, see
 * {@link scriptPoliciesFor}.
 *
 * - `default-src 'none'`         everything is denied unless explicitly allowed
 * - `style-src  'unsafe-inline'` only inline styles
 * - `img-src    data:`           only data: URIs (no remote pixels), and, where
 *                                the host says so, the addresses a file's
 *                                download links lead to (see `imageSources`)
 * - `font-src   data:`           only data: URIs (no font CDNs)
 * - `connect-src 'none'`         no fetch/XHR/EventSource/WebSocket/sendBeacon
 * - `form-action 'none'`         forms cannot submit anywhere
 * - `base-uri    'none'`         <base> cannot redirect relative URLs
 * - `frame-src   'none'`         no nested iframes
 *
 * `frame-ancestors` is intentionally omitted — browsers ignore it when
 * delivered via `<meta>`, and the parent already chose to embed this iframe
 * by setting its `srcDoc`, so the directive would be redundant anyway.
 */
const CSP_DIRECTIVES = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
];

/**
 * Whether `source` can stand in a policy as a place images load from: an
 * http(s) address of a folder, written the one way an address is written,
 * with nothing a policy would read as a second source or a directive. The
 * trailing slash makes it a path prefix: every link below it matches, and
 * nothing else of that server.
 */
export function isPageImageSource(source: unknown): source is string {
  if (typeof source !== 'string' || /[\s;,'"*]/.test(source) || !source.endsWith('/')) return false;
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  return url.username === '' && url.password === '' && url.search === '' && url.hash === '' && url.href === source;
}

/** `img-src` for a document: `data:` alone, or with the host's `imageSources` beside it. */
function imgSrcFor(imageSources: readonly string[] | undefined): string {
  const bad = imageSources?.find((source) => !isPageImageSource(source));
  if (bad !== undefined) throw new Error('An image source must be an http(s) address of a folder, ending with "/".');
  return ['img-src data:', ...(imageSources ?? [])].join(' ');
}

/**
 * The `script-src` of one document: the hash of every inline script and
 * every inline event handler the document holds, and nothing else.
 *
 * So the code that can run in the frame is the code the frame was built
 * from. A remembered Allow is bound to the page's source (see
 * `pageConsentMemory.ts`); a script the page creates at runtime, from text it
 * read out of another file, matches no hash and the browser refuses it, as it
 * refuses a handler set at runtime (by attribute or through `innerHTML`) and a
 * `javascript:` URL. Text byte-identical to code the document already holds
 * still matches, which runs nothing the source did not already contain.
 *
 * `documentHtml` is the document the frame loads, without the policies' own
 * `<meta>`s (attributes that hold no code). It is read with the browser's
 * own parser, and each script or handler is hashed as the text the browser
 * hashes: a script's text content, a handler attribute's value. `<template>`
 * contents are read too: their scripts are in the source, and run when
 * stamped. The one place this parse differs from the frame's is `<noscript>`:
 * `DOMParser` runs without scripting, so it reads a `<noscript>`'s contents as
 * markup where the frame reads them as text. A script it finds there is text
 * in the frame and runs nothing; a script the frame's parse makes out of that
 * text is one it never listed, and does not run. Either way nothing outside
 * the source runs.
 *
 * Two policies, each listing every piece of code: the first by SHA-256, the
 * second by SHA-384. A browser enforces both, and code runs only where both
 * admit it, which inline code the document holds is. The second is the
 * network boundary: a hash source also admits an EXTERNAL script whose
 * `integrity` names only listed hashes, and the request for it leaves the
 * frame before the response is checked, so a page could put data into the
 * URL of a `<script src integrity>` it creates. Such a script's `integrity`
 * cannot name only SHA-256 hashes, for the first policy, and only SHA-384
 * hashes, for the second, so one of them refuses it before any request is
 * made, as `'unsafe-inline'` did. The empty list is `script-src 'none'`, one
 * policy, which refuses every script.
 *
 * `'unsafe-hashes'` is what lets a hash admit an inline handler; it is added
 * only when the document has one. Never `'unsafe-inline'`, which admits any
 * inline script, and never `'strict-dynamic'`, the usual companion of a hash
 * policy: it lets a trusted script create scripts that run, which is the
 * hole this closes. `eval` and string timers stay refused, as no
 * `'unsafe-eval'` is listed.
 */
function scriptPoliciesFor(documentHtml: string): { sha256: string; sha384: string | null } {
  const doc = new DOMParser().parseFromString(documentHtml, 'text/html');
  const scripts = new Set<string>();
  const handlers = new Set<string>();
  const roots: ParentNode[] = [doc];
  for (let r = 0; r < roots.length; r += 1) {
    for (const el of Array.from(roots[r]!.querySelectorAll('*'))) {
      if (el.localName === 'script') scripts.add(el.textContent ?? '');
      for (const attr of Array.from(el.attributes)) {
        if (attr.name.toLowerCase().startsWith('on')) handlers.add(attr.value);
      }
      if (el instanceof HTMLTemplateElement) roots.push(el.content);
    }
  }
  const code = new Set([...scripts, ...handlers]);
  if (code.size === 0) return { sha256: "script-src 'none'", sha384: null };
  const scriptSrc = (hash: (text: string) => string) =>
    ['script-src', ...(handlers.size > 0 ? ["'unsafe-hashes'"] : []), ...Array.from(code, hash).sort()].join(' ');
  return {
    sha256: scriptSrc((text) => `'sha256-${sha256Base64(text)}'`),
    sha384: scriptSrc((text) => `'sha384-${sha384Base64(text)}'`),
  };
}

/**
 * Names exposed on `window.bevel` inside the iframe. Each name MUST be a
 * top-level identifier in the concatenated source, or the
 * `globalThis.bevel = {...}` literal throws `ReferenceError` and aborts before
 * assignment. Core inlines no library sources, so this is empty — the
 * enterprise build adds `buildGraph` (the KB-graph client's entry point) here
 * alongside its inlined d3/mermaid/graph-client sources.
 */
const BEVEL_GLOBAL_EXPORTS: string[] = [];

/**
 * Strip relative-path `import` statements between concatenated library files.
 * After concatenation every named symbol is in the same module scope, so the
 * imports are redundant — and they would otherwise re-declare bindings that
 * already exist (causing "Identifier already declared" parse errors).
 *
 * Handles both single-line and multi-line forms:
 *   import { Foo } from './bar.js';
 *   import {
 *     Foo,
 *     Bar,
 *   } from './baz.js';
 *   import './side-effect.js';
 *
 * `[^;]*?` is non-greedy and matches across newlines (the negated character
 * class includes `\n`), so the whole statement up to the terminating `;` is
 * consumed even when it spans multiple source lines.
 */
function stripRelativeImports(source: string): string {
  return source.replace(
    /^[ \t]*import\s[^;]*?['"]\.{1,2}\/[^'"\n]+['"][^;]*;?/gm,
    '',
  );
}

/**
 * Encode a string so it is safe to embed inside an HTML `<script>` tag body.
 * The only sequence we have to break is the literal `</script>` (or
 * variants), which would otherwise close the script element early — even
 * when the literal sits inside a JS string.
 *
 * Escaping the slash inside the closing tag preserves the JS source
 * semantics (string contents are unchanged after JS parsing) while
 * preventing the HTML tokenizer from finishing the script element.
 */
function escapeForScriptBody(source: string): string {
  return source.replace(/<\/(script)/gi, '<\\/$1');
}

/**
 * Runtime appended to the iframe's inline module so agent HTML can deep-link
 * into the knowledge graph. The iframe is sandboxed without
 * `allow-top-navigation`, so it can't navigate the host window itself — any
 * attempt throws "Unsafe attempt to initiate navigation … sandboxed …". Instead
 * we hand the target to the parent via `postMessage`; the parent
 * (`HtmlRenderer` / the embed) decides whether and how to navigate.
 *
 * Two entry points:
 *   - `window.bevel.openNode(href)` (and its alias `window.bevel.navigate`) —
 *     for programmatic viewers (e.g. a d3 graph whose node `click` handler
 *     wants to open the underlying node).
 *   - A delegated click listener on `<a href>` — for plain HTML links.
 *
 * A bare fragment (`#totals`) is the one address the bridge keeps to itself,
 * by either route: it scrolls the element with that id into view inside the
 * frame and posts nothing. The browser cannot be left to do it — a `srcdoc`
 * frame resolves `#totals` against the APP's URL, so the default action
 * navigates the frame away and unloads the page. A fragment naming no element
 * does nothing, except `#` and `#top`, which scroll to the top as a browser
 * would. A click whose default a handler of the page already cancelled is
 * left to that handler. The `html-views` section of the agent guide states this rule, and
 * `htmlViewsGuide.test.ts` holds the two together.
 */
const NAV_BRIDGE = `
;(function () {
  // A written href is read the way a browser reads it before the bridge
  // decides anything — the same rule as \`normalizeHref\` in the parent, kept
  // here in ES5 because this source is a string injected into the iframe and
  // cannot import. Without it a padded '  #goal  ' would be posted to the
  // parent instead of scrolled to here.
  function normalize(url) {
    var s = url.replace(/[\\t\\n\\r]/g, '');
    var start = 0;
    var end = s.length;
    while (start < end && s.charCodeAt(start) <= 0x20) start++;
    while (end > start && s.charCodeAt(end - 1) <= 0x20) end--;
    return s.slice(start, end);
  }
  function findTarget(id) {
    if (id === '') return null;
    var el = document.getElementById(id);
    if (el) return el;
    // The standard's fallback is the first <a name="…"> — an anchor, and only
    // an anchor. A form control's name is not a fragment target: a browser
    // leaves '#query' alone when only <input name="query"> carries it.
    var named = document.getElementsByName ? document.getElementsByName(id) : null;
    for (var i = 0; named && i < named.length; i++) {
      if (named[i].tagName && named[i].tagName.toUpperCase() === 'A') return named[i];
    }
    return null;
  }
  // A bare fragment is an in-page jump, scrolled here inside the frame. The
  // target is found as the HTML standard finds it: the fragment as written
  // first, its percent-decoding only when that names nothing.
  function jumpTo(fragment) {
    if (typeof document === 'undefined') return;
    var id = fragment.slice(1);
    var el = findTarget(id);
    if (!el) {
      var decoded = id;
      try {
        decoded = decodeURIComponent(id);
      } catch (err) {
        decoded = id;
      }
      if (decoded !== id) el = findTarget(decoded);
    }
    if (el) {
      el.scrollIntoView();
      return;
    }
    if (id === '' || id.toLowerCase() === 'top') globalThis.scrollTo(0, 0);
  }
  function navigate(target) {
    if (typeof target !== 'string') return;
    var href = normalize(target);
    if (href === '') return;
    if (href.charAt(0) === '#') {
      jumpTo(href);
      return;
    }
    parent.postMessage({ type: 'bevel.navigate', href: target }, '*');
  }
  globalThis.bevel.openNode = navigate;
  globalThis.bevel.navigate = navigate;
  // A link that names this page's own file with a fragment
  // ('Roadmap.html#q3') is posted like any path; the parent recognises the
  // file and hands the fragment back to be scrolled here, as '#q3' is.
  if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('message', function (event) {
    if (event.source !== parent) return;
    var msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.type !== 'bevel.jump' || typeof msg.hash !== 'string') return;
    var hash = normalize(msg.hash);
    if (hash.charAt(0) === '#') jumpTo(hash);
  });
  // A click the reader asked a NEW TAB of — Ctrl, Cmd or Shift held, or the
  // middle button (an 'auxclick'; it never fires 'click') — is what a browser
  // opens a new tab for. The frame cannot: the sandbox has no allow-popups,
  // so left to the browser it opens nothing, or navigates the frame away.
  // The parent is asked instead, for any destination, a fragment of this
  // page included (the parent opens this page at that section).
  function followLink(e) {
    if (e.type === 'auxclick' && e.button !== 1) return;
    var el = e.target;
    var a = el && el.closest ? el.closest('a[href]') : null;
    if (!a) return;
    // A handler of the page's own that already cancelled this click owns
    // it (a toggle, a hash router); the bridge stays out of its way.
    if (e.defaultPrevented) return;
    // Cancelled even when there is nowhere to go: left to the browser, an
    // empty href reloads the frame against the app's URL, as '#…' would.
    e.preventDefault();
    var href = normalize(a.getAttribute('href') || '');
    if (!href) return;
    if (e.button === 1 || e.ctrlKey || e.metaKey || e.shiftKey) {
      parent.postMessage({ type: 'bevel.navigate', href: href, newTab: true }, '*');
      return;
    }
    navigate(href);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('click', followLink);
    document.addEventListener('auxclick', followLink);
  }
})();
`;

/**
 * Runtime that hands an Escape the page did not use to the parent.
 *
 * A key pressed while focus is inside the frame never reaches the app: the
 * frame is its own document, and the sandbox gives the parent no way to
 * listen in. So once a reader has clicked into a page, the app's Escape — a
 * card's close, the file page's way out of full screen — went deaf. The frame
 * posts `bevel.key` instead, and the parent decides what Escape means there
 * (see `ExitFullScreenButton`).
 *
 * Only Escape, and only one the page left alone: an Escape one of the page's
 * handlers cancelled (closing the page's own popup) is the page's. Which
 * handlers run before this one is not the bridge's to choose — a handler the
 * page adds to the window after the bridge ran (a module of its own, a popup
 * that listens only while open) comes after it in the same phase — so the
 * bridge does not decide while the key is still being dispatched. It looks
 * on the next task, once the dispatch is over, every handler of the page's
 * has had its turn and `defaultPrevented` is final.
 */
const KEY_BRIDGE = `
;(function () {
  if (typeof globalThis.addEventListener !== 'function') return;
  globalThis.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    setTimeout(function () {
      if (e.defaultPrevented) return;
      parent.postMessage({ type: 'bevel.key', key: 'Escape' }, '*');
    }, 0);
  });
})();
`;

/**
 * How long a page waits for the app to answer one of its tool calls. Long,
 * because the answer may wait on a person: the first writing call shows a
 * card, and nothing answers until they choose. A chain runs for up to two
 * minutes on its own.
 */
export const TOOL_CALL_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Runtime appended after the nav bridge: `window.bevel.tools`, the viewer's own
 * tools, and `window.bevel.requireTools()`.
 *
 * The frame cannot fetch (`connect-src 'none'`), so a page reaches tools the
 * way it reaches navigation: it posts `bevel.tool.call` `{ requestId, fn, args }`
 * to the parent and awaits `bevel.tool.response` `{ requestId, ok, result |
 * error, code? }`. The parent (an HTML renderer, through `useHtmlToolBridge`)
 * answers each one over the hosted MCP server with the viewer's session —
 * after asking the viewer, on the first call that writes. Nothing about the
 * consent lives in the frame: the card is the app's, drawn outside it, and a
 * page can neither see nor answer it.
 *
 * `uploadFile(file, options)` posts the `File` (or `Blob`) itself, by
 * structured clone, beside the four options it reads (`name`, `branch`,
 * `destination`, `mode`); the parent judges both, runs the agent upload path
 * and posts back only `apply_file_upload`'s answer — the upload token never
 * enters the frame.
 *
 * `tools` exists only where the app can answer it — the hosts that provide
 * `PageToolsContext` (`htmlToolBridge.ts` lists them: the file page, the skill
 * page). Everywhere else (the embed, the change-request and history previews)
 * it is `null`, so a page checks `window.bevel && window.bevel.tools` before
 * every use and renders without tools when it is null. `requireTools()` is how
 * a page that needs them asks: it posts `bevel.tools.require` and resolves with the
 * parent's answer — `true` at once where tools are answered, `false` after the
 * parent's card offered the way to the platform and the viewer chose either.
 *
 * Every response is matched to its request by id, and only from `parent`.
 * The `html-views` section of the agent guide documents the members, and
 * `htmlViewsGuide.test.ts` holds the two together.
 */
/**
 * `toolBridge`: what the document's runtime posts as, and whether it gets the
 * tools. An object carries `documentId`, the identity the app minted for THIS
 * document, which the runtime stamps on every message it posts (tool calls
 * and `requireTools()` alike) — so the app can tell a message queued by a
 * document it has since replaced (the frame's window survives a rebuild in
 * place) from one the current document posts; `tools: false` gives such a
 * document `bevel.tools = null` while it still asks as itself. `true` builds
 * the tools without an identity, for a host that answers one document only;
 * `false` or absent builds neither.
 */
export type ToolBridgeOption = boolean | { documentId: string; tools?: boolean };

function toolBridgeRuntime(option: ToolBridgeOption | undefined): string {
  const withIdentity = typeof option === 'object' && option !== null ? option : null;
  const enabled = option === true || (withIdentity !== null && withIdentity.tools !== false);
  const documentId = withIdentity?.documentId ?? null;
  return `
;(function () {
  var pending = {};
  var seq = 0;
  var documentId = ${JSON.stringify(documentId)};
  function request(type, payload) {
    return new Promise(function (resolve, reject) {
      seq += 1;
      var requestId = 'bevel-tool-' + seq + '-' + Math.random().toString(36).slice(2);
      var timer = setTimeout(function () {
        delete pending[requestId];
        reject(new Error('The app did not answer in time.'));
      }, ${TOOL_CALL_TIMEOUT_MS});
      pending[requestId] = { resolve: resolve, reject: reject, timer: timer };
      var message = { type: type, requestId: requestId };
      if (documentId !== null) message.documentId = documentId;
      for (var key in payload) message[key] = payload[key];
      parent.postMessage(message, '*');
    });
  }
  if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('message', function (event) {
    if (event.source !== parent) return;
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type !== 'bevel.tool.response' && msg.type !== 'bevel.tools.require.response') return;
    var waiting = pending[msg.requestId];
    if (!waiting) return;
    delete pending[msg.requestId];
    clearTimeout(waiting.timer);
    if (msg.ok) {
      waiting.resolve(msg.result);
      return;
    }
    var error = new Error(typeof msg.error === 'string' ? msg.error : 'The tool call failed.');
    if (msg.code) error.code = msg.code;
    waiting.reject(error);
  });
  function call(fn, args) {
    return request('bevel.tool.call', { fn: fn, args: args });
  }
  globalThis.bevel.tools = ${enabled ? `Object.freeze({
    searchTools: function (query) { return call('searchTools', [query === undefined ? '' : query]); },
    toolsInfo: function (names) { return call('toolsInfo', [names]); },
    callTool: function (name, args) { return call('callTool', [name, args === undefined ? {} : args]); },
    callToolChain: function (code) { return call('callToolChain', [code]); },
    uploadFile: function (file, options) {
      var o = options && typeof options === 'object' ? options : {};
      return call('uploadFile', [file, { name: o.name, branch: o.branch, destination: o.destination, mode: o.mode }]);
    }
  })` : 'null'};
  globalThis.bevel.requireTools = function () {
    return request('bevel.tools.require', {}).then(function (answer) { return answer === true; });
  };
})();
`;
}

interface BuildSandboxedHtmlOptions {
  /** Display title (rendered in the iframe doc's <title>). */
  title: string;
  /** knowledge-base JS library files, in dependency order. */
  libModuleSources: string[];
  /**
   * Emit the runtime (library + nav bridge)? The EMAIL viewer passes false:
   * its frame is mounted `sandbox=""`, so a script could never run, and
   * shipping one anyway leaves dead code in a document whose whole claim is
   * that it executes nothing.
   */
  includeRuntime?: boolean;
  /** Sanitized agent HTML, body content only. */
  bodyHtml: string;
  /**
   * Give the page `window.bevel.tools`: only where the parent answers tool
   * calls — the hosts `PageToolsContext` lists in `htmlToolBridge.ts`.
   * Absent or false, the member is `null`; `requireTools()` exists either
   * way.
   */
  toolBridge?: ToolBridgeOption;
  /**
   * The branch the page is viewed on — `window.bevel.branch` inside the frame,
   * so a page that reads its data through the tools and links to what they
   * name does both on the branch it is shown on, rather than on one written
   * into its script. Absent where the host has no branch for the page (the
   * embed, a mail body), where the member is `null`.
   */
  branch?: string;
  /**
   * The addresses the page's images may load from, beside `data:` URLs: what
   * every link of `request_file_download` starts with, as the server says it
   * (its own download address, and the object storage's where that answers
   * files itself). A page shows an image file by asking for such a link and
   * setting it as an `<img>`'s `src`, so the browser loads the file itself.
   * Given only where the page has the tools to ask with; absent, the frame
   * loads no address at all.
   */
  imageSources?: readonly string[];
}

/**
 * Bundle the inlined library + sanitized agent body into a complete HTML
 * document suitable for `<iframe srcDoc>`. The document loads nothing: the
 * library is inlined, the CSP forbids outbound fetches, and the sanitizer
 * has already stripped any external URLs from the body. A script can still
 * navigate the frame itself (see the module header).
 */
export function buildSandboxedHtml(opts: BuildSandboxedHtmlOptions): string {
  const lib = opts.libModuleSources.map(stripRelativeImports).join('\n\n');
  // `branch` is data, not code: serialized as JSON into the literal, so a
  // branch name can hold nothing the script would read as source.
  const exposeGlobals = `\n;globalThis.bevel = { ${BEVEL_GLOBAL_EXPORTS.join(', ')} };\nglobalThis.bevel.branch = ${JSON.stringify(opts.branch ?? null)};\n`;
  const inlineLib = escapeForScriptBody(lib + exposeGlobals + NAV_BRIDGE + KEY_BRIDGE + toolBridgeRuntime(opts.toolBridge));

  // Title and body are content-only — `srcDoc` already isolates them, but we
  // still want to escape the few characters that would terminate the parent
  // attribute or the script element early.
  const safeTitle = opts.title.replace(/[<>&"]/g, (c) => {
    switch (c) {
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '&':
        return '&amp;';
      case '"':
        return '&quot;';
      default:
        return c;
    }
  });

  const head = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
`;
  const rest = `<meta name="referrer" content="no-referrer">
<title>${safeTitle}</title>
</head>
<body>
${opts.includeRuntime === false ? '' : `<script type="module">
${inlineLib}
</script>`}
${opts.bodyHtml}
</body>
</html>`;
  // The policies are computed from the very document returned, less their
  // own <meta>s, so the scripts they admit and the scripts the frame holds
  // cannot disagree. Hash sources are base64 and keyword quotes, nothing that
  // could end the attribute.
  const scriptSrc = scriptPoliciesFor(head + rest);
  const fixed = CSP_DIRECTIVES.map((directive) => (directive === 'img-src data:' ? imgSrcFor(opts.imageSources) : directive));
  const csp = [fixed[0], scriptSrc.sha256, ...fixed.slice(1)].join('; ');
  const second = scriptSrc.sha384 === null ? '' : `<meta http-equiv="Content-Security-Policy" content="${scriptSrc.sha384}">
`;
  return `${head}<meta http-equiv="Content-Security-Policy" content="${csp}">
${second}${rest}`;
}
