import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../../shared/components';
import { useAppRegistry } from '../../../core/registry';
import { hasDrafts } from '../../spaces';
import {
  CanDownloadContext,
  FILE_PAGE_QUERY,
  isViewOnlyFile,
  pickFileRenderer,
  RendererSurfaceContext,
  RendererWorkspaceContext,
  type RendererSurface,
} from '../../workspace';
import {
  cancelEmbed,
  embedRawUrl,
  EmbedApiError,
  heartbeatEmbed,
  loadEmbed,
  lockEmbed,
  proposeEmbed,
  saveEmbed,
  type EmbedFileView,
} from '../services/embed.api';
import { EMBED_EXPIRED, EMBED_HEIGHT_MESSAGE, embedAppPath, hostOrigin, openThroughHost } from '../embed-host';
import {
  embedApiBase,
  embedBaseUrl,
  embedCanRenew,
  embedSizing,
  embedToken,
  onEmbedTokenRenewed,
  renewEmbedToken,
  withEmbedToken,
} from '../embed-config';

/** How often a held lock is kept alive while somebody is editing. */
const HEARTBEAT_MS = 30_000;

/** Said when a save arrives while the lock is being taken again after a hidden tab. */
const REACQUIRING = 'Taking the edit lock again after the tab was hidden — try saving in a moment.';

/** Said when a heartbeat finds the viewer's write access withdrawn mid-edit. */
const WRITE_WITHDRAWN =
  'You can no longer edit this page directly. Your changes are still here — send them as a proposal instead.';

/** The same, where nothing can be proposed (`hasDrafts`). */
const WRITE_WITHDRAWN_NO_DRAFTS =
  "You can no longer edit this page, so these changes can't be saved. Copy anything you want to keep before you discard them.";

/** Said when a heartbeat finds the viewer's READ access withdrawn too. */
const READ_WITHDRAWN =
  "You no longer have access to this page, so these changes can't be saved or proposed. " +
  'Copy anything you want to keep before you discard them.';

/**
 * A call refused for its token AFTER the renewal `withEmbedToken` tries —
 * or where there was nothing to renew with (the SPA page). The view has
 * expired.
 */
function refusedForToken(err: unknown): boolean {
  return err instanceof EmbedApiError && err.status === 401;
}

function lockLostMessage(holder: string): string {
  return `${holder} started editing this page while it was in the background — your draft can't be saved over theirs.`;
}

/**
 * An app path as an absolute URL on the deployment, so a host can open it
 * cross-site — the deployment's address, not this document's, which inside a
 * chat host's sandbox is the sandbox's own.
 */
