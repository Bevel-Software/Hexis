import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { GitContext } from '../../git';
import { WorkspaceContext } from '../state/workspace.context';
import { useRendererSurface } from '../components/renderers/rendererSurface';
import type { KbLinkTarget } from '../components/renderers/KbAppLink';
import { authFetch } from '../../../lib/api';
import {
  isExternalHref,
  isOpenableExternalHref,
  normalizeHref,
} from '../../../shared/markdown/hrefs';
import {
  DRAFT_PARAM,
  SPACE_APP_ROOT,
  addressInSpace,
  addressOfSpacePath,
  currentSpaceAddresses,
  defaultBranchOfEachRepository,
  inSameRepository,
  isIdSegment,
  nodeAddressOf,
  parseSpaceHref,
  spaceAddressOf,
  useSpaceLocation,
  withAddressParam,
  type ReachableSpace,
} from '../../spaces';

/** The Knowledge app's home: the address with no space and no file. */
export const KNOWLEDGE_HOME = SPACE_APP_ROOT.knowledge;

/**
 * The open change request, in the URL. A proposed row opens the shared
 * change-request dialog AT the file that was clicked, and both halves of
 * that — which request, which file — live in the query so a reload (or a
 * pasted link) lands on the same file of the same request.
 *
 * `CR_FILE_PARAM` is WORKSPACE-relative — the same path space as the route's
 * own segments and as every path the tree holds, so the row that was clicked
 * and the query that records it are the one string. The dialog speaks
 * repo-relative and the conversion happens where it is handed over, once.
 */
export const CR_PARAM = 'cr';
export const CR_FILE_PARAM = 'file';

/**
 * Matches an id-link destination: a bare frontmatter id (`bdl-cpb-service-terms`,
 * or a snake_case tool/skill id like `my_tool`), optionally followed by a heading
 * anchor (`#id`, `#offer`). The id grammar (lowercase alphanumeric + hyphens +
 * underscores) can't collide with a `.md` path, an `http(s):` URL, or a same-page
 * `#anchor`; the anchor tail forbids `/` so a path link never matches.
 */
