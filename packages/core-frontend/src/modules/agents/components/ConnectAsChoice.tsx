import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { AuthContext } from '../../auth';
import { cn } from '../../../lib/utils';
import { MenuPanel, useDismissableMenu } from '../../../shared/components';
import type { BotChoice } from '../services/agent-choices.api';
import type { UnavailableChoice } from '../connect-as';

export interface ConnectAsChoiceProps {
  /** The bots the person may act as, the ones that cannot be used included; Myself is always offered first. */
  bots: readonly BotChoice[];
  /** The address shown under Myself; the signed-in person's when not given. */
  myselfEmail?: string;
  /** The chosen bot's id, or null for Myself. */
  value: string | null;
  onChange: (botId: string | null) => void;
  disabled?: boolean;
  /** One line under the heading, saying what the choice is for here. */
  hint?: string;
  /**
   * Set when the bots could not be loaded: the list is not "you have none",
   * so the choice says it failed and asks the person to confirm Myself
   * before the connection is made (see {@link canConnectAs}).
   */
  unavailable?: UnavailableChoice;
}

interface Option {
  id: string | null;
  title: string;
  detail: string;
  disabled: boolean;
}

/** How long a typed letter waits for the next one before a new search starts, as in a native select. */
const TYPEAHEAD_MS = 700;

/**
 * "Connect as": Myself (selected by default), then each bot the person may
 * act as, by name with its description. A bot that cannot be used stays in
 * the list, disabled, with its reason on its own line. Used where a
 * connection is made — the OAuth consent step and the connection-key form —
 * so both offer the same choice the same way.
 *
 * A dropdown, so a long list of bots costs the page one line: closed, it
 * shows the choice made; open, every bot with its description, so they can
 * still be compared before one is picked. It is the select-only combobox of
 * the ARIA practices: focus stays on the button and the arrows, Home/End,
 * Enter, Space, Escape and typed letters walk the list. A bot that cannot be
 * used can be reached, so its reason is read out, but not chosen.
 *
 * With no bot on offer there is no choice to make, and nothing is shown: the
 * connection is the person's, as every connection was before bots existed.
 * The one exception is a listing that FAILED — then the person is told, and
 * confirms Myself, since bots may well exist.
 */
