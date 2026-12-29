import { useMemo } from 'react';
import Markdown from 'react-markdown';
import { Parser } from 'yaml';
import { isFrontmatterFence, type FileDiffPayload } from '@bevel-software/platform-shared';
import {
  computeDiff,
  type DiffLine,
  parseFrontmatter,
  labelFor,
  type FrontmatterData,
  KB_REMARK_PLUGINS,
  KB_DIFF_REHYPE_PLUGINS,
  KB_DIFF_CHANGE_REHYPE_PLUGINS,
  useKbMarkdownComponents,
  type KbImageResolver,
  type KbLinkTarget,
} from '../../workspace';
import { escapeSpacesInLinkDestinations } from '../../../shared/markdown/Markdown';

const MAX_RENDERED_LINES = 5000;

interface MarkdownDiffViewerProps {
  payload: FileDiffPayload;
  /**
   * Show the frontmatter also when it did not change. A reviewer of a change
   * request reads the whole document: a moved skill changes no line, but its
   * name and description are what the reviewer approves.
   */
  alwaysShowFrontmatter?: boolean;
  /**
   * Resolver for an internal `.md` link inside the diff. Omitted → such links
   * render as inert anchors, which is the right default for a view of a PAST
   * state: the file history panel shows a commit, and there is no meaningful
   * "current" document for a relative link to resolve against.
   *
   * A caller that DOES pass one must bind it to the branch the diff is OF —
   * the change request's branch, not whatever branch is checked out. The
   * navigation hooks in `kb-routes` resolve against `git.status.branch`, so
   * handing them through unbound would silently send a reviewer to a different
   * branch's copy of the file they just clicked.
   */
  onOpenFile?: (href: string) => void;
  /** Same contract as {@link onOpenFile}, for bare node-id links. */
  onOpenNodeId?: (id: string) => void;
  /** Where each kind of link leads, for its anchor — `KbAppLink` in the pipeline. */
  fileLinkTarget?: (href: string) => KbLinkTarget | null;
  nodeIdLinkTarget?: (id: string) => KbLinkTarget | null;
  /**
   * Resolves a workspace image in the diff to the URL that serves it from the
   * CHECKED-OUT tree. It applies to unchanged and added fragments only; a
   * removed fragment never fetches (see `DiffPreview`). Omitted → every
   * workspace image is named rather than shown, which is the honest default
   * for a view of another revision: the change-request dialog and the file
   * history pass none.
   */
  resolveImage?: KbImageResolver;
  /**
   * Whether this view owns a scroller and its own padding. `true` (the
   * default) keeps the self-contained box the change-request dialog and the
   * file-history panel rely on.
   *
   * Pass `false` when the PARENT is the scroller. The review panel is: a
   * centred column whose CHILD scrolls leaves the gutters either side outside
   * the scroll hit area, so the wheel does nothing over them. Making the
   * panel-width parent scroll and putting the measure on an inner container
   * fixes that — but only if this stops owning `overflow-auto`, since two
   * nested `h-full overflow-auto` boxes leave the outer one unable to scroll
   * and stack both paddings.
   *
   * Mirrors `KbMarkdownView.scroll`, for the same reason and with the same
   * default.
   */
  scroll?: boolean;
}

/**
 * Frontmatter-aware diff renderer for markdown files. Splits the diff into
 * frontmatter and body regions; renders the frontmatter as a structured
 * key-by-key red/green panel (rather than raw `key: value` lines), and the
 * body as either a markdown-rendered preview with red/green change blocks or
 * a git-conflict-marker view for side-by-side text inspection.
 *
 * The body renders through the shared KB markdown pipeline
 * (`kbMarkdownPipeline`), so a diff reads like the document it is a diff of:
 * id-links, `<details>` blocks and mermaid diagrams behave as they do in the
 * knowledge view rather than as raw text.
 *
 * Resolvers arrive as PROPS and no hook is called here. That is deliberate:
 * this component renders inside the change-request dialog and the file-history
 * panel, both of which are mounted in places (and tested in ways) that have no
 * Router and no Git/Workspace context — and it is reachable from the embed
 * routes, which sit outside those providers entirely. A `useNavigate()` in
 * here would be a runtime crash in all three.
 */