function absolute(pathOrUrl: string): string {
  return /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${embedBaseUrl()}${pathOrUrl}`;
}

/**
 * The account-linking address with the token this view holds. The load's
 * gated answer names the link page without a token, so that it is the same
 * for every page the viewer may not see; the token is added here.
 */
function linkAddress(linkUrl: string, token: string): string {
  const url = new URL(absolute(linkUrl), window.location.href);
  url.searchParams.set('token', token);
  return url.toString();
}

/**
 * ONE knowledge-base page, rendered inside somebody else's frame — an MCP
 * App's sandbox in a chat, an Atlassian issue panel.
 *
 * What it renders is the APP'S OWN renderer for the file's type: markdown
 * through the markdown renderer, an HTML page through the sandboxed HTML one,
 * a document, a workbook, a deck, an image, each through the viewer the file
 * page uses. Not a second rendering path — a second one would have to be kept
 * in step with the app's, and would be the one that is wrong. What makes that
 * possible without the app around it is the renderer SURFACE (see
 * `rendererSurface.ts`): the renderers ask their surroundings where bytes come
 * from and what a link click does, and here both answers are the embed's.
 *
 * Who the reader is comes from the token and only the token. A viewer who may
 * write the file on the default branch gets Edit, under the platform's file
 * lock, writing to the default branch exactly as the file page does. A viewer
 * who may not gets Propose changes, which lands a change request authored by
 * them. Neither of them is ever shown a "no access" notice where a control
 * should be: there is always something they can do.
 */
/**
 * A workspace path, as every renderer hands the surface one, in the form the
 * embed's raw route reads: omitted for the embedded file itself, and
 * `/<repo-relative>` for any other file — the leading slash is what makes the
 * server take it from the repository root rather than beside the page. Sending
 * the workspace path as written made the server look for
 * `<page folder>/<kbDir>/<page folder>/shot.png`, and every picture 404'd.
 *
 * A path outside the knowledge-base folder has no file in the repository; it
 * goes as `/..`, which the server refuses as outside the knowledge base.
 */
function embedRawPath(
  path: string,
  view: EmbedFileView,
): string | undefined {
  if (view.canRead && path === view.workspacePath) return undefined;
  const prefix = `${view.kbDirName}/`;
  return path.startsWith(prefix) ? `/${path.slice(prefix.length)}` : '/..';
}

export function EmbedView() {
  // Handed over by the MCP App view that mounted this, or read from the
  // page URL on the SPA's `/embed` route — see `embed-config`. Every call
  // reads it afresh through `withEmbedToken`, which renews it once when a
  // call is refused for it (the chat view; the SPA page has no way to); the
  // copy here is for the byte addresses a renderer holds, and follows a
  // renewal.
  const [token, setToken] = useState(embedToken);
  useEffect(() => onEmbedTokenRenewed(() => setToken(embedToken())), []);
  const registry = useAppRegistry();
  const graphSource = registry.kbGraphSource;
  const [view, setView] = useState<EmbedFileView | null>(null);
  /**
   * An expired/absent/rejected token that could not be renewed — the one
   * state that shows no content. A draft that was open stays on screen
   * above the sentence, so nothing typed is lost.
   */
  const [expired, setExpired] = useState(!token);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<'read' | 'write'>('read');
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [sent, setSent] = useState<{ url?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [awaitingLink, setAwaitingLink] = useState(false);
  /** Who took the lock while this frame was hidden — null while we hold it. */
  const [lockLost, setLockLost] = useState<string | null>(null);
  /** The frame is hidden: the lock was let go, and the heartbeat has nothing to keep alive. */
  const [hidden, setHidden] = useState(false);
  /** Back from hidden, the lock is being taken again: Save waits for the answer. */
  const [reacquiring, setReacquiring] = useState(false);
  // Read access withdrawn mid-edit. The editor stays open on the draft so
  // nothing typed vanishes, but nothing can be sent from it.
  const [accessLost, setAccessLost] = useState(false);

  // A picture is bytes under the token too, but the browser fetches it
  // itself (`<img src>`), so its refusal never reaches `withEmbedToken`. A
  // picture that fails to load is asked once more with `fetch` to learn why,
  // and when the token was the reason, it is renewed — the addresses follow
  // the renewal above, so the picture loads again under the fresh one. One
  // renewal per token a picture was refused with: a picture refused under a
  // token a picture already renewed to is left broken, never a loop. When no
  // fresh token can be had, the token is dead and the view is expired, as
  // for any other refused call. The SPA page cannot renew and so does not
  // ask: a picture refused there stays broken, as it always has.
  const contentRef = useRef<HTMLDivElement | null>(null);
  const imageRenewedTo = useRef<string | null>(null);
  // A layout effect, so the listener is in place in the same commit that
  // puts the pictures in the DOM: a cached picture can fail before a passive
  // effect would have run, and an error that fires into no listener is a
  // refusal nobody learns of.
  useLayoutEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    const onError = (event: Event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement) || !embedCanRenew()) return;
      const src = img.currentSrc || img.src;
      // The browser reports the address absolute; the API base may be relative.
      const raw = new URL(`${embedApiBase()}/api/embed/raw`, window.location.href).href;
      if (!src.startsWith(`${raw}?`)) return;
      const sent = new URL(src).searchParams.get('token');
      // Under a token already replaced: the fresh address is on its way.
      if (!sent || sent !== embedToken() || sent === imageRenewedTo.current) return;
      void fetch(src, { credentials: 'omit' })
        .then(async (res) => {
          if (res.status !== 401 || sent !== embedToken()) return;
          const renewed = await renewEmbedToken();
          imageRenewedTo.current = renewed;
          if (!renewed && sent === embedToken()) setExpired(true);
        })
        .catch(() => undefined);
    };
    // `error` does not bubble; an ancestor hears it on the way down.
    root.addEventListener('error', onError, true);
    return () => root.removeEventListener('error', onError, true);
  });

  const reload = useCallback(() => {
    if (!embedToken()) {
      setExpired(true);
      return;
    }
    setNotice(null);
    withEmbedToken(loadEmbed)
      .then((next) => {
        setView(next);
        setExpired(false);
        setLoadError(null);
        setMode('read');
        setLockLost(null);
        setAccessLost(false);
        setSent(null);
        if (next.linked) setAwaitingLink(false);
      })
      .catch((err: unknown) => {
        // 401 is the token: absent, malformed, or past its life, and not
        // renewed. That is the expired view — a plain sentence and NO
        // content, ever (a draft the reader typed is theirs, not content).
        if (refusedForToken(err)) {
          setExpired(true);
          setView(null);
          return;
        }
        setLoadError(err instanceof Error ? err.message : 'This page could not be loaded.');
      });
  }, []);

  useEffect(() => reload(), [reload]);

  // The heading the agent named opens the view there: the renderer's deep
  // link reads the location's hash, and the embed's own address carries
  // none — so the heading is put there, once, before that effect runs.
  const location = useLocation();
  const navigate = useNavigate();
  const heading = view?.canRead ? view.heading : undefined;
  useEffect(() => {
    if (!heading || location.hash) return;
    navigate({ search: location.search, hash: `#${encodeURIComponent(heading)}` }, { replace: true });
  }, [heading, location.hash, location.search, navigate]);

  // Keep the held lock alive while somebody is editing. Not while proposing:
  // a proposal takes no lock, because nothing it does touches the default
  // branch.
  //
  // A heartbeat refused with 403 means access was withdrawn mid-edit. The page
  // is read again to learn how much: with read access left it now offers a
  // proposal, not a save; with none, the view is NOT swapped for the
  // no-access screen — the editor keeps the draft on screen, nothing can be
  // sent, and the reader is told why. Either way the edits are not lost. Any
  // other failure is left to the lock's TTL and to Save, which refuses with
  // its own reason.
  //
  // An expired view holds nothing either: its token was refused even after a
  // renewal, so a heartbeat would only ask the host for another every beat —
  // the loop one renewal per refused call rules out. The draft stays on
  // screen; the lock is left to its TTL.
  const holdsLock = mode === 'write' && (view?.canWrite ?? false) && !accessLost && !expired;
  useEffect(() => {
    // Nothing to keep alive while the frame is hidden: the lock was let go on
    // the way out, and a heartbeat now would only renew somebody else's.
    if (!holdsLock || hidden) return;
    const id = window.setInterval(() => {
      withEmbedToken(heartbeatEmbed).catch((err: unknown) => {
        if (refusedForToken(err)) {
          setExpired(true);
          return;
        }
        if (!(err instanceof EmbedApiError && err.status === 403)) return;
        // The edit lock goes NOW, whichever access went: nothing from this
        // editor can be saved any more, and holding it would block every
        // other writer until the TTL. Releasing needs no access — the
        // server lets go only of a lock this identity holds.
        withEmbedToken(cancelEmbed).catch(() => undefined);
        withEmbedToken(loadEmbed)
          .then((next) => {
            if (!next.linked || !next.canRead) {
              setAccessLost(true);
              setNotice(READ_WITHDRAWN);
              return;
            }
            setNotice(hasDrafts(next.branch) ? WRITE_WITHDRAWN : WRITE_WITHDRAWN_NO_DRAFTS);
            setView(next);
          })
          .catch((loadErr: unknown) => {
            if (refusedForToken(loadErr)) {
              setExpired(true);
              return;
            }
            setNotice(loadErr instanceof Error ? loadErr.message : 'Your access to this page changed.');
          });
      });
    }, HEARTBEAT_MS);
    return () => window.clearInterval(id);
  }, [holdsLock, hidden]);

  // Best-effort lock release when the frame is hidden or closed mid-edit. The
  // server's lock TTL plus the heartbeat above is the real backstop — a
  // cross-origin iframe cannot promise an unload signal fires.
  //
  // Hidden is not closed: a reader who switches tabs comes back to the same
  // open editor. So on the way back the lock is TAKEN AGAIN before Save can
  // mean anything — and if somebody else took it meanwhile, the reader is
  // told so and Save is refused (the server refuses it too: it saves only
  // under a lock this reader holds).
  // Kept in step in the same commit that changes it: a passive effect runs
  // after the screen already shows the change, and a tab coming back in
  // that gap would take the lock again for a view that has just expired.
  const holdsLockRef = useRef(holdsLock);
  useLayoutEffect(() => {
    holdsLockRef.current = holdsLock;
  }, [holdsLock]);
  useEffect(() => {
    // Not renewed: a page going away has no time to wait for a host, and the
    // lock's TTL is the backstop when the token has run out.
    const release = () => {
      if (holdsLockRef.current) cancelEmbed(embedToken()).catch(() => undefined);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        setHidden(true);
        release();
        return;
      }
      setHidden(false);
      if (!holdsLockRef.current) return;
      // Until the lock is held again, Save is refused here rather than by
      // the server: the editor is on screen, but the claim behind it is not.
      setReacquiring(true);
      withEmbedToken(lockEmbed)
        .then((result) => {
          setLockLost(result.acquired ? null : (result.holderName ?? 'Someone else'));
        })
        .catch((err: unknown) => {
          if (refusedForToken(err)) setExpired(true);
          else setLockLost('Someone else');
        })
        .finally(() => setReacquiring(false));
    };
    window.addEventListener('pagehide', release);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', release);
      document.removeEventListener('visibilitychange', onVisibility);
      // Taken down mid-edit — a chat view replaced by another mount, a
      // route left — the lock goes with it, rather than shutting the file
      // to other writers until the TTL. Nothing the page did fires for a
      // React unmount, so this is where it has to happen.
      release();
    };
  }, []);

  // The content's height, reported to the host whenever it changes, so a
  // host that sizes its frame to the content (the Atlassian issue panel)
  // can follow instead of showing a gap or an inner scrollbar. The app's
  // global CSS pins html, body and #root to 100% height for the three-pane
  // shell; inside a fixed-height frame that is exactly the gap, so the
  // embed relaxes them to natural height for as long as it is mounted.
  // Only for a host that asked to size its frame to the content
  // (`sizing=content`, which the connector's mint puts on the address): a
  // host with a fixed reading pane — the MCP App's — keeps its pane as it
  // is, and the view scrolls inside it as it always did. Nothing is posted
  // when the page is not framed either: there is nobody to tell.
  const fitContent = useMemo(() => embedSizing() === 'content', []);
  const reportHeight = useCallback(() => {
    if (!fitContent || window.parent === window) return;
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    window.parent.postMessage({ type: EMBED_HEIGHT_MESSAGE, height }, hostOrigin() ?? '*');
  }, [fitContent]);
  useEffect(() => {
    if (!fitContent || window.parent === window) return;
    const targets = [document.documentElement, document.body, document.getElementById('root')].filter(
      (el): el is HTMLElement => el !== null,
    );
    const prev = targets.map((el) => ({ el, height: el.style.height, overflow: el.style.overflow }));
    for (const el of targets) {
      el.style.height = 'auto';
      el.style.overflow = 'visible';
    }
    reportHeight();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reportHeight) : null;
    observer?.observe(document.body);
    return () => {
      observer?.disconnect();
      for (const { el, height, overflow } of prev) {
        el.style.height = height;
        el.style.overflow = overflow;
      }
    };
  }, [fitContent, reportHeight]);
  // The height again whenever what is on screen changes — the page arriving,
  // the editor opening or closing, a notice, an expiry or a load failure, the
  // link prompt, a button going busy — so the first real height never
  // depends on a `ResizeObserver` the host's runtime may not have. Here, with
  // the other hooks: the view returns early below for a page not yet loaded.
  useEffect(() => {
    reportHeight();
  }, [reportHeight, view, mode, notice, sent, lockLost, expired, loadError, awaitingLink, busy]);

  /**
   * The surface the app's renderers are mounted on. Rebuilt when the page
   * changes and when the token is renewed, and at no other time: the
   * renderers take it as a context, and a fresh object per render would
   * re-run every read effect that depends on it. A renewal has to rebuild
   * it, because the byte addresses it hands out carry the token, and a
   * picture refused under the old one loads again only through a fresh
   * address.
   */
  const surface = useMemo<RendererSurface | null>(() => {
    if (!view) return null;
    const open = (href: string, basePath: string) =>
      openThroughHost(href, basePath, { kbDirName: view.kbDirName, branch: view.branch });
    return {
      kbDirName: view.kbDirName,
      openLink: open,
      // A path from a tree, verbatim — never through the link grammar, which
      // would read a `#` in a file name as an anchor.
      // All three by branch and path: the embed cannot name a space (see `embedAppPath`).
      openWorkspacePath: (path) => openThroughHost(absolute(embedAppPath(view.branch, path)), '', null),
      openFilePage: (path) => openThroughHost(absolute(`${embedAppPath(view.branch, path)}?${FILE_PAGE_QUERY}`), '', null),
      // A node id is handed to the host as an address of the app: resolving
      // it needs the reader's session, which only the app has. The app reads
      // this form and goes on to the node's id address (see `embedAppPath`).
      openNodeId: (idOrLink) => {
        const [id = '', ...heading] = idOrLink.split('#');
        const hash = heading.length > 0 ? `#${heading.join('#')}` : '';
        openThroughHost(absolute(`${embedAppPath(view.branch, id)}${hash}`), '', null);
      },
      // The page's address without the heading the view opened at: a heading
      // link appends its own fragment, and two fragments is no address.
      canonicalUrlFor: () => absolute(view.appUrl).split('#', 1)[0],
      rawUrl: (path, options) => embedRawUrl(token, embedRawPath(path, view), options),
      // Bytes a renderer fetches itself are renewed like every other call:
      // a 401 is retried once with a fresh token, and one that stays refused
      // is the expired view.
      rawFetch: async (path, options) => {
        const seen: { last?: Response } = {};
        try {
          return await withEmbedToken(async (current) => {
            const res = await fetch(embedRawUrl(current, embedRawPath(path, view), options), {
              credentials: 'omit',
              signal: options?.signal,
            });
            seen.last = res;
            if (res.status === 401) throw new EmbedApiError(401, 'The token was refused');
            return res;
          });
        } catch (err) {
          if (!seen.last || !refusedForToken(err)) throw err;
          setExpired(true);
          return seen.last;
        }
      },
      // No download route under the token: `download:` is its own verb, which
      // the embed has nothing to resolve it with.
      offersDownload: false,
      // The knowledge graph a dashboard draws, as this token's viewer may see
      // it — when the distribution registered where the embed reads it from.
      ...(graphSource ? { loadKbGraph: () => graphSource.inEmbed(token) } : {}),
      // A host that sizes its frame to the content is told so: a renderer
      // that draws inside its own frame then gives it a standard height the
      // reader can drag, instead of filling a pane nobody gave it.
      sizesToContent: fitContent,
    };
  }, [view, token, graphSource, fitContent]);

  /**
   * The workspace the renderers believe they are reading from. Never dialled:
   * every byte comes through the surface above. It is here because
   * `useRendererWorkspaceId` has to ANSWER rather than throw, and the honest
   * answer is the default branch — the branch the embed renders.
   */
  const rendererWorkspace = useMemo(
    () => ({ workspaceId: view ? encodeURIComponent(view.branch) : null }),
    [view],
  );

  const onEdit = useCallback(async () => {
    if (!view) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await withEmbedToken(lockEmbed);
      if (!result.acquired) {
        setNotice(`${result.holderName ?? 'Someone else'} is editing this page — try again shortly.`);
        return;
      }
      setDraft(view.content);
      setLockLost(null);
      setMode('write');
    } catch (err) {
      if (refusedForToken(err)) setExpired(true);
      else setNotice(err instanceof Error ? err.message : 'Could not start editing.');
    } finally {
      setBusy(false);
    }
  }, [view]);

  const onPropose = useCallback(() => {
    if (!view) return;
    // No lock, no round trip: a proposal touches nothing on the default
    // branch, so the editor can open on the spot.
    setNotice(null);
    setDraft(view.content);
    setMode('write');
  }, [view]);

  const onSave = useCallback(
    async (content: string) => {
      if (!view) return;
      // Already on screen beside the editor; the refusal is for the
      // renderer's own save shortcut, which does not see the disabled button.
      if (accessLost) throw new Error(READ_WITHDRAWN);
      if (view.canWrite && lockLost) throw new Error(lockLostMessage(lockLost));
      // Back from a hidden tab, the lock is being taken again: a save sent
      // now would race the answer, and the server would refuse it anyway.
      if (view.canWrite && reacquiring) throw new Error(REACQUIRING);
      // Nothing can be proposed where there are no drafts: no request is sent.
      if (!view.canWrite && !hasDrafts(view.branch)) throw new Error(WRITE_WITHDRAWN_NO_DRAFTS);
      setBusy(true);
      setNotice(null);
      try {
        if (view.canWrite) {
          await withEmbedToken((current) => saveEmbed(current, content));
          reload();
        } else {
          const result = await withEmbedToken((current) => proposeEmbed(current, content));
          setSent({ url: result.url });
          setMode('read');
        }
      } catch (err) {
        // Refused for the token even after a renewal: the expired sentence,
        // with the draft kept above it for the reader to copy.
        if (refusedForToken(err)) setExpired(true);
        else setNotice(err instanceof Error ? err.message : 'That could not be saved.');
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [view, reload, lockLost, accessLost, reacquiring],
  );

  const onCancel = useCallback(async () => {
    setBusy(true);
    try {
      // Released even after access was withdrawn (see the heartbeat above):
      // a second release is a no-op, a skipped one blocks other writers.
      if (view?.canWrite) await withEmbedToken(cancelEmbed).catch(() => undefined);
    } finally {
      setBusy(false);
      setMode('read');
      setLockLost(null);
      setNotice(null);
      // The view on screen predates the withdrawal; read it again so the
      // reader lands on what they may now see, not on the old content.
      if (accessLost) reload();
    }
  }, [view, accessLost, reload]);

  // ── the states that show no content ──────────────────────────────────────

  if (expired) {
    // A draft that was open stays on screen, read-only, above the sentence:
    // nothing can be sent from it any more, but the reader can copy it out.
    if (mode === 'write') {
      return (
        <div className="flex h-full min-w-0 flex-col gap-2 p-3">
          <textarea
            readOnly
            aria-label="Your draft"
            value={draft}
            className="min-h-32 w-full flex-1 resize-none rounded border border-line bg-sunken px-2 py-1.5 font-mono text-detail text-ink"
          />
          <EmbedNotice>{EMBED_EXPIRED}</EmbedNotice>
        </div>
      );
    }
    return (
      <EmbedNotice>
        {EMBED_EXPIRED}
      </EmbedNotice>
    );
  }
  if (loadError) return <EmbedNotice tone="danger">{loadError}</EmbedNotice>;
  if (!view || !surface) return <EmbedNotice>Opening this page…</EmbedNotice>;
  if (!view.linked) {
    return (
      <EmbedNotice>
        Sign in to see this page.{' '}
        <EmbedLink href={linkAddress(view.linkUrl, token)} onOpen={() => setAwaitingLink(true)}>
          Link your account
        </EmbedLink>
        {awaitingLink && (
          <span className="mt-2 block">
            <Button variant="outline" size="tiny" onClick={reload}>
              I&apos;ve signed in — reload
            </Button>
          </span>
        )}
      </EmbedNotice>
    );
  }
  if (!view.canRead) {
    return (
      <EmbedNotice>
        You don&apos;t have access to this page. Ask the person who shared it for access.{' '}
        <EmbedLink href={view.appUrl}>Open the knowledge base</EmbedLink>
      </EmbedNotice>
    );
  }

  // ── the page ─────────────────────────────────────────────────────────────

  // The app's renderer for this file's type, through the SAME lookup the file
  // page uses — a deployment's registered override first, the built-in map
  // after — so a renderer the enterprise contributes reaches the embed on the
  // day it is added.
  const Renderer = pickFileRenderer(view.workspacePath, registry.renderers);
  // A file with no editing surface behind the control — an image, a PDF, a
  // workbook — offers no write action, exactly as the file page offers none.
  // Nothing is implied about access; there is simply no text to change.
  const viewOnly = isViewOnlyFile(view.workspacePath) || !view.contentIsText;
  const writing = mode === 'write';

  return (
    <div className="flex h-full min-w-0 flex-col gap-2 p-3">
      <div className="flex min-w-0 shrink-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-detail font-semibold text-ink">
          {view.nodeName}
        </span>
        {!viewOnly &&
          (writing ? (
            <>
              <Button variant="quiet" size="tiny" onClick={() => void onCancel()} disabled={busy}>
                Discard
              </Button>
              <Button
                variant="primary"
                size="tiny"
                onClick={() => void onSave(draft).catch(() => undefined)}
                disabled={busy || accessLost || (view.canWrite ? lockLost !== null : !hasDrafts(view.branch))}
              >
                {busy ? 'Sending…' : view.canWrite || !hasDrafts(view.branch) ? 'Save' : 'Send proposal'}
              </Button>
            </>
          ) : view.canWrite ? (
            <Button variant="outline" size="tiny" onClick={() => void onEdit()} disabled={busy}>
              {busy ? 'Loading…' : 'Edit'}
            </Button>
          ) : hasDrafts(view.branch) && (
            <Button
              variant="outline"
              size="tiny"
              onClick={onPropose}
              disabled={busy}
              title="You can't edit this page directly. Propose a change for its owners to approve"
            >
              Propose changes
            </Button>
          ))}
      </div>

      {writing && view.canWrite && lockLost && (
        <p role="alert" className="shrink-0 text-detail text-danger">
          {lockLostMessage(lockLost)}
        </p>
      )}
      {notice && (
        <p role="alert" className="shrink-0 text-detail text-danger">
          {notice}
        </p>
      )}
      {sent && (
        <p className="shrink-0 text-detail text-ink-muted">
          Your proposal was sent for approval.{' '}
          {sent.url && <EmbedLink href={sent.url}>Open the change request</EmbedLink>}
        </p>
      )}

      <div ref={contentRef} className="min-h-0 min-w-0 flex-1 overflow-auto">
        <RendererSurfaceContext.Provider value={surface}>
          {/* The renderers read bytes through the surface above, so the
              workspace id here is never dialled — it is the default branch's,
              which is the branch the embed renders, and it keeps
              `useRendererWorkspaceId` answering rather than throwing. */}
          <RendererWorkspaceContext.Provider value={rendererWorkspace}>
            <CanDownloadContext.Provider value={false}>
              <Renderer
                content={writing ? draft : view.content}
                savedContent={view.content}
                filePath={view.workspacePath}
                onSave={onSave}
                onValueChange={writing ? setDraft : undefined}
                readOnly={!writing}
              />
            </CanDownloadContext.Provider>
          </RendererWorkspaceContext.Provider>
        </RendererSurfaceContext.Provider>
      </div>
    </div>
  );
}

/** A plain sentence, which is all some states have to say. */
function EmbedNotice({
  children,
  tone = 'muted',
}: {
  children: React.ReactNode;
  tone?: 'muted' | 'danger';
}) {
  return (
    <p
      className={`p-3 text-detail ${tone === 'danger' ? 'text-danger' : 'text-ink-muted'}`}
      {...(tone === 'danger' ? { role: 'alert' } : {})}
    >
      {children}
    </p>
  );
}

/** A link out of the embed: always a new tab, through the host. */
function EmbedLink({
  href,
  onOpen,
  children,
}: {
  href: string;
  onOpen?: () => void;
  children: React.ReactNode;
}) {
  return (
    <a
      className="cursor-pointer text-accent underline"
      href={absolute(href)}
      onClick={(event) => {
        event.preventDefault();
        openThroughHost(absolute(href), '', null);
        onOpen?.();
      }}
    >
      {children}
    </a>
  );
}
