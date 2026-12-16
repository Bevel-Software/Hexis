import { useState } from 'react';
import { Banner, Button, Surface } from '../../../../shared/components';
import type { SkillValidationDiagnostic } from '@bevel-software/platform-shared';
import { WorkspaceApiError, useSkillValidation, validateSkillFile } from '../../../workspace';

/**
 * One structured validation refusal, held until the person edits again: what
 * the backend blocked, field by field, with each rule's correction.
 */
interface SkillRejection {
  /** The backend's own prose, the blocked operation and "nothing changed". */
  message: string;
  diagnostics: readonly SkillValidationDiagnostic[];
}

export interface SkillFileEditorProps {
  file: string;
  /** The text as it stands now — what the submitted text will be diffed against. */
  base: string;
  /**
   * What submitting DOES — the same editor serves both verdicts of the
   * per-file ACL:
   *   - `propose`: the text lands on the caller's suggestion branch as a
   *     change request; nothing moves until the owner approves.
   *   - `edit`: the text saves straight to the default branch — the caller
   *     may write the file, so there is nobody to wait on.
   * The mode only changes the words (button, reassurance line): what gets
   * submitted and how the diff is computed are identical.
   */
  mode: 'edit' | 'propose';
  /** Who has to say yes — read only in `propose` mode, for the line under the editor. */
  owner: string;
  /**
   * The file's repo-relative path (knowledge-base prefix stripped), the key
   * live skill validation is keyed on: only a governed SKILL.md draws rules.
   */
  repoPath: string;
  onCancel(): void;
  /** Resolves when the text has landed (on the branch, or on the default branch). */
  onSubmit(next: string): Promise<void>;
  /**
   * The unsaved text as it changes, or null while it reads as `base`: kept by
   * the page, which shows it if the file is deleted under the editor.
   */
  onDraftChange?(draft: string | null): void;
}

/**
 * Propose a change by editing the file — the prototype's `.editbox` (line 284).
 *
 * The whole file is editable rather than one selected phrase, because the unit
 * people actually propose in is a passage: rewriting a step usually means
 * touching the sentence before it. What gets stored is still a diff; the
 * textarea is only how you say what you mean.
 *
 * The line under it is the entire reassurance this flow needs. Editing a file
 * in a shared library reads as destructive, and it isn't — nothing moves until
 * the owner says so — so the editor says that where the fear is, not in a
 * tooltip somewhere.
 *
 * Every keystroke is validated live with THE shared skill validator, the
 * same rules the backend's write gate runs, and a skill that draws any
 * blocking error cannot be saved or sent: the button is disabled and the
 * reasons sit beside the text, with the decoded character counters for the
 * bounded fields. Validation waits for a short typing pause before it runs,
 * so it never interrupts the person; the save stays blocked while it is
 * still catching up. A save the backend refuses anyway (a 422 with structured
 * skill errors) shows those diagnostics too, and the typed text stays in the
 * box, so the corrections are applied to work that is still there.
 */