export function MarkdownDiffViewer({
  payload,
  alwaysShowFrontmatter = false,
  onOpenFile,
  onOpenNodeId,
  fileLinkTarget,
  nodeIdLinkTarget,
  resolveImage,
  scroll = true,
}: MarkdownDiffViewerProps) {
  const data = useMemo(() => {
    const baseline = payload.baseline ?? '';
    const current = payload.current ?? '';
    // Cheap pre-check: count newlines before doing the LCS + frontmatter +
    // markdown-rendering work. The diff line count can't exceed baselineLines +
    // currentLines, so if their sum already exceeds the render cap we know the
    // result is "too large" and can skip the heavy computation entirely.
    const rawLineCount = countNewlines(baseline) + countNewlines(current) + 2;
    if (rawLineCount > MAX_RENDERED_LINES) {
      return {
        tooLarge: true as const,
        rawLineCount,
        lines: [] as DiffLine[],
        bodyBlocks: [] as DisplayBlock[],
        frontmatterChanged: false,
        frontmatterComments: [] as DiffLine[],
        bodyBlank: false,
        oldFrontmatter: {} as FrontmatterData,
        newFrontmatter: {} as FrontmatterData,
      };
    }
    const lines = computeDiff(baseline, current);
    const oldFmEnd = frontmatterLineCount(baseline);
    const newFmEnd = frontmatterLineCount(current);
    const split = splitDiffByFrontmatter(
      lines,
      { end: oldFmEnd, commentLines: yamlCommentLines(baseline, oldFmEnd) },
      { end: newFmEnd, commentLines: yamlCommentLines(current, newFmEnd) },
    );
    return {
      tooLarge: false as const,
      rawLineCount,
      lines,
      bodyBlocks: groupDiffBlocks(split.body),
      frontmatterChanged: split.frontmatter.some((l) => l.type !== 'same'),
      frontmatterComments: split.changedComments,
      bodyBlank: current.split('\n').slice(newFmEnd).every((l) => l.trim() === ''),
      oldFrontmatter: parseFrontmatter(baseline).data,
      newFrontmatter: parseFrontmatter(current).data,
    };
  }, [payload]);

  if (data.tooLarge || data.lines.length > MAX_RENDERED_LINES) {
    const shown = data.tooLarge ? data.rawLineCount : data.lines.length;
    return (
      <div className="h-full flex items-center justify-center text-xs text-ink-muted px-6 text-center">
        Diff is too large to render ({shown.toLocaleString()} lines).
        Accept or reject from the file list.
      </div>
    );
  }

  return (
    <div className={scroll ? 'h-full overflow-auto bg-white px-4 py-3' : 'min-w-0'}>
      {(data.frontmatterChanged || alwaysShowFrontmatter) && (
        <FrontmatterDiffPanel
          oldData={data.oldFrontmatter}
          newData={data.newFrontmatter}
        />
      )}
      {alwaysShowFrontmatter && data.bodyBlank && (
        <p className="text-detail text-ink-faint">This file has no text below its header.</p>
      )}
      <FrontmatterCommentLines lines={data.frontmatterComments} />
      <DiffPreview
        blocks={data.bodyBlocks}
        onOpenFile={onOpenFile}
        onOpenNodeId={onOpenNodeId}
        fileLinkTarget={fileLinkTarget}
        nodeIdLinkTarget={nodeIdLinkTarget}
        resolveImage={resolveImage}
      />
    </div>
  );
}

function countNewlines(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 10) count++;
  }
  return count;
}

// ── frontmatter helpers ─────────────────────────────────────────────────

/**
 * Count how many lines the frontmatter block occupies (including both `---`
 * delimiters) when `content` is split on '\n'. Returns 0 when there is no
 * frontmatter so callers can skip the frontmatter-split logic.
 */
function frontmatterLineCount(content: string): number {
  // The platform's fence rule, not a second one: `parseFrontmatter` (the panel
  // beside this diff) splits with the same rule, so a near-miss fence cannot
  // fill the panel while its lines are rendered as body.
  const lines = content.split('\n');
  if (!isFrontmatterFence(lines[0])) return 0;
  for (let i = 1; i < lines.length; i++) {
    if (isFrontmatterFence(lines[i])) return i + 1;
  }
  return 0;
}

/**
 * The lines of `content` (indices into `content.split('\n')`) on which its
 * frontmatter carries a YAML comment, on a line of its own or after a value.
 * The YAML parser decides what is a comment, so a `#` inside a quoted value or
 * a block scalar is not one. `fmEnd` is {@link frontmatterLineCount}'s answer.
 */
function yamlCommentLines(content: string, fmEnd: number): Set<number> {
  const found = new Set<number>();
  if (fmEnd === 0) return found;
  // The YAML between the fences; its line 0 is line 1 of `content`.
  const yaml = content.split('\n').slice(1, fmEnd - 1).join('\n');
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (node && typeof node === 'object') {
      const token = node as { type?: unknown; offset?: unknown };
      if (token.type === 'comment' && typeof token.offset === 'number') {
        found.add(1 + countNewlines(yaml.slice(0, token.offset)));
      }
      Object.values(node).forEach(visit);
    }
  };
  for (const token of new Parser().parse(yaml)) visit(token);
  return found;
}

