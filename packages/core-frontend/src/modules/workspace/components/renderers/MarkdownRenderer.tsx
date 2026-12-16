import { useState, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { KbMarkdownView } from './KbMarkdownView';
import { useAutoGrowTextarea } from '../../hooks/useAutoGrowTextarea';
import { useSkillValidation } from '../../hooks/useSkillValidation';
import { isGovernedSkillPath } from '../../utils/skill-validation';
import {
  useFileNav,
  useNodeIdNav,
  useCanonicalFileUrl,
  useFileNodeId,
} from '../../routing/kb-routes';
import { useRendererWorkspaceId } from './rendererWorkspace';
import { useRendererSurface } from './rendererSurface';
import { WorkspaceContext } from '../../state/workspace.context';
import { markdownLinkForPaste } from '../../utils/pasteLink';
import { useWorkspaceImageResolver } from '../../hooks/useWorkspaceImageResolver';
import type { FileRendererProps, RendererSaveState } from './types';
import { scrollToHeading } from './scrollToHeading';

/**
 * Markdown view/edit renderer driven entirely by the parent's `readOnly`
 * prop:
 *
 *   - `readOnly === true`  → rendered preview (view mode, via `KbMarkdownView`)
 *   - `readOnly === false` → source textarea (edit mode)
 *
 * There is no internal mode toggle. The FileViewer's top-level "Edit" /
 * "Done" button is the single mode switch. The dirty/save state still works
 * the same: typing in edit mode emits `onValueChange`, Ctrl/Cmd+S triggers
 * `onSave`, and the parent owns when to flip `readOnly` back to true.
 *
 * The read view itself lives in `KbMarkdownView`, shared with the Atlassian
 * embed; this component owns the edit textarea, save lifecycle, deep-link
 * scroll, and in-workspace link navigation.
 */
export function MarkdownRenderer({
  content,
  savedContent,
  filePath,
  onSave,
  onDirtyChange,
  onValueChange,
  onSaveStateChange,
  readOnly = false,
}: FileRendererProps) {
  // A link out of the page opens its file in a new tab and leaves this one
  // where it is; a section link scrolls here. The hook decides which, and
  // `linkTarget` is the same answer for the anchor to carry.
  const { openLink, linkTarget } = useFileNav();
  // Shared id-link follower (the node's id URL, heading preserved) — same
  // implementation the chat citation renderer uses.
  const { openNodeId, nodeIdTarget } = useNodeIdNav();
  // The URL hash carries a heading slug for citation deep-links
  // (`…/Node.md#goal`); we scroll the matching heading into view once the
  // rendered content is in the DOM.
  const location = useLocation();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(content);
  // savedContent is the on-disk baseline; falls back to content when the
  // caller doesn't track a separate saved version (single-file legacy).
  const [savedValue, setSavedValue] = useState(savedContent ?? content);
  const [saveState, setSaveState] = useState<RendererSaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const dirty = !readOnly && value !== savedValue;

  //
  // Live skill validation for the file in the box. Only a SKILL.md under the
  // skills root draws rules, and then with the same shared validator the
  // backend's write gate runs, so what is blocked here is exactly what the
  // server would refuse. Editing only: the reading view renders what exists.
  //
  const kbDirNameForSkill = useContext(WorkspaceContext)?.kbDirName ?? null;
  const skillRepoPath = useMemo(() => {
    if (!kbDirNameForSkill || !filePath.startsWith(`${kbDirNameForSkill}/`)) return null;
    const repoPath = filePath.slice(kbDirNameForSkill.length + 1);
    return isGovernedSkillPath(repoPath) ? repoPath : null;
  }, [kbDirNameForSkill, filePath]);
  const validation = useSkillValidation(skillRepoPath, readOnly ? null : value);
  // While the typing pause is still running, nothing has validated the
  // current text, a save (the renderer's only save is the keyboard) waits
  // for it to settle. The check below still re-validates the exact text.
  const skillBlocked = validation !== null && (!validation.valid || validation.pending);

  // On-disk baseline for the dirty flag. Runs even mid-edit so an autosave
  // checkpoint that advances `savedContent` clears the "Unsaved" indicator.
  //
  // The editable `value` is only re-derived from `content` in read-only preview
  // mode — in EDIT mode the textarea owns `value`. Re-seeding `value` from
  // `content` during an edit is what made a background autosave visibly jump the
  // UI: the checkpoint round-trips the buffer back through the `content` prop
  // (and commit can line-ending-normalize it), so `setValue(content)` re-assigned
  // the controlled textarea, throwing the caret to the end and scrolling the
  // document to the top. File switches and Edit/View flips remount this component
  // via the FileViewer `key`, so mount-time `useState(content)` already loads the
  // correct buffer for a new file or when (re-)entering edit mode.
  useEffect(() => {
    // Intentional prop→state sync (same pattern useWorkspaceState uses):
    // mirror the on-disk baseline, and the buffer in preview mode only.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSavedValue(savedContent ?? content);
    if (readOnly) setValue(content);
  }, [content, savedContent, readOnly]);

  // Reset transient save UI when the file or its content identity changes.
  // A background autosave echo can advance `content`/`savedContent` while a
  // manual save is still in flight; don't clobber the 'saving' strip in that
  // window — `save()` owns the transition out of 'saving' (→ idle on success,
  // → error on failure). Only clear idle/error state on a genuine reset.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaveState((current) => (current === 'saving' ? current : 'idle'));
    setSaveError(null);
  }, [content, savedContent, filePath]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    onSaveStateChange?.(saveState);
  }, [saveState, onSaveStateChange]);

  // Deep-link scroll: when the URL has a `#heading-slug` fragment, scroll the
  // heading with that id (added by rehype-slug) into view. Re-runs when the
  // hash, the file, or the rendered value changes — the latter because the
  // content may still be loading when the route first resolves. Also on
  // `location.key`: a section link to this file navigates to this tab's own
  // address plus the fragment, and when the tab is already there the hash
  // string does not change — only the key, which `navigate` renews on every
  // call — so a second click on the same link, after the reader scrolled
  // away, scrolls again instead of doing nothing.
  useEffect(() => {
    if (!readOnly || !location.hash) return;
    const raf = requestAnimationFrame(() => scrollToHeading(scrollContainerRef.current, location.hash));
    return () => cancelAnimationFrame(raf);
  }, [location.hash, location.key, filePath, value, readOnly]);

  // Citation deep-link for a heading: the node's canonical URL (its id URL when
  // it's a node, else the path URL) plus the heading's `#slug`. Matches the "copy
  // link to this file" affordance, scoped to a section. Falls back to the current
  // location while the id resolves / for non-node files.
  const canonicalFileUrl = useCanonicalFileUrl(filePath);
  const headingLink = useCallback(
    (slug: string) =>
      `${canonicalFileUrl ?? `${window.location.origin}${location.pathname}`}#${slug}`,
    [canonicalFileUrl, location.pathname],
  );

  // A link out of the page, resolved against this file by `openLink`: decoded
  // (react-markdown percent-encodes the spaces in `Some File.md`), absolute
  // citation URLs keeping their own branch. The same grammar every other
  // rendered-document surface uses.
  const handleFileLink = useCallback(
    (href: string) => openLink(href, filePath),
    [openLink, filePath],
  );
  const fileLinkTarget = useCallback(
    (href: string) => linkTarget(href, filePath),
    [linkTarget, filePath],
  );
  // An id-link to THIS node is a section link whatever the address bar says:
  // the tab may still be on the path URL (the id not canonicalized yet, or a
  // library frame that never canonicalizes), so the hook is told which node
  // is on screen rather than reading it off the URL.
  const ownNodeId = useFileNodeId(filePath);
  const handleNodeIdLink = useCallback(
    (idOrLink: string) => openNodeId(idOrLink, ownNodeId),
    [openNodeId, ownNodeId],
  );
  const nodeIdLinkTarget = useCallback(
    (idOrLink: string) => nodeIdTarget(idOrLink, ownNodeId),
    [nodeIdTarget, ownNodeId],
  );

  // An image in the page: the same grammar, but the bytes come from this
  // workspace's raw file route (a plain `<img>` authenticates through the
  // bevel_token cookie), and the URL carries the workspace's image revision,
  // which changes when a teammate replaces a file, so an open tab shows the
  // new picture.
  const workspaceId = useRendererWorkspaceId();
  const resolveImage = useWorkspaceImageResolver(workspaceId, filePath);
  // Whether this renderer is mounted outside the app — see `linkPolicy` below.
  const surface = useRendererSurface();

  const save = useCallback(async (): Promise<boolean> => {
    if (readOnly || value === savedValue) return true;
    if (skillBlocked) {
      // The gate, before the network: pending means the debounce has not
      // judged this text yet, and invalid means it judged and refused. Either
      // way nothing is sent; the strip above/below names the rules.
      setSaveState('error');
      setSaveError('Fix the skill errors before saving.');
      return false;
    }
    setSaveState('saving');
    setSaveError(null);
    try {
      await onSave(value);
      setSavedValue(value);
      setSaveState('idle');
      return true;
    } catch (err) {
      // Keep the raw error for console/telemetry — never render it. The DOM
      // gets a stable, user-friendly string so we don't leak backend internals.
      console.error('[MarkdownRenderer] save failed:', err);
      setSaveState('error');
      setSaveError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [readOnly, value, savedValue, onSave, skillBlocked]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    setValue(next);
    onValueChange?.(next);
  }, [onValueChange]);

  // Pasting a bare workspace path (what Copy path gives) or a URL makes a
  // link, so nobody has to know `[]()` to link a page. Anything else pastes
  // as it always did. Read optionally, so paste adds no workspace-provider
  // requirement of its own; without a `kbDirName` a path pastes as text.
  const kbDirName = useContext(WorkspaceContext)?.kbDirName ?? null;
  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const { selectionStart: start, selectionEnd: end } = el;
    const link = markdownLinkForPaste(
      e.clipboardData.getData('text/plain'),
      kbDirName,
      el.value.slice(start, end),
    );
    if (link === null) return;
    e.preventDefault();
    // `insertText` keeps the paste on the browser's undo stack and fires the
    // usual change; where it is unavailable, splice the buffer directly.
    if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, link)) return;
    const next = el.value.slice(0, start) + link + el.value.slice(end);
    setValue(next);
    onValueChange?.(next);
    const caret = start + link.length;
    requestAnimationFrame(() => textareaRef.current?.setSelectionRange(caret, caret));
  }, [kbDirName, onValueChange]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      void save();
    }
  }, [save]);

  // Optional save-state strip — only shown when there's actually something to
  // surface (mid-save spinner or an error message), so view mode stays clean.
  const showStatusStrip = saveState === 'saving' || (saveState === 'error' && saveError);

  useAutoGrowTextarea(textareaRef, value, !readOnly);

  return (
    // Auto-height, not `h-full`: `KbDocumentShell` is the scroller now, and a
    // document has no natural height — it is as tall as it is.
    <div className="flex min-w-0 flex-col">
      {showStatusStrip && (
        <div className="flex items-center gap-2 pb-2 mb-2 border-b border-line shrink-0">
          {saveState === 'saving' && (
            <span
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="text-xs text-ink-muted"
            >
              Saving…
            </span>
          )}
          {saveState === 'error' && saveError && (
            <span
              role="alert"
              aria-live="assertive"
              aria-atomic="true"
              className="text-xs text-danger"
            >
              Couldn't save your changes. Try again in a moment.
            </span>
          )}
        </div>
      )}

      {/*
        Why a save is blocked, beside the text it is blocked on: one line per
        failed rule with its concrete correction, and the decoded counters for
        the bounded fields. Feedback, not an interruption, nothing is
        rewritten, and the counter follows every keystroke.
      */}
      {validation && validation.errors.length > 0 && (
        <div role="alert" className="mb-2 rounded-md border border-line-strong bg-danger-soft px-2.5 py-2">
          <p className="text-xs font-semibold text-danger">
            This skill does not pass validation; saving is blocked until it does.
          </p>
          <ul className="mt-1 list-disc pl-4 text-xs text-danger">
            {validation.errors.map((d, i) => (
              <li key={`${d.code}-${i}`}>
                {d.field}
                {d.line !== undefined ? ` (line ${d.line})` : ''}
                {': '}
                {[d.message, d.correction].filter(Boolean).join(' ')}
              </li>
            ))}
          </ul>
          {validation.pending ? <p className="mt-1 text-xs text-ink-muted">Checking…</p> : null}
        </div>
      )}
      {validation && validation.counters.length > 0 && (
        <p className="mb-2 text-xs text-ink-muted">
          {validation.counters
            .map((c) => `${c.label} ${c.count.toLocaleString()}/${c.maximum.toLocaleString()} characters`)
            .join(' · ')}
        </p>
      )}

      {readOnly ? (
        <KbMarkdownView
          source={value}
          onOpenFile={handleFileLink}
          onOpenNodeId={handleNodeIdLink}
          fileLinkTarget={fileLinkTarget}
          nodeIdLinkTarget={nodeIdLinkTarget}
          headingLink={headingLink}
          resolveImage={resolveImage}
          // On a renderer surface (the embed) EVERY outgoing link is the
          // surface's to open: there is no `allow-popups` inside a host's
          // frame, so a plain `target="_blank"` anchor navigates the frame
          // away instead of opening a tab. In the app the browser keeps them.
          linkPolicy={surface ? 'surface' : 'browser'}
          containerRef={scrollContainerRef}
          // The document column scrolls; this view does not. See the prop's
          // docstring — the embed and the library dialog keep the default.
          scroll={false}
        />
      ) : (
        <textarea
          ref={textareaRef}
          // Grows with its content so the column keeps the only scrollbar on
          // the page — see `useAutoGrowTextarea`. `min-h-[50vh]` is the empty
          // file's height, so a new document is a page rather than a slot.
          className="w-full min-h-[50vh] resize-none overflow-hidden bg-transparent text-sm text-ink font-mono whitespace-pre-wrap break-words leading-relaxed outline-none"
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          spellCheck={false}
          autoFocus
        />
      )}
    </div>
  );
}
