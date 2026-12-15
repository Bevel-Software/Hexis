import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { Loader2 } from 'lucide-react';
import { anyDefaultBranch } from '../../spaces';
import { suggestPrincipals } from '../../access';
import { initials } from '../../../lib/email';

/** A person or a bot offered by the suggest endpoint: name and address, and whether it is a bot. */
export interface PersonSuggestion {
  name: string;
  email: string;
  /** A bot, marked as one in its row. */
  bot?: boolean;
}

/**
 * The server withholds people until the query is at least this long (its
 * anti-harvesting guard). Mirrored here so a shorter query costs no request
 * at all rather than one that can only come back empty.
 */
const SUGGEST_MIN_CHARS = 2;

/**
 * Typing settles for this long before a suggest request goes out. Exported so
 * a test that has to outlast the debounce derives its wait from this value
 * rather than restating it — a number here that a test does not follow is a
 * silently flaky test.
 */
export const SUGGEST_DEBOUNCE_MS = 200;

/** A workspace to ask for suggestions: people and groups are the deployment's, so any repository's default branch serves. */
// A function, not a constant: the spaces are known once a person is signed in.
const suggestWorkspaceId = () => encodeURIComponent(anyDefaultBranch());

export interface AddMemberInputProps {
  /** Controlled input value — the caller owns it, and owns clearing it. */
  value: string;
  onValueChange: (value: string) => void;
  /**
   * Add the given email. Called with the typed value (Enter / the Add button)
   * or with a chosen suggestion's email — the two paths are indistinguishable
   * from here, which is the point. Validation and the request are the
   * caller's: this component knows nothing about roles or groups.
   */
  onSubmit: (value: string) => void;
  /** Emails already on the target — never offered as suggestions. */
  exclude: readonly string[];
  /** Offer bots after the people: for a target a bot can be added to (a group, never a role). */
  offerBots?: boolean;
  /** Accessible name of the input (each card names its own target). */
  inputLabel: string;
  /** A mutation is in flight: input and button go inert, the button spins. */
  busy?: boolean;
  placeholder?: string;
  /** Layout classes for the row (spacing above it differs per page). */
  className?: string;
  /** The email field itself — for a page that lands focus on one card's input. */
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * The add-member input shared by App roles and the Groups & Members page: an
 * email field that suggests people from the deployment as you type, plus its
 * Add button.
 *
 * SUGGESTIONS ASSIST, THEY NEVER RESTRICT. The list is a shortcut for a value
 * the caller could always have typed in full — a person who has never signed
 * in is still addable, and a suggest request that fails or answers a shape
 * this doesn't recognise simply leaves an ordinary email input behind. That
 * is why every read of the response is defensive and every failure path ends
 * in "no suggestions", never an error the form has to show.
 */
export function AddMemberInput({
  value,
  onValueChange,
  onSubmit,
  exclude,
  offerBots = false,
  inputLabel,
  busy = false,
  placeholder = 'Add member by email',
  className = '',
  inputRef,
}: AddMemberInputProps) {
  const [suggestions, setSuggestions] = useState<PersonSuggestion[]>([]);
  const [showSuggest, setShowSuggest] = useState(false);
  // Bumped per request so a slow response never repopulates the list after a
  // newer query (or a backspace below the threshold) has superseded it.
  const suggestReq = useRef(0);
  // The input and its list together. Focus moving between them is movement
  // WITHIN the widget, not away from it — see the wrapper's onBlur.
  const widget = useRef<HTMLDivElement>(null);
  // The list's id, so the input can name it: a combobox whose popup a screen
  // reader can find, and announce as it opens, rather than a text field that
  // silently grows a list of buttons beneath it.
  const listId = useId();

  // A newline-joined key rather than the array itself: callers build `exclude`
  // inline (`[...members, ...pending]`), so a reference dependency would
  // re-run this effect on every render. The key changes only when the set does.
  const excludeKey = [...new Set(exclude.map((e) => e.trim().toLowerCase()))]
    .sort()
    .join('\n');

  useEffect(() => {
    const q = value.trim();
    if (q.length < SUGGEST_MIN_CHARS) {
      // Invalidate any in-flight request so a late long-query response can't
      // repopulate the dropdown after the user backspaced below the threshold.
      suggestReq.current++;
      setSuggestions([]);
      return;
    }
    const myReq = ++suggestReq.current;
    // The previous query's people are wrong for this one the moment the text
    // changes. Leaving them up through the debounce and the request would keep
    // a row clickable that adds someone the current text never named.
    setSuggestions([]);
    const t = setTimeout(() => {
      // No space yet: no repository, so no workspace to ask.
      const workspaceId = suggestWorkspaceId();
      if (!workspaceId) return;
      suggestPrincipals(workspaceId, q)
        .then((res) => {
          if (myReq !== suggestReq.current) return;
          // People, and bots where asked for; drop anyone the caller already counts as a member.
          const existing = new Set(excludeKey ? excludeKey.split('\n') : []);
          setSuggestions(
            [
              ...(res.people ?? []),
              ...(offerBots ? (res.bots ?? []).map((b) => ({ ...b, bot: true })) : []),
            ].filter(
              (p) => !existing.has(p.email.toLowerCase()),
            ),
          );
        })
        .catch(() => {
          // The suggestion feature degrades; the input keeps working.
          if (myReq === suggestReq.current) setSuggestions([]);
        });
    }, SUGGEST_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [value, excludeKey, offerBots]);

  const open = !busy && showSuggest && suggestions.length > 0;
  // The combobox keyboard model: focus STAYS in the input and the arrow keys
  // move an active option, which the input names by id — so a screen reader
  // hears each suggestion as it is reached and Enter takes the active one.
  // Keyed by the PERSON, not by position: the list refreshes under the
  // caller's hands (a new query, an `exclude` that grew), and a numeric index
  // kept across that would light a different person's row — or Enter would
  // add them. A person no longer listed is simply no longer active.
  const [activeEmail, setActiveEmail] = useState<string | null>(null);
  const activeIdx = open && activeEmail !== null ? suggestions.findIndex((p) => p.email === activeEmail) : -1;
  const setActive = (index: number) => setActiveEmail(suggestions[index]?.email ?? null);
  const optionId = (index: number) => `${listId}-option-${index}`;

  // Focus never leaves the field, so the browser reveals nothing on its own:
  // the active row is scrolled into the list's view as it changes, or a
  // longer list than the popup holds would highlight a row nobody can see.
  useEffect(() => {
    if (activeIdx < 0) return;
    document.getElementById(optionId(activeIdx))?.scrollIntoView?.({ block: 'nearest' });
    // `optionId` is derived from `listId`, which is stable for the mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdx, listId]);

  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      {/* The input is capped rather than fixed-width, and its wrapper may shrink,
          so the row fits the card on a narrow viewport instead of pushing the
          Add button past the card border. */}
      <div
        ref={widget}
        className="relative flex-1 min-w-0 max-w-[16rem]"
        // React's onBlur bubbles (it is focusout underneath), so this one
        // handler covers the input and the list. The list closes when focus
        // lands outside the widget — Tab out of the field, a click elsewhere.
        onBlur={(e) => {
          if (!widget.current?.contains(e.relatedTarget as Node | null)) {
            setShowSuggest(false);
          }
        }}
      >
        <input
          ref={inputRef}
          type="email"
          value={value}
          onChange={(e) => {
            onValueChange(e.target.value);
            setShowSuggest(true);
            setActiveEmail(null);
          }}
          onFocus={() => setShowSuggest(true)}
          onKeyDown={(e) => {
            const n = suggestions.length;
            if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n > 0 && !busy) {
              e.preventDefault();
              setShowSuggest(true);
              // With no row active, Down starts at the top and Up at the bottom.
              setActive(
                e.key === 'ArrowDown' ? (activeIdx + 1) % n : activeIdx < 0 ? n - 1 : (activeIdx - 1 + n) % n,
              );
              return;
            }
            // Home/End move the caret until a row is active; then they move the row.
            if ((e.key === 'Home' || e.key === 'End') && activeIdx >= 0) {
              e.preventDefault();
              setActive(e.key === 'Home' ? 0 : n - 1);
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              onSubmit(activeIdx >= 0 ? suggestions[activeIdx]!.email : value);
              return;
            }
            if (e.key === 'Escape') {
              setShowSuggest(false);
              setActiveEmail(null);
            }
          }}
          placeholder={placeholder}
          disabled={busy}
          className="text-xs px-2 py-1 border border-line rounded-sm focus:outline-none focus:border-accent w-full min-w-0"
          aria-label={inputLabel}
          autoComplete="off"
          // The combobox pattern: the field names its popup and says when it
          // is open, so assistive technology announces the suggestions the
          // moment they appear and can move between them.
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={activeIdx >= 0 ? optionId(activeIdx) : undefined}
        />
        {open && (
          <ul
            id={listId}
            role="listbox"
            aria-label="Suggestions"
            className="absolute z-10 mt-1 w-full sm:w-72 max-w-full max-h-56 overflow-auto bg-white border border-line rounded-lg shadow-lg py-1"
          >
            {suggestions.map((p, i) => (
              // The option IS the list item — a direct child of the listbox,
              // which is what `aria-activedescendant` may point at. Not a
              // tab stop: focus stays in the field and the arrows walk the
              // rows; a pointer still clicks one. preventDefault on mousedown
              // keeps focus in the input, so a click never blurs the widget
              // out from under itself; the submit hangs off click.
              <li
                key={p.email}
                id={optionId(i)}
                role="option"
                aria-selected={i === activeIdx}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSubmit(p.email)}
                className={`cursor-pointer px-2 py-1.5 hover:bg-hover flex items-center gap-2 ${i === activeIdx ? 'bg-hover' : ''}`}
              >
                <span className="w-5 h-5 rounded-full bg-ink-muted text-white text-[9px] font-semibold flex items-center justify-center shrink-0">
                  {initials(p.email)}
                </span>
                <span className="flex-1 truncate text-xs text-ink">{p.name || p.email}</span>
                <span className="text-[10px] text-ink-faint truncate">{p.email}</span>
                {p.bot && <span className="shrink-0 text-[10px] uppercase text-ink-faint">Bot</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <button
        type="button"
        onClick={() => onSubmit(value)}
        disabled={busy}
        className="shrink-0 px-3 py-1 text-xs rounded-sm border border-line hover:bg-hover disabled:opacity-50 flex items-center gap-1"
      >
        {busy && <Loader2 size={12} className="animate-spin" />}
        Add
      </button>
    </div>
  );
}