export const NODE_ID_LINK_RE = /^[a-z0-9][a-z0-9_-]*(#[^/]+)?$/;

/**
 * Self-heal a workspace-relative path the model may have mangled when it wrote
 * a citation link. The LLM sometimes corrupts the URL by inserting a junk
 * segment before the KB dir — e.g. `bevel-process-of-truth/knowledge-base/…`,
 * a blend of the branch name and the dir name — which then 404s. A well-formed
 * KB path has `<kbDirName>/` as its first segment, so when that segment shows up
 * *later* in the path we drop everything before it. No-op when the path is
 * already well-formed (kbDirName first) or has no `<kbDirName>` segment at all
 * (a non-repo file like `my-notes.txt`). Segment-exact match avoids the
 * `<kbDirName>-backup/…` substring foot-gun.
 */
export function stripJunkBeforeKbDir(path: string, kbDirName: string | null): string {
  if (!kbDirName) return path;
  const segs = path.split('/');
  const idx = segs.indexOf(kbDirName);
  return idx > 0 ? segs.slice(idx).join('/') : path;
}

/**
 * The address of a file, from what the rest of the app holds: the branch it
 * is read on and its workspace path (`<kb folder>/<path in the repository>`).
 * The address names the file's space (`/knowledge/<Space>/<path in it>`),
 * and the branch only when it is a draft (`?draft=`). Null for a file that
 * is in no space: it has no address, and the caller offers no link to it.
 * With no path it is the branch with no file open, which only a space that
 * is the whole of its repository can name.
 */
export function kbFileUrl(branch: string, relativePath: string = ''): string | null {
  return spaceAddressOf(branch, relativePath);
}

/**
 * The query that asks for a file's FILE PAGE whatever its path would
 * otherwise open as — under `Skills/` and `Plugins/` every file in a skill's
 * folder is that skill's page. Router state (`rawFile`) does this within one
 * tab; a page opened in a NEW tab — the embed's "Open in the platform" —
 * carries nothing but its URL, so the ask has to ride in it.
 */
const FILE_PAGE_PARAM = 'as';
const FILE_PAGE_VALUE = 'file';
/** The ask as a query, for a surface that cannot build a file's address (the embed). */
export const FILE_PAGE_QUERY = `${FILE_PAGE_PARAM}=${FILE_PAGE_VALUE}`;

/** `kbFileUrl`, asking for the file page itself (see `FILE_PAGE_PARAM`). */
export function kbFilePageUrl(branch: string, relativePath: string): string | null {
  const url = kbFileUrl(branch, relativePath);
  return url === null ? null : withAddressParam(url, FILE_PAGE_PARAM, FILE_PAGE_VALUE);
}

/** Whether a location's query is `kbFilePageUrl`'s ask for the file page. */
export function asksForFilePage(searchParams: URLSearchParams): boolean {
  return searchParams.get(FILE_PAGE_PARAM) === FILE_PAGE_VALUE;
}

/**
 * The canonical address of a node: `/<app>/<Space>/<id>`, the id as the one
 * segment after the space. An id segment has no slash and no dot (see
 * `isIdSegment`), so it rarely looks like a path, and `useAddressedFile`
 * settles the cases where it does. `near` is the space to stand on when the
 * caller knows it: the node's own, or the one a link was written in. Whoever
 * opens the address is put on the node's own space if this is not it. Null
 * when the branch's repository has no space to stand on.
 */
export function kbNodeUrl(branch: string, id: string, near: ReachableSpace | null = null): string | null {
  return nodeAddressOf(branch, id, near);
}

/**
 * Resolve a node id → its workspace file path via the backend, or null when no
 * readable node has that id (dangling/forbidden — the route 404s fail-closed).
 */
export async function fetchNodeWorkspacePath(branch: string, id: string): Promise<string | null> {
  try {
    const r = await authFetch(
      `/api/workspace/${encodeURIComponent(branch)}/resolve-id/${encodeURIComponent(id)}`,
    );
    if (!r.ok) return null;
    const { workspacePath } = (await r.json()) as { workspacePath: string };
    return workspacePath;
  } catch {
    return null;
  }
}

/**
 * Short-lived memo for {@link fetchNodeId}. Its callers are per-render hooks
 * (`useFileNodeId` in the renderers) that remount on
 * every content refresh — uncached, browsing fired the SAME `resolve-path`
 * request over and over (visible as 404 spam for non-node files, which are a
 * perfectly normal "no id" answer). The in-flight promise is shared so
 * concurrent mounts dedupe, and a resolved answer — including the stable
 * "not a node" null — is reused for the TTL. Network failures are evicted
 * immediately so an offline blip doesn't stick.
 */
const NODE_ID_TTL_MS = 30_000;
const nodeIdCache = new Map<string, { at: number; value: Promise<string | null> }>();

/**
 * Reverse of {@link fetchNodeWorkspacePath}: a file's frontmatter id, or null when
 * the file isn't an id-bearing node (or the caller may not read it). Used to
 * tell a link to the node on screen from a link to another.
 */
export function fetchNodeId(branch: string, workspacePath: string): Promise<string | null> {
  const key = `${branch}\n${workspacePath}`;
  const now = Date.now();
  const hit = nodeIdCache.get(key);
  if (hit && now - hit.at < NODE_ID_TTL_MS) return hit.value;
  const value = (async (): Promise<string | null> => {
    const r = await authFetch(
      `/api/workspace/${encodeURIComponent(branch)}/resolve-path?path=${encodeURIComponent(workspacePath)}`,
    );
    if (!r.ok) return null; // 404 = "not a node" — a stable, cacheable answer
    const { id } = (await r.json()) as { id: string };
    return id;
  })();
  const guarded = value.catch(() => {
    nodeIdCache.delete(key);
    return null;
  });
  nodeIdCache.set(key, { at: now, value: guarded });
  return guarded;
}

/**
 * The frontmatter id of the file at `workspacePath` on the checked-out branch,
 * as the backend answers it ({@link fetchNodeId}), or null — not a node, not
 * resolved yet, or a renderer surface, which has no git status to ask with.
 * `onBranch` names another branch the file was read from: the skill page
 * renders its files from the default branch whatever is checked out.
 * The one answer to "which node is this file", for the id-link rule in
 * {@link useNodeIdNav}, so no caller re-reads the frontmatter its own way.
 */
export function useFileNodeId(workspacePath: string | null, onBranch?: string): string | null {
  const surface = useRendererSurface();
  const git = useContext(GitContext);
  const branch = surface ? null : (onBranch ?? git?.status?.branch ?? null);
  // Tie the resolved id to the exact (branch, path) it was fetched for. Inputs
  // change a render before the effect re-resolves, so without this key the
  // answer would briefly pair the new path with the *previous* node's id.
  const key = branch && workspacePath ? `${branch}\n${workspacePath}` : null;
  const [resolved, setResolved] = useState<{ key: string; id: string | null } | null>(null);

  useEffect(() => {
    if (!key || !branch || !workspacePath) return;
    let cancelled = false;
    (async () => {
      const id = await fetchNodeId(branch, workspacePath);
      if (!cancelled) setResolved({ key, id });
    })();
    return () => {
      cancelled = true;
    };
  }, [key, branch, workspacePath]);

  return resolved && resolved.key === key ? resolved.id : null;
}

/**
 * Whether a list should offer the file at `workspacePath` on `branch`: a row
 * in a tree, a search result, a suggested page. A file that lies in no space
 * has no address, so a row for it would do nothing and it is left out.
 *
 * Until the branch is known, and where no space is known at all (the list
 * of spaces is empty or could not be read), nothing can be said and every
 * file is offered: a sidebar that went blank would say the knowledge base
 * is empty, which is worse than a row that does not open.
 */
export function fileHasAddress(branch: string | null, workspacePath: string): boolean {
  if (branch === null || currentSpaceAddresses().spaces.length === 0) return true;
  return kbFileUrl(branch, workspacePath) !== null;
}

/**
 * Whether a file is a page of the Knowledge app: it lies in a Knowledge
 * space. What a search for pages and the suggested pages offer. A folder's
 * name says nothing: a space is of one app, whatever its folders are called.
 * While nothing can be said, every file is offered, as {@link fileHasAddress} does.
 */
export function fileIsKnowledge(branch: string | null, workspacePath: string): boolean {
  if (branch === null || currentSpaceAddresses().spaces.length === 0) return true;
  return kbFileUrl(branch, workspacePath)?.startsWith(`${KNOWLEDGE_HOME}/`) ?? false;
}

/**
 * The canonical address of a file whose id is known: the id address in the
 * file's own space (`/<app>/<Space>/<id>`), with the draft when `branch` is
 * one. Null for a file in no space, and for an id that cannot be a segment.
 */
export function kbNodeUrlOfFile(branch: string, workspacePath: string, id: string): string | null {
  const address = isIdSegment(id) ? kbFileUrl(branch, workspacePath) : null;
  const space = address === null ? null : (parseSpaceHref(address)?.location.space ?? null);
  return space ? addressInSpace(space, id, branch) : null;
}

/**
 * The canonical absolute URL for a file, for the "copy link" affordances: a
 * node's id address when the file has an id, else its path address. Either
 * names the file's space, and the branch only in a draft. Resolves the id in
 * the background and falls back to the path address until it resolves (and
 * for good for a file with no id). Null when there is no branch or path
 * yet, and for a file in no space. Callers append any `#heading` themselves.
 * This makes copied links id-based on their own, independent of the
 * path-to-id swap `FileRoute` makes in the address bar.
 */
export function useCanonicalFileUrl(workspacePath: string | null): string | null {
  // A surface outside the app knows the address of the file it is showing —
  // it was told it by whatever opened it — and has no git status to resolve
  // one from. Asked FIRST, and before `useGit`, which has no provider there.
  const surface = useRendererSurface();
  const git = useContext(GitContext);
  const branch = surface ? null : (git?.status?.branch ?? null);
  const nodeId = useFileNodeId(workspacePath);

  if (surface) return workspacePath ? surface.canonicalUrlFor(workspacePath) : null;
  if (!branch || !workspacePath) return null;
  const relative =
    (nodeId ? kbNodeUrlOfFile(branch, workspacePath, nodeId) : null) ?? kbFileUrl(branch, workspacePath);
  return relative === null ? null : `${window.location.origin}${relative}`;
}

/** Where an id was found: the branch it was asked on, and the file's workspace path there. */
export interface NodePlace {
  branch: string;
  path: string;
}

/**
 * What the server last said about an id, by the branch it was first asked
 * on. `settled` is kept past its age so a page that reads it never goes
 * blank while a fresher answer is fetched. `at` says when to fetch one.
 */
const NODE_PLACE_TTL_MS = 30_000;
const nodePlaces = new Map<
  string,
  { at: number; settled?: NodePlace | null; pending: Promise<NodePlace | null> | null }
>();
const nodePlaceKey = (branch: string, id: string) => `${branch}\n${id}`;

/**
 * Which file an id is. Asked on `branch` first: a draft's own answer wins
 * in its repository. An id is unique in the deployment and the server
 * answers for one repository at a time, so when that branch has none, the
 * default branch of every other repository is asked. Null when nobody has
 * it, or the reader may not read it.
 */
export function findNode(branch: string, id: string): Promise<NodePlace | null> {
  const key = nodePlaceKey(branch, id);
  const known = nodePlaces.get(key);
  if (known?.pending) return known.pending;
  if (known && known.settled !== undefined && Date.now() - known.at < NODE_PLACE_TTL_MS) {
    return Promise.resolve(known.settled);
  }
  const pending = (async (): Promise<NodePlace | null> => {
    const here = await fetchNodeWorkspacePath(branch, id);
    if (here !== null) return { branch, path: here };
    const others = defaultBranchOfEachRepository().filter((other) => !inSameRepository(other, branch));
    const answers = await Promise.all(others.map((other) => fetchNodeWorkspacePath(other, id)));
    const at = answers.findIndex((path) => path !== null);
    return at === -1 ? null : { branch: others[at]!, path: answers[at]! };
  })().then((settled) => {
    nodePlaces.set(key, { at: Date.now(), settled, pending: null });
    return settled;
  });
  nodePlaces.set(key, { at: known?.at ?? 0, settled: known?.settled, pending });
  return pending;
}

/** Say which file an id is, from an answer already in hand: the swap of a path for its id knows both. */
export function rememberNode(branch: string, id: string, path: string): void {
  nodePlaces.set(nodePlaceKey(branch, id), { at: Date.now(), settled: { branch, path }, pending: null });
}

/** The file an address names, as the routes and the viewer read it. */
export interface AddressedFile {
  /** The file's workspace path. `''` when the address names no file, or it is not known yet. */
  path: string;
  /** The id the address names the file by, or null when it names it by its path. */
  id: string | null;
  /** True while the server is asked which file an id segment is. */
  resolving: boolean;
}

const NO_FILE: AddressedFile = { path: '', id: null, resolving: false };

/**
 * The file this tab's address names.
 *
 * One segment after the space, spelled like an id, can be an id or a file or
 * folder at the space's root. THE ID IS ASKED FIRST, as the route always
 * did: while the server is asked the file is not known (`resolving`), an id
 * it knows is that file, and only an id nobody has is read as the path it
 * also spells. A file with a dot or a capital in its name, and anything
 * deeper than one segment, is a path and nothing is asked.
 *
 * With `correct`, an id whose file lies in another space than the address
 * says is put right: the address is replaced by the id address in the
 * file's own space, with its query and fragment. Across repositories the
 * draft is dropped, since a draft is a branch of one repository. The routes
 * ask for it; a reader of the address (the viewer, a tree) does not.
 */
export function useAddressedFile({ correct = false }: { correct?: boolean } = {}): AddressedFile {
  const here = useSpaceLocation();
  const location = useLocation();
  const navigate = useNavigate();
  const [, setAnswers] = useState(0);
  const id = here && isIdSegment(here.inside) ? here.inside : null;
  const branch = here?.branch ?? null;
  const found = id && branch ? nodePlaces.get(nodePlaceKey(branch, id))?.settled : undefined;

  useEffect(() => {
    if (!id || !branch) return;
    let cancelled = false;
    // Asks again once the last answer is old: a file may have moved since.
    void findNode(branch, id).then((answer) => {
      if (!cancelled && answer !== found) setAnswers((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
    // `found` is read for the comparison only: a new answer must not ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, branch]);

  // The id address of the file where it really lies, when that is not here.
  const elsewhere = useMemo(() => {
    if (!here || !id || !found) return null;
    const own = kbNodeUrlOfFile(found.branch, found.path, id);
    const place = own === null ? null : parseSpaceHref(own)?.location;
    if (!place) return null;
    const sameRepository = inSameRepository(found.branch, here.branch);
    if (sameRepository && place.space.id === here.space.id) return null;
    return { space: place.space, sameRepository };
  }, [here, id, found]);

  useEffect(() => {
    if (!correct || !elsewhere || !id) return;
    const to = `${addressInSpace(elsewhere.space, id)}${location.search}${location.hash}`;
    navigate(elsewhere.sameRepository ? to : withAddressParam(to, DRAFT_PARAM, null), {
      replace: true,
      state: location.state,
    });
  }, [correct, elsewhere, id, location.search, location.hash, location.state, navigate]);

  return useMemo<AddressedFile>(() => {
    if (!here || here.inside === '') return NO_FILE;
    if (!id) return { path: here.workspaceRelativePath, id: null, resolving: false };
    if (found === undefined) return { path: '', id: null, resolving: true };
    // An id nobody has, or a file in no space: the segment is read as the path it spells.
    if (found === null || kbFileUrl(found.branch, found.path) === null) {
      return { path: here.workspaceRelativePath, id: null, resolving: false };
    }
    // In another repository: nothing to read on this branch. The address is about to be put right.
    if (elsewhere && !elsewhere.sameRepository) return { path: '', id: null, resolving: true };
    return { path: found.path, id, resolving: false };
  }, [here, id, found, elsewhere]);
}

export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Resolve a relative path against a base file path (like `path.resolve`, but for
 * workspace-relative paths). Used to turn an internal link's href
 * (`../NodeTypes/Process.md`) into a workspace-relative path before navigating.
 */
export function resolveRelativePath(basePath: string, relative: string): string {
  // Root-relative hrefs (`/Knowledge/Node.md`) are anchored at the workspace
  // root, not the current file — resolve against an empty base so the leading
  // `/` doesn't get appended onto `baseDir` (`Knowledge/Knowledge/Node.md`).
  const baseDir =
    relative.startsWith('/')
      ? ''
      : basePath.includes('/')
        ? basePath.slice(0, basePath.lastIndexOf('/'))
        : '';
  const parts = baseDir ? baseDir.split('/') : [];
  for (const segment of relative.split('/')) {
    if (segment === '..') parts.pop();
    else if (segment !== '.' && segment !== '') parts.push(segment);
  }
  return parts.join('/');
}

/**
 * A link destination as written in a knowledge page, classified and resolved.
 */
export type KbHref =
  | { kind: 'external' }
  | {
      kind: 'workspace';
      branch: string | null;
      path: string;
      hash: string;
      /**
       * The path was written from the root (`/<kb folder>/…`), not relative
       * to its file: its first part may name a space, which is how a file in
       * another space is linked (D31).
       */
      rooted?: boolean;
    };

/**
 * The address a link's destination opens at. A path written from the root
 * whose first part names a space leads into that space (D31); any other is a
 * path of the repository the reader is in. Null for a file in no space. A
 * path from the root can name a node in no space too (`/Nodes/ticket/…`):
 * the distribution that has pages for those says where (`outsideSpaces`).
 */
export function linkedFileUrl(target: Extract<KbHref, { kind: 'workspace' }>, onBranch: string): string | null {
  if (target.rooted && target.branch === null) {
    const { kbDirName, outside } = currentSpaceAddresses();
    const written = target.path.startsWith(`${kbDirName}/`) ? target.path.slice(kbDirName.length + 1) : target.path;
    // With the kb folder in front or without it: people leave it out.
    const there = addressOfSpacePath(`${kbDirName}/${written}`, onBranch) ?? outside?.(written);
    if (there) return there;
  }
  return kbFileUrl(onBranch, target.path);
}

/**
 * The grammar of a link or image destination, as one function. `basePath` is
 * the file the link sits in; `kbDirName` drives the junk-segment repair.
 *
 *   href                                    kind       branch    path                  hash
 *   ──────────────────────────────────────  ─────────  ────────  ────────────────────  ──────
 *   https://x.y/z, mailto:a@b, tel:…        external
 *   //cdn.x.y/z  (protocol-relative)        external
 *   /knowledge/<Space>/<p>#h  (a file's     workspace  the       <kb folder>/<space's  #h
 *     address in the app, `?draft=` too)               space's   folder>/<p>
 *   /knowledge/<Space>                      workspace  the       the space's folder
 *                                                      space's
 *   ../NodeTypes/Process.md#goal            workspace  null      resolved vs basePath  #goal
 *   /KB/x.png  (root-relative)              workspace  null      KB/x.png
 *   #overview  (same document)              workspace  null      basePath              #overview
 *   ''  (empty)                             null
 *
 * Percent-escapes are decoded (react-markdown encodes the spaces in a
 * destination; the file on disk has real spaces); a malformed escape is left
 * as-is, the tolerance `safeDecode` has always given the URL form. `branch` is
 * null for a relative link: the caller supplies the branch it is standing on.
 *
 * Every row answers a WORKSPACE path, whatever the link looked like: the
 * caller turns it into an address with `kbFileUrl`, which names the space
 * the path lies in. So a relative link inside a space stays inside it, and
 * one that climbs out lands in whichever space holds the path it reaches.
 *
 * `repairMangledPath` runs {@link stripJunkBeforeKbDir} on the result. It is on
 * for a LINK, which may have been written by a model that mangled the path,
 * and off for an IMAGE, which was not: the repair rewrites any path whose
 * later segment happens to equal `kbDirName`, so on an image source it
 * truncates a correctly-authored `./assets/knowledge-base/shot.png` down to
 * `knowledge-base/shot.png` and the reader gets a placeholder where a picture
 * belongs. Same reasoning as `openWorkspacePath` below: a destination nobody
 * garbled needs no repair, and applying one can only find the wrong file.
 *
 * THE BRANCH RULE. A link handler navigates with the URL's branch, as
 * `openFile` always has: an absolute citation URL names the branch the cited
 * node lives on. An IMAGE resolver takes the path and ignores the branch: the
 * bytes come from the workspace the page is rendered from, so a cross-branch
 * image URL shows that tree's copy, or the placeholder when there is none.
 * Serving bytes at another branch is the `?ref=` item in TODOS.md.
 */
export function resolveKbHref(
  rawHref: string,
  {
    basePath,
    kbDirName,
    repairMangledPath = true,
  }: { basePath: string; kbDirName: string | null; repairMangledPath?: boolean },
): KbHref | null {
  // Read the href the way a browser reads it BEFORE anything is parsed out of
  // it, not just before the scheme check. An href written on its own line in
  // generated markup arrives padded, and `sanitizeAgentHtml` keeps it on that
  // reading — so every row of the table above has to see the same string, or a
  // padded `'  Board.html  '` resolves to a filename with spaces nobody wrote,
  // a padded `'  /knowledge/…'` is not read as an address and resolves as a
  // relative path, and a padded `'  #goal'` loses its same-document row.
  const href = normalizeHref(rawHref);
  if (!href) return null;
  if (isExternalHref(href)) return { kind: 'external' };
  const hashIdx = href.indexOf('#');
  const hash = hashIdx >= 0 ? href.slice(hashIdx) : '';
  const location = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
  const repair = (path: string) => (repairMangledPath ? stripJunkBeforeKbDir(path, kbDirName) : path);
  // Same document: `#overview` names a heading in the file the link sits in,
  // not a destination to resolve. Without this row an empty location falls
  // through to `resolveRelativePath`, which drops the file segment off
  // `basePath` and hands the caller the PARENT DIRECTORY — a reader who
  // clicked a section link lands on a folder listing.
  if (!location) return { kind: 'workspace', branch: null, path: basePath, hash };
  // A file's own address in the app: it names its space, and its branch when
  // that is a draft. Nothing to repair: the path comes from the space.
  const addressed = parseSpaceHref(location);
  if (addressed) {
    return { kind: 'workspace', branch: addressed.location.branch, path: addressed.location.workspaceRelativePath, hash };
  }
  const written = safeDecode(location);
  return {
    kind: 'workspace',
    branch: null,
    path: repair(resolveRelativePath(basePath, written)),
    hash,
    rooted: written.startsWith('/'),
  };
}

/**
 * Open an external destination in a new tab, the one way this app does it.
 * Returns whether it opened, so a caller that resolved a `{ kind: 'external' }`
 * can hand the href over and stop. See {@link isOpenableExternalHref} for why
 * this is an allowlist and not a straight `window.open`.
 */
export function openExternalHref(href: string): boolean {
  if (!isOpenableExternalHref(href)) return false;
  // Both flags, for different holes: `noopener` severs `window.opener` so the
  // opened page cannot reach back into this one, and `noreferrer` withholds
  // the `Referer` header, which would otherwise carry the workspace URL — a
  // branch name and a file path — to the destination. The markdown pipeline's
  // body links already ship `rel="noopener noreferrer"`; this is the same
  // policy on the scripted path.
  // The NORMALIZED string, so the address opened is the one the allowlist
  // approved rather than whatever padding the author left around it.
  window.open(normalizeHref(href), '_blank', 'noopener,noreferrer');
  return true;
}

/**
 * Open an in-app address in a new tab: the one way a link inside rendered
 * file content leaves the file it sits in. The tab gets the plain address;
 * whatever view this tab is in (full screen, a query of its own) stays here.
 *
 * `window.open(url, '_blank', 'noopener')` answers `null` whether or not the
 * tab opened, so a tab the browser refused (no user gesture left, a popup
 * blocker) would be a click swallowed without a word. The tab is opened
 * without the feature instead and its `opener` severed at once: the address
 * is this app's own, and a tab just opened has run nothing before this line.
 */
function openInNewTab(url: string): void {
  const opened = window.open(url, '_blank');
  if (!opened) {
    console.warn(`[useFileNav] the browser did not open a new tab for ${url}`);
    return;
  }
  opened.opener = null;
}

/** Follow a content link where its target says: a new tab, or this tab by its fragment. */
function followLinkTarget(target: KbLinkTarget | null, navigate: (to: string) => void): void {
  if (!target) return;
  if (target.newTab) openInNewTab(target.href);
  else navigate(target.href);
}

/**
 * A link to the file on screen: this tab's OWN address with the link's
 * fragment — an id URL stays an id URL, and the query (`?fullscreen=1`)
 * stays — so following it scrolls and changes nothing else.
 */
function sectionOfThisTab(location: { pathname: string; search: string }, hash: string): KbLinkTarget {
  return { href: location.pathname + location.search + hash, newTab: false };
}

const noLinkTarget = (): KbLinkTarget | null => null;

/** How `useFileNav().openLink` follows one link, beyond the rule itself. */
export interface OpenLinkOptions {
  /** The branch the link's file was read from, when not this tab's (see `linkTarget`). */
  homeBranch?: string;
  /** Follow a link to a section of the same file here, given its fragment, instead of moving this tab. */
  onSection?(hash: string): void;
  /**
   * The reader asked for a new tab — a modified or middle click a host had
   * to relay, because it could not leave the click to the browser (the HTML
   * page's sandboxed frame). Every in-app destination then opens in a new
   * tab at its plain address, a section of this file included, as the
   * browser opens a new-tab link: this tab stays as it is.
   */
  newTab?: boolean;
}

export function useFileNav() {
  // Outside the app every opener is the surface's: the embed opens a page in
  // a NEW TAB through its host and never navigates itself. Read before the
  // two app contexts, which have no provider there — so they are read
  // non-throwing and asserted only on the app path below.
  const surface = useRendererSurface();
  const navigate = useNavigate();
  const location = useLocation();
  const git = useContext(GitContext);
  const workspace = useContext(WorkspaceContext);
  if (!surface && (!git || !workspace)) {
    throw new Error('useFileNav must be used within GitContext/WorkspaceContext or a RendererSurface');
  }
  const kbDirName = surface?.kbDirName ?? workspace?.kbDirName ?? '';
  // The address's branch first, the git status second. During a branch switch
  // the status still reports the branch being LEFT. It only catches up once
  // the destination workspace has bootstrapped and answered, so building a
  // click target from it sent the user back to the branch they were leaving,
  // which read as the switch undoing itself. The address is the app's
  // authority for which branch is on screen (`FileRoute` bootstraps to match
  // it), so a click lands on the branch being switched TO. Off a space's
  // address there is no branch to read and the status is the only answer.
  const here = useSpaceLocation();
  const branch = here?.branch ?? git?.status?.branch ?? null;
  // Where "no file open" is: the root of the space this tab is in, on its
  // branch, or the Knowledge home when the address names no space.
  const noFileUrl = here ? addressInSpace(here.space, '', here.branch) : KNOWLEDGE_HOME;

  const openFile = useCallback(
    (pathOrUrl: string) => {
      // A file's own address (`/knowledge/<Space>/<path>`) carries its space
      // and its branch, which are never overridden with the current ones. It
      // is read and built again so the encoding is canonical however the
      // caller produced it (literal spaces, mixed encoding, etc.). FileRoute
      // moves the workspace when the address's branch is not the current one.
      const addressed = parseSpaceHref(pathOrUrl);
      if (addressed) {
        const { space, inside, branch: onBranch } = addressed.location;
        navigate(addressInSpace(space, inside, onBranch) + addressed.hash);
        return;
      }
      // A workspace path the caller has already resolved. Split off a trailing
      // heading anchor (`…/Node.md#goal`) so it survives as a real URL
      // fragment: otherwise `kbFileUrl` would percent-encode the `#` into the
      // path (`Node.md%23goal`) and the deep-link scroll would never fire. Not
      // decoded: this is a path, and a `%` in it is a character in a name.
      const hashIdx = pathOrUrl.indexOf('#');
      const hash = hashIdx >= 0 ? pathOrUrl.slice(hashIdx) : '';
      const path = hashIdx >= 0 ? pathOrUrl.slice(0, hashIdx) : pathOrUrl;
      if (!branch) return;
      // A file in no space has no address: there is nowhere to go.
      const url = kbFileUrl(branch, stripJunkBeforeKbDir(path, kbDirName));
      if (url !== null) navigate(url + hash);
    },
    [branch, kbDirName, navigate],
  );

  /**
   * Where an in-app link destination written inside `basePath` leads, as
   * {@link openLink} follows it: the file it sits in keeps THIS tab's own
   * address with the link's fragment (an id URL stays an id URL, and the
   * query — `?fullscreen=1` — stays), any other file opens in a new tab at
   * its plain `kbFileUrl`. Null for an external or unresolvable destination,
   * which is not this rule's.
   *
   * `homeBranch` is the branch the file the link sits in was read from, when
   * that is not the branch this tab stands on: the skill page renders its
   * files from the default branch whatever is checked out, so a relative link
   * there resolves on the default branch. Omitted, it is this tab's branch.
   */
  const linkTarget = useCallback(
    (href: string, basePath: string, homeBranch?: string): KbLinkTarget | null => {
      const target = resolveKbHref(href, { basePath, kbDirName });
      if (target?.kind !== 'workspace') return null;
      const home = homeBranch ?? branch;
      const onBranch = target.branch ?? home;
      if (!onBranch) return null;
      if (onBranch === home && target.path === basePath) {
        return sectionOfThisTab(location, target.hash);
      }
      // A destination in no space has no address, so the link has no target.
      const url = linkedFileUrl(target, onBranch);
      return url === null ? null : { href: url + target.hash, newTab: true };
    },
    [branch, kbDirName, location],
  );

  /**
   * Follow a link DESTINATION out of a rendered document: the href as the
   * author wrote it (or as react-markdown encoded it), resolved against
   * `basePath`, the file the link sits in. The one entry for the markdown,
   * HTML and review-diff link handlers, which used to resolve by hand and had
   * drifted (one decoded, one did not). An absolute app URL keeps its own
   * branch; a relative one opens on the branch you are standing on. See
   * {@link resolveKbHref}.
   *
   * A LINK INSIDE A FILE NEVER NAVIGATES AWAY FROM IT. Another file opens in
   * a new tab at its plain address, and this tab — its location, its scroll,
   * its full-screen view — stays as it was; only a link to the file it sits
   * in (a section link) moves this tab, by its fragment. {@link linkTarget}
   * decides which, and the markdown pipeline renders its anchors from the
   * same answer, so a click and a middle-click go to one place. This is the
   * rule for content, not for the app's own navigation: the tree, the tabs,
   * search and the library reach `openFile` and `openWorkspacePath`, which
   * navigate in place.
   *
   * AN EXTERNAL LINK IS OPENED HERE TOO, in a new tab. It used to be dropped
   * on the floor — "not ours to open" — which is true of a link the browser
   * still owns, and false of every link that reaches this function. Callers
   * reach it by CANCELLING the browser's own navigation first, and once the
   * default is cancelled, returning without navigating is not deference, it
   * is a dead click. Two surfaces do that:
   *
   *   - The frontmatter panel, for a link-valued field.
   *   - Agent HTML, two ways. A WRITTEN anchor whose address
   *     `sanitizeAgentHtml` kept — a document of the knowledge base, or an
   *     `http:`, `https:` or `mailto:` address — reaches here through the
   *     nav bridge, which cancels the click the sandbox would not let the
   *     iframe make. And `bevel.navigate(href)` from the page's own inline
   *     script, which is why the allowlist below is load-bearing rather than
   *     belt-and-braces: that argument is an arbitrary string no sanitizer
   *     ever inspected.
   *
   * (A markdown BODY link never arrives here: the pipeline renders an
   * external destination as a plain `target="_blank"` anchor and the browser
   * handles it.)
   *
   * `noopener,noreferrer` severs `window.opener` and withholds the workspace
   * URL as a `Referer`, and the scheme allowlist is what keeps the sandbox
   * sealed — see {@link isOpenableExternalHref}. A destination that is
   * external but not openable stays a no-op, as it was.
   *
   * `onSection` is how a host whose file does not scroll to this tab's
   * fragment follows a section link instead: the HTML page's frame (a
   * fragment on the app's address never reaches it) and the skill page (its
   * address has no heading scroll). It is handed the link's fragment —
   * `#steps`, or `''` for the file itself — and this tab's address stays as
   * it is. Without it the tab moves to its own address plus the fragment,
   * which the markdown file page scrolls to.
   */
  const openLink = useCallback(
    (href: string, basePath: string, options: OpenLinkOptions = {}) => {
      const resolved = resolveKbHref(href, { basePath, kbDirName });
      if (resolved?.kind === 'external') {
        openExternalHref(href);
        return;
      }
      if (options.newTab && resolved) {
        const onBranch = resolved.branch ?? options.homeBranch ?? branch;
        const url = onBranch ? linkedFileUrl(resolved, onBranch) : null;
        if (url !== null) openInNewTab(url + resolved.hash);
        return;
      }
      const target = linkTarget(href, basePath, options.homeBranch);
      if (target && !target.newTab && resolved && options.onSection) {
        options.onSection(resolved.hash);
        return;
      }
      followLinkTarget(target, navigate);
    },
    [branch, kbDirName, linkTarget, navigate],
  );

  /**
   * Navigate to a KNOWN workspace-relative path, verbatim. `openFile` parses
   * link-shaped input — it splits off `#heading` anchors and unwraps absolute
   * workspace URLs — which is right for hrefs and wrong for a path that came
   * from the file tree, where `#` is just a character in a filename. Callers
   * holding a real path (suggestions, explorers) use this; callers holding a
   * link destination keep `openFile`.
   *
   * VERBATIM means verbatim: no `stripJunkBeforeKbDir` either. That repair
   * exists for paths an LLM may have mangled, and it rewrites any path whose
   * later segment happens to equal `kbDirName` — which a real folder inside
   * the tree is allowed to be. A path that came from the tree needs no
   * repair, so applying one could only ever open the wrong file.
   *
   * `edit` asks the viewer to open the file straight into edit mode — for a
   * page the caller has just created, which is there to be written, not read.
   * It travels as router state (`startEditing`, the key the skill page
   * already answers to), not in the URL, so a shared or bookmarked link never
   * drops anyone into the editor; `FileViewer` honours it once and clears it.
   * The path rides along (`startEditingPath`) so the viewer can tell the
   * request is for the file it shows.
   *
   * An empty path is "no file open": the root of the space this tab is in.
   *
   * `replace` swaps the current history entry instead of adding one — for
   * asking to edit the page already on screen, where a second entry for the
   * same URL would make Back look like it did nothing.
   */
  const openWorkspacePath = useCallback(
    (path: string, options?: { edit?: boolean; replace?: boolean }) => {
      if (!branch) return;
      const url = path === '' ? noFileUrl : kbFileUrl(branch, path);
      // A file in no space has no address: there is nowhere to go.
      if (url === null) return;
      const replace = options?.replace === true;
      const state = { startEditing: true, startEditingPath: path };
      if (options?.edit) navigate(url, replace ? { state, replace } : { state });
      else if (replace) navigate(url, { replace });
      else navigate(url);
    },
    [branch, navigate, noFileUrl],
  );

  // The file page for a path a skill's page would otherwise claim (see
  // `FILE_PAGE_PARAM`): an HTML page's "Open in the platform", whose tools
  // are answered there and nowhere else. The page asked for it from inside
  // itself, so it opens in a new tab like any other way out of a page.
  // `homeBranch` as in `linkTarget`: the skill page's files are read from the
  // default branch, whatever this tab stands on.
  const openFilePage = useCallback(
    (path: string, homeBranch?: string) => {
      const onBranch = homeBranch ?? branch;
      const url = onBranch ? kbFilePageUrl(onBranch, path) : null;
      if (url !== null) openInNewTab(url);
    },
    [branch],
  );

  const closeFile = useCallback(() => {
    navigate(noFileUrl);
  }, [noFileUrl, navigate]);

  // One return for the app, one for a surface. The surface's verbs are
  // substituted WHOLESALE rather than branched inside each opener: "open it
  // in a new tab, never navigate" is a different behaviour, not a parameter
  // of this one, and a half-overridden navigator is how an embed ends up on
  // a page no token was minted for.
  if (surface) {
    return {
      openFile: (pathOrUrl: string) => surface.openLink(pathOrUrl, ''),
      openLink: surface.openLink,
      // A surface takes every click itself (`linkPolicy: 'surface'`), so its
      // anchors carry no app address of their own.
      linkTarget: noLinkTarget,
      openWorkspacePath: surface.openWorkspacePath,
      openFilePage: surface.openFilePage,
      closeFile: () => undefined,
      // A surface stands on no branch of its own (an embed shows one page).
      branch: null,
    };
  }
  // `branch`: the one this tab stands on, as the URL says it — what a page
  // shown on it is told as `window.bevel.branch`.
  return { openFile, openLink, linkTarget, openWorkspacePath, openFilePage, closeFile, branch };
}

/**
 * Follow a node referenced by its frontmatter id (`<id>` or `<id#heading>`), a
 * link inside rendered content — so it follows {@link useFileNav}'s rule for
 * those: a node other than the one on screen opens in a NEW TAB at its id
 * address (`kbNodeUrl`, plus any heading as a real fragment so the deep-link
 * scroll fires there), and this tab stays as it was. The id is resolved in
 * that tab by its route (`useAddressedFile`), through the `resolve-id` route
 * (it 404s fail-closed for ids the reader may not read, and the tab says not
 * found). The link names the space this tab is in. An id is unique in the
 * deployment, so when the file lies in another space that tab's address is
 * put right there. Resolving here first would put a round trip between the
 * click and `window.open`, and a browser lets a click open a tab only for so
 * long. The address would also be one a middle-click on the same anchor
 * never reaches.
 *
 * A link to the node on screen is a section link and moves this tab by its
 * fragment only. Which node is on screen is decided by its ID, not by this
 * tab's address: `ownId` is the id of the file the link sits in, as the
 * renderer read it from that file, so a tab still on the file's path address
 * knows the node too. Without one, the node whose id address this tab is at
 * is the one on screen.
 * Shared by the file renderer and the chat citation renderer so both follow
 * id-links identically.
 *
 * `onSection` is `OpenLinkOptions.onSection` for an id-link: a host whose
 * address has no heading scroll (the skill page) scrolls to the fragment of a
 * link to its own node itself, and this tab's address stays as it is.
 *
 * `homeBranch` is `linkTarget`'s, for an id-link: the branch the file the
 * link sits in was read from, when not this tab's. The skill page renders
 * its files from the default branch whatever is checked out, so an id there
 * names a node on the default branch, not on somebody's draft. Omitted, it
 * is this tab's branch.
 */
export function useNodeIdNav() {
  const surface = useRendererSurface();
  const navigate = useNavigate();
  const git = useContext(GitContext);
  const location = useLocation();
  // The address's branch first, the git status second, the same order as
  // `useFileNav`: during a branch switch the status still names the branch
  // being left, and an id resolved against it would open the wrong tree.
  const here = useSpaceLocation();
  const branch = here?.branch ?? git?.status?.branch ?? null;
  const hereSpace = here?.space ?? null;
  // The one segment after the space: this tab's own id, when it is at an id address.
  const hereInside = here?.inside ?? null;

  const nodeIdTarget = useCallback(
    (idOrLink: string, ownId?: string | null, homeBranch?: string): KbLinkTarget | null => {
      const onBranch = homeBranch ?? branch;
      if (!onBranch) return null;
      const hashIdx = idOrLink.indexOf('#');
      const id = hashIdx >= 0 ? idOrLink.slice(0, hashIdx) : idOrLink;
      const hash = hashIdx >= 0 ? idOrLink.slice(hashIdx) : '';
      if (id === ownId || id === hereInside) return sectionOfThisTab(location, hash);
      // No space of that repository to stand on: the id has no address.
      const url = kbNodeUrl(onBranch, id, hereSpace);
      return url === null ? null : { href: url + hash, newTab: true };
    },
    [branch, hereSpace, hereInside, location],
  );

  const openNodeId = useCallback(
    (idOrLink: string, ownId?: string | null, options: OpenLinkOptions = {}) => {
      const target = nodeIdTarget(idOrLink, ownId, options.homeBranch);
      if (target && !target.newTab && options.onSection) {
        const hashIdx = idOrLink.indexOf('#');
        options.onSection(hashIdx >= 0 ? idOrLink.slice(hashIdx) : '');
        return;
      }
      followLinkTarget(target, navigate);
    },
    [nodeIdTarget, navigate],
  );

  // The surface resolves an id its own way — the embed hands it to its host
  // as an app address, which the app then resolves with the reader's own
  // session. Resolving it HERE would need a session the embed does not have.
  if (surface) return { openNodeId: surface.openNodeId, nodeIdTarget: noLinkTarget };
  return { openNodeId, nodeIdTarget };
}