export function ConnectAsChoice({ bots, myselfEmail, value, onChange, disabled, hint, unavailable }: ConnectAsChoiceProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-option-${i}`;
  const signedIn = useContext(AuthContext)?.user?.email;
  const email = myselfEmail ?? signedIn;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const typed = useRef({ text: '', at: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A choice disabled (a key or a connection is being made) closes its list, and enabling it
  // again does not reopen it. Nothing opens a disabled choice: its button takes no click or key.
  if (disabled && open) setOpen(false);
  const panelRef = useDismissableMenu<HTMLDivElement>({
    open,
    onClose: () => setOpen(false),
    returnFocusTo: triggerRef,
  });

  // The arrows can walk past the bottom of a list that scrolls: keep the active row in view.
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(`${id}-option-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, id]);

  // Letters typed before the list closed, whatever closed it, do not join the next search.
  useEffect(() => {
    if (!open) typed.current.text = '';
  }, [open]);

  if (bots.length === 0 && !unavailable) return null;
  const options: Option[] = [
    {
      id: null,
      title: 'Myself',
      detail: email ? `${email} · everything you may read and write` : 'everything you may read and write',
      disabled: false,
    },
    ...bots.map((b) => ({
      id: b.id,
      title: b.name,
      detail: b.unavailable
        ? `Cannot be used: ${b.unavailable}`
        : b.description
          ? `Bot · ${b.description}`
          : `Bot · ${b.address}`,
      disabled: b.unavailable !== null,
    })),
  ];
  const last = options.length - 1;
  const chosen = options.findIndex((o) => o.id === value);
  const selected = chosen >= 0 ? options[chosen] : undefined;

  function show(at: number) {
    setActive(Math.min(Math.max(at, 0), last));
    setOpen(true);
  }

  function choose(i: number) {
    const o = options[i];
    if (!o || o.disabled) return;
    onChange(o.id);
    setOpen(false);
    triggerRef.current?.focus();
  }

  /** Jump to the next row whose name starts with what was typed. */
  function typeahead(key: string) {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > TYPEAHEAD_MS ? key : t.text + key;
    t.at = now;
    const query = t.text.toLowerCase();
    const from = open ? active : chosen;
    // One letter moves on to the next name it starts. Letters typed together are one prefix,
    // searched from the current row, so a letter typed twice looks for a name with it twice.
    const start = query.length === 1 ? from + 1 : Math.max(from, 0);
    for (let k = 0; k < options.length; k++) {
      const i = (start + k) % options.length;
      if (options[i]!.title.toLowerCase().startsWith(query)) return show(i);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        if (!open) show(chosen >= 0 ? chosen : 0);
        else show(active + (e.key === 'ArrowDown' ? 1 : -1));
        return;
      }
      case 'Home':
      case 'End':
        e.preventDefault();
        show(e.key === 'Home' ? 0 : last);
        return;
      case 'Enter':
      case ' ':
        // Handled here, not by the button's click: Enter clicks on keydown and
        // Space on keyup, so leaving either to the click would re-open the list
        // the same key just closed.
        e.preventDefault();
        if (open) choose(active);
        else show(chosen >= 0 ? chosen : 0);
        return;
      case 'Tab':
        setOpen(false);
        return;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) typeahead(e.key);
    }
  }

  return (
    // min-w-0: a fieldset is min-content wide by default, which would stretch past
    // its card to fit a long description instead of letting the button truncate it.
    <fieldset className="min-w-0 space-y-1.5" disabled={disabled}>
      <legend id={labelId} className="text-xs font-medium text-ink">
        Connect as
      </legend>
      {hint && <p className="text-meta text-ink-muted leading-snug">{hint}</p>}
      <div className="relative">
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-labelledby={labelId}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : show(chosen >= 0 ? chosen : 0))}
          onKeyDown={onKeyDown}
          // Space's own click comes on keyup; onKeyDown has already acted on it.
          onKeyUp={(e) => e.key === ' ' && e.preventDefault()}
          className={cn(
            'flex w-full items-center gap-2 rounded-md border border-line-strong bg-surface py-2 pl-2.5 pr-2.5 text-left text-ui',
            // The text fields' focus (TextField): an inset outline, not a recoloured 1px border.
            'focus:border-transparent focus:outline-2 focus:-outline-offset-1 focus:outline-accent',
            'disabled:cursor-not-allowed disabled:opacity-60',
            open && 'border-transparent outline-2 -outline-offset-1 outline-accent',
          )}
        >
          <span className="min-w-0 flex-1 truncate">
            {selected ? (
              <>
                <span className="font-medium text-ink">{selected.title}</span>{' '}
                <span className="ml-1 text-ink-muted">{selected.detail}</span>
              </>
            ) : (
              <span className="text-ink-muted">Choose who to connect as</span>
            )}
          </span>
          <ChevronDown
            size={14}
            aria-hidden
            className={cn('flex-none text-ink-muted transition-transform', open && 'rotate-180')}
          />
        </button>
        {open && (
          <div ref={panelRef} className="absolute inset-x-0 top-full z-30 mt-1">
            <MenuPanel
              id={listId}
              role="listbox"
              aria-labelledby={labelId}
              className="max-h-80 overflow-y-auto"
              // A click on a row must not take focus off the button: it owns the keys.
              onMouseDown={(e) => e.preventDefault()}
            >
              {options.map((o, i) => {
                const isSelected = i === chosen;
                return (
                  <div
                    key={o.id ?? ''}
                    id={optionId(i)}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={o.disabled || undefined}
                    // The pointer lights up only rows it can pick; the arrows reach every
                    // row, and show where they are, so an unusable bot's reason is read.
                    onMouseMove={() => !o.disabled && i !== active && setActive(i)}
                    onClick={() => choose(i)}
                    className={cn(
                      'flex items-start gap-2 rounded-sm px-2.5 py-2',
                      o.disabled ? 'cursor-not-allowed' : 'cursor-pointer',
                      i === active && 'bg-hover',
                    )}
                  >
                    <span className={cn('min-w-0 flex-1', o.disabled && 'opacity-60')}>
                      <span className="block text-sm font-medium text-ink truncate">{o.title}</span>
                      <span className="block text-meta text-ink-muted leading-snug">{o.detail}</span>
                    </span>
                    <Check
                      size={14}
                      aria-hidden
                      className={cn('mt-0.5 flex-none text-accent', !isSelected && 'invisible')}
                    />
                  </div>
                );
              })}
            </MenuPanel>
          </div>
        )}
      </div>
      {unavailable && (
        <div role="alert" className="text-xs text-danger bg-danger-soft border border-danger rounded-md px-2 py-1.5 space-y-1">
          <p>Your bots couldn't be loaded, so only Myself can be chosen right now.</p>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={unavailable.confirmed}
              onChange={(e) => unavailable.onConfirm(e.target.checked)}
            />
            Connect as Myself anyway
          </label>
        </div>
      )}
    </fieldset>
  );
}