/** One side of the diff: its frontmatter's length and its comment lines. */
interface FrontmatterSide {
  /** Exclusive upper bound: the number of frontmatter lines on this side. */
  end: number;
  commentLines: Set<number>;
}

/**
 * Walk the diff lines, tracking old- and new-line cursors, and split them
 * into the lines that fall inside the frontmatter region and the lines
 * that fall inside the body. `changedComments` are the removed and added
 * frontmatter lines that carry a YAML comment on their own side.
 */
function splitDiffByFrontmatter(
  lines: DiffLine[],
  oldFm: FrontmatterSide,
  newFm: FrontmatterSide,
): { frontmatter: DiffLine[]; body: DiffLine[]; changedComments: DiffLine[] } {
  const frontmatter: DiffLine[] = [];
  const body: DiffLine[] = [];
  const changedComments: DiffLine[] = [];
  let oldIdx = 0;
  let newIdx = 0;
  for (const line of lines) {
    const inOldFm = oldIdx < oldFm.end;
    const inNewFm = newIdx < newFm.end;
    if (line.type === 'same') {
      if (inOldFm && inNewFm) frontmatter.push(line);
      else body.push(line);
      oldIdx++;
      newIdx++;
    } else if (line.type === 'removed') {
      if (inOldFm) frontmatter.push(line);
      else body.push(line);
      if (inOldFm && oldFm.commentLines.has(oldIdx)) changedComments.push(line);
      oldIdx++;
    } else {
      if (inNewFm) frontmatter.push(line);
      else body.push(line);
      if (inNewFm && newFm.commentLines.has(newIdx)) changedComments.push(line);
      newIdx++;
    }
  }
  return { frontmatter, body, changedComments };
}