export function SkillFileEditor({
  file,
  base,
  mode,
  owner,
  repoPath,
  onCancel,
  onSubmit,
  onDraftChange,
}: SkillFileEditorProps) {
  const [text, setText] = useState(base);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejection, setRejection] = useState<SkillRejection | null>(null);

  /**
   * A `<textarea>` hands its value back with LF endings whatever went in, so a
   * CRLF file would come back rewritten line-for-line. Both comparisons and the
   * submitted text are put back into the file's OWN convention, which keeps a
   * one-word edit a one-line diff.
   */
  const crlf = base.includes('\r\n');
  const toFileEndings = (s: string) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s);
  const lf = (s: string) => s.replace(/\r\n?/g, '\n');

  /**
   * Exact comparison — NOT trimmed. Adding a trailing newline, stripping
   * trailing spaces, or fixing the indent on the first line are real edits, and
   * a trimmed guard answered every one of them with "Nothing changed yet".
   *
   * The LF normalisation is not the same kind of leniency and has to stay: the
   * textarea can only ever produce LF, so against a CRLF `base` a raw `===`
   * would report "changed" on a file nobody touched — and since `toFileEndings`
   * converts back on the way out, that would open a change request git sees no
   * diff in at all.
   */
  const unchanged = lf(text) === lf(base);

  const validation = useSkillValidation(repoPath, text);
  // The save affordance is disabled while validation is pending, the
  // debounce has not seen the text yet, so nothing may present itself as
  // savable, button or keyboard. The submit path still re-validates the exact
  // submitted text, so a settled verdict is never trusted over the bytes that
  // would actually be written.
  const blocked = validation !== null && (!validation.valid || validation.pending);

  async function submit() {
    if (blocked) return;
    if (unchanged) {
      setError('Nothing changed yet: edit the text first.');
      return;
    }
    setBusy(true);
    setError(null);
    setRejection(null);
    try {
      const next = toFileEndings(text);
      // The gate, before the network: the text that would be written is
      // judged here, whatever the debounce had seen when the button was
      // drawn. Same validator, same rules the backend's write gate runs.
      const check = validateSkillFile(repoPath, next);
      if (check && !check.valid) {
        setRejection({
          message:
            mode === 'edit'
              ? 'The save was blocked; nothing changed.'
              : 'The proposal was not sent; nothing changed.',
          diagnostics: check.errors,
        });
        setBusy(false);
        return;
      }
      await onSubmit(next);
    } catch (err) {
      if (err instanceof WorkspaceApiError && err.skillValidation && err.skillValidation.length > 0) {
        setRejection({ message: err.message, diagnostics: err.skillValidation });
      } else {
        setError(
          err instanceof Error
            ? err.message
            : mode === 'edit'
              ? "Couldn't save your change."
              : "Couldn't send your change.",
        );
      }
      setBusy(false);
    }
  }

  // While a backend refusal stands, ITS diagnostics are what the summary
  // shows; editing clears it and the live check takes back over.
  const shown = rejection ? rejection.diagnostics : (validation?.errors ?? []);

  return (
    <Surface tone="surface" radius="lg" elevation="card" className="mt-4 overflow-hidden">
      <div className="flex min-h-11 items-center gap-3 border-b border-line px-3.5 py-2">
        <span className="truncate font-mono text-meta text-ink-muted">{file}: editing</span>
      </div>

      {/* `rows` rather than a height class alone: the intrinsic row count is
          what a textarea falls back to, so a class that fails to apply leaves a
          two-line box to edit a whole file in. */}
      <textarea
        aria-label={mode === 'edit' ? `Edit ${file}` : `Propose changes to ${file}`}
        spellCheck={false}
        rows={22}
        className="block max-h-[60vh] min-h-64 w-full resize-y bg-sunken px-6 py-4 font-mono text-detail leading-relaxed text-ink outline-none"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setRejection(null);
          setError(null);
          onDraftChange?.(lf(e.target.value) === lf(base) ? null : toFileEndings(e.target.value));
        }}
      />

      {/* The reasons a save is blocked, next to the text they are about,
          structured, one line per failed rule, with the concrete correction.
          During the typing pause the previous verdict shows under a
          "checking" note rather than blinking away. */}
      {shown.length > 0 && (
        <Banner tone="danger" role="alert" className="mx-3.5 mt-3">
          {rejection && <span className="block font-semibold">{rejection.message}</span>}
          <ul className="list-disc pl-4">
            {shown.map((d, i) => (
              <li key={`${d.code}-${i}`}>
                {d.field}
                {d.line !== undefined ? ` (line ${d.line})` : ''}
                {': '}
                {[d.message, d.correction].filter(Boolean).join(' ')}
              </li>
            ))}
          </ul>
          {validation?.pending ? <span className="mt-1 block text-ink-muted">Checking…</span> : null}
        </Banner>
      )}

      {validation && validation.counters.length > 0 && (
        <p className="mx-3.5 mt-2 text-meta text-ink-muted">
          {validation.counters
            .map((c) => `${c.label} ${c.count.toLocaleString()}/${c.maximum.toLocaleString()} characters`)
            .join(' · ')}
        </p>
      )}

      {error && (
        <Banner tone="danger" role="alert" className="mx-3.5 mt-3">
          {error}
        </Banner>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">
        <span className="mr-auto text-meta text-ink-faint">
          {mode === 'edit'
            ? 'Saves for everyone. Agents pick it up the next time they connect.'
            : `Nothing changes until ${owner} approves it.`}
        </span>
        <Button variant="quiet" size="sm" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={() => void submit()}
          disabled={blocked || busy}
          title={
            blocked
              ? 'This skill does not pass validation yet; fix the errors above to save.'
              : undefined
          }
        >
          {mode === 'edit' ? (busy ? 'Saving…' : 'Save') : busy ? 'Sending…' : 'Propose changes'}
        </Button>
      </div>
    </Surface>
  );
}