function FrontmatterDiffPanel({
  oldData,
  newData,
}: {
  oldData: FrontmatterData;
  newData: FrontmatterData;
}) {
  const keys = Array.from(new Set([...Object.keys(oldData), ...Object.keys(newData)]));
  const visible = keys.filter((k) => {
    const o = oldData[k];
    const n = newData[k];
    const oEmpty = o === undefined || (Array.isArray(o) ? o.length === 0 : o === '');
    const nEmpty = n === undefined || (Array.isArray(n) ? n.length === 0 : n === '');
    return !(oEmpty && nEmpty);
  });
  if (visible.length === 0) return null;

  const formatValue = (v: string | string[] | undefined): string => {
    if (v === undefined) return '';
    return Array.isArray(v) ? v.join(', ') : v;
  };

  return (
    <div className="mb-4 rounded-lg border border-line-strong bg-sunken divide-y divide-line">
      {visible.map((key) => {
        const oldVal = formatValue(oldData[key]);
        const newVal = formatValue(newData[key]);
        const changed = oldVal !== newVal;
        return (
          <div key={key} className="flex items-start gap-3 px-3 py-2 text-xs">
            <span className="shrink-0 text-ink-muted w-28">{labelFor(key)}</span>
            {changed ? (
              <div className="flex-1 space-y-1 break-words">
                {oldVal && (
                  <div className="bg-red-100 text-red-700 px-2 py-0.5 rounded-sm">{oldVal}</div>
                )}
                {newVal && (
                  <div className="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-sm">{newVal}</div>
                )}
              </div>
            ) : (
              <span className="text-ink break-words">{oldVal}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The changed frontmatter lines that carry a YAML comment, as the marked
 * source lines they are. The panel above shows the PARSED frontmatter, and a
 * comment parses to nothing, so a request whose only change was one showed the
 * reviewer an unmarked page.
 */
function FrontmatterCommentLines({ lines }: { lines: DiffLine[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="mb-4 space-y-1 font-mono text-xs">
      {lines.map((line, i) =>
        line.type === 'removed' ? (
          <del key={i} className="block whitespace-pre-wrap break-words rounded-sm bg-danger-soft px-2 py-0.5 text-danger">
            {line.text}
          </del>
        ) : (
          <ins key={i} className="block whitespace-pre-wrap break-words rounded-sm bg-ok-soft px-2 py-0.5 text-ok no-underline">
            {line.text}
          </ins>
        ),
      )}
    </div>
  );
}

// ── body diff helpers ───────────────────────────────────────────────────

/**
 * Plugin consecutive same/changed runs into display blocks: runs of "same"
 * lines, and "conflict" blocks bundling consecutive removed+added runs
 * together — the same shape git uses for merge conflicts.
 */
type DisplayBlock =
  | { type: 'same'; lines: string[] }
  | { type: 'conflict'; removed: string[]; added: string[] };

function groupDiffBlocks(lines: DiffLine[]): DisplayBlock[] {
  const result: DisplayBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].type === 'same') {
      const block: DisplayBlock = { type: 'same', lines: [] };
      while (i < lines.length && lines[i].type === 'same') {
        block.lines.push(lines[i].text);
        i++;
      }
      result.push(block);
    } else {
      const block: DisplayBlock = { type: 'conflict', removed: [], added: [] };
      while (i < lines.length && lines[i].type === 'removed') {
        block.removed.push(lines[i].text);
        i++;
      }
      while (i < lines.length && lines[i].type === 'added') {
        block.added.push(lines[i].text);
        i++;
      }
      result.push(block);
    }
  }
  return result;
}

function DiffPreview({
  blocks,
  onOpenFile,
  onOpenNodeId,
  fileLinkTarget,
  nodeIdLinkTarget,
  resolveImage,
}: {
  blocks: DisplayBlock[];
  onOpenFile?: (href: string) => void;
  onOpenNodeId?: (id: string) => void;
  fileLinkTarget?: (href: string) => KbLinkTarget | null;
  nodeIdLinkTarget?: (id: string) => KbLinkTarget | null;
  resolveImage?: KbImageResolver;
}) {
  // Images, per fragment. The caller's resolver serves the CURRENT tree, which
  // is right for an unchanged or an added image and wrong for a removed one: a
  // screenshot replaced under the same name would show the new bytes on both
  // sides, a picture of no change. Removed fragments therefore never fetch;
  // they name the file. With no resolver at all (the change-request dialog and
  // the file history, both views of a revision other than the checked-out
  // tree) every workspace image is named rather than fetched. Serving bytes at
  // a ref is the `?ref=` item in TODOS.md. External images pass through on
  // every side; the pipeline never consults a resolver for those.
  const liveImages = useMemo<KbImageResolver>(
    () => resolveImage ?? ((src) => ({ src: null, path: src, note: 'Image not shown' })),
    [resolveImage],
  );
  const baselineImages = useMemo<KbImageResolver>(
    () => (src) => ({
      src: null,
      path: resolveImage?.(src)?.path ?? src,
      note: 'Baseline image not shown',
    }),
    [resolveImage],
  );

  // `'source'`: a diagram whose ```mermaid fence straddles a change boundary
  // reaches the renderer truncated and cannot parse, so the error box would
  // replace the red/green source — the only useful content in that block — on
  // every EDITED diagram. Untouched ones sit whole inside a single unchanged
  // fragment and still render as diagrams.
  //
  // No `headingLink`: a diff shows no copy-anchor buttons, and the slug ids
  // they depend on are deliberately absent (see KB_DIFF_REHYPE_PLUGINS).
  const components = useKbMarkdownComponents({
    onOpenFile,
    onOpenNodeId,
    fileLinkTarget,
    nodeIdLinkTarget,
    onMermaidError: 'source',
    resolveImage: liveImages,
  });
  const baselineComponents = useKbMarkdownComponents({
    onOpenFile,
    onOpenNodeId,
    fileLinkTarget,
    nodeIdLinkTarget,
    onMermaidError: 'source',
    resolveImage: baselineImages,
  });

  // Each block is parsed as a standalone document, so the space-escaping that
  // makes `[Foo](Some File.md)` resolve has to be applied per fragment.
  // A changed fragment shows its HTML comments as source (see
  // KB_DIFF_CHANGE_REHYPE_PLUGINS).
  const fragment = (
    text: string,
    { changed, fragmentComponents = components }: { changed: boolean; fragmentComponents?: typeof components },
  ) => (
    <Markdown
      remarkPlugins={KB_REMARK_PLUGINS}
      rehypePlugins={changed ? KB_DIFF_CHANGE_REHYPE_PLUGINS : KB_DIFF_REHYPE_PLUGINS}
      components={fragmentComponents}
    >
      {escapeSpacesInLinkDestinations(text)}
    </Markdown>
  );

  return (
    <div className="prose prose-sm max-w-none">
      {blocks.map((block, i) => {
        if (block.type === 'same') {
          return <div key={i}>{fragment(block.lines.join('\n'), { changed: false })}</div>;
        }
        return (
          <div key={i} className="my-2">
            {block.removed.length > 0 && (
              <div className="bg-red-50 border-l-2 border-red-700 px-3 py-1 rounded-sm">
                {fragment(block.removed.join('\n'), {
                  changed: true,
                  fragmentComponents: baselineComponents,
                })}
              </div>
            )}
            {block.added.length > 0 && (
              <div className="bg-emerald-50 border-l-2 border-emerald-700 px-3 py-1 rounded-sm mt-1">
                {fragment(block.added.join('\n'), { changed: true })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
