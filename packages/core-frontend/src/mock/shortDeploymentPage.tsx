/**
 * UX MOCK, not product code: shows the Deployment page with every section as a
 * closed row (a title and one status), the way the rows on External agent
 * access work. It rearranges the real page after it has rendered, so an open
 * row shows the page's real content. A product version would build the rows
 * into the page; nothing here is meant to ship.
 */
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { Button } from '../shared/components';

/** What a closed row says: a value, or what needs the admin (with its tone). */
export type RowStatus = string | { text: string; tone: 'wait' | 'danger' };
/** Where a Save stands, for the row drawn with an edit. */
export type SaveState = 'saving' | 'saved' | 'restart' | 'failed' | undefined;

const KEYS: Record<string, string> = {
  'Knowledge, skills & tools': 'kb',
  'Single sign-on': 'sso',
  'Audit log': 'audit',
  Marketplace: 'marketplace',
  'What agents are told': 'told',
  'App registrations': 'apps',
};
/** A link that names a section arrives with its row open. */
const ANCHORS: Record<string, string> = { '#marketplace': 'marketplace', '#app-registrations': 'apps' };
/** The edit a row is drawn with: typed into the page's own field, so the form holds it. */
const EDITS: Record<string, { title: string; label?: string; value: string; note?: string }> = {
  // One field, so the note says what still holds instead of naming it.
  audit: { title: 'Audit log', label: 'Keep events for', value: '90', note: 'Not saved, still 365 days' },
  kb: { title: 'Knowledge, skills & tools', label: 'Access token', value: 'glpat-2f9c7a41d0e8b356' },
  // A folder name is a setting the running deployment picks up only after a restart.
  'kb-restart': { title: 'Knowledge, skills & tools', label: 'Skills folder', value: 'TeamSkills' },
};

const SECTIONS =
  '#setup-settings-form > section, #marketplace, [data-testid=agent-instructions-section], [data-testid=app-registrations-row]';
const CHEVRON =
  '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="mock-chevron flex-none text-ink-faint transition-transform"><path d="m9 18 6-6-6-6"/></svg>';
const DOT =
  '<span aria-hidden="true" class="mr-1.5 inline-block size-1.5 rounded-full bg-wait-dot align-middle"></span>';

const CSS = `
/* Peer rows own their surfaces, as on External agent access: no outer card, one centred column. */
.mock-shell { max-width: 48rem !important; }
.mock-canvas { background: transparent !important; border: 0 !important; padding: 0 !important; }
.mock-canvas .max-w-2xl { max-width: none !important; }
section.mock-row { padding: 0 !important; box-shadow: none !important; margin: 12px 0 0 !important; }
#setup-settings-form > section.mock-row:first-child { margin-top: 0 !important; }
section.mock-row[data-open] { padding: 0 16px 16px !important; }
section.mock-row[data-open] > .mock-head { width: calc(100% + 32px); margin: 0 -16px; }
section.mock-row[data-open] > .mock-head .mock-chevron { transform: rotate(90deg); }
section.mock-row > * { margin-top: 0 !important; margin-bottom: 0 !important; }
section.mock-row[data-open] > * + * { margin-top: 16px !important; }
section.mock-row[data-open] > .mock-head + * { margin-top: 0 !important; }
/* A row brought back into view keeps a little air above it. */
.mock-head { scroll-margin: 16px; }
/* A status is what a closed row says. Open, the content says it, and the head is a title with the arrow
   that closes it: nothing beside the arrow for it to be mistaken for a menu of. */
section.mock-row[data-open] > .mock-head .mock-status { display: none; }
/* What only a closed row needs to say: once the row is open, the content below says it. */
section.mock-row[data-open] > .mock-head [data-mock-closed-only] { display: none; }
section.mock-row:not([data-open]) > .mock-head [data-mock-open-only] { display: none; }
/* A long name in a status wraps; it is never cut. */
.mock-head .mock-status { min-width: 0; overflow-wrap: anywhere; }
/* On a phone every status takes the line under its title, so the six rows are one height. */
@media (max-width: 639px) { .mock-head .mock-status { flex-basis: 100%; } }
/* A title row that also holds an action keeps the action. It goes where a row's action goes:
   at the end of the open row, on the right, like Save. */
section.mock-row[data-open] { display: flex; flex-direction: column; }
section.mock-row[data-open] > [data-mock-title="action"] { justify-content: flex-end; order: 1; margin-top: 12px !important; }
section.mock-row[data-open] > [data-mock-title="action"] + * { margin-top: 0 !important; }
/* Save's bar is one box in every state, so the button never moves. With something to save, or something
   just said about a save, it stays in the window while its row runs past it. */
section.mock-row > .mock-save {
  margin: 16px -16px -16px !important; padding: 12px 16px; background: var(--color-surface, #fff);
  border-top: 1px solid var(--color-line, #e7e5e0); border-radius: 0 0 8px 8px;
}
section.mock-row[data-open] > .mock-save[data-stuck] { position: sticky; bottom: 0; z-index: 1; }
/* A field reached by keyboard is never left under that bar. */
.overflow-y-auto:has(.mock-save[data-stuck]) { scroll-padding-bottom: 76px; }
`;

function statusHtml(status: RowStatus | undefined, unsaved: string | undefined): string {
  const text = !status ? '' : typeof status === 'string' ? status : status.text;
  const saved =
    !status || typeof status === 'string'
      ? text
      : status.tone === 'danger'
        ? `<span class="font-medium text-danger">${text}</span>`
        : `<span class="font-medium text-ink">${DOT}${text}</span>`;
  if (!unsaved) return saved;
  // Closed, a row with an edit says so, then what still holds. Open, its head keeps the saved status:
  // the edit is in front of the admin, and the Save bar says what is not saved.
  return `<span data-mock-open-only>${saved}</span><span data-mock-closed-only class="font-medium text-ink">${DOT}${unsaved}</span>`;
}

export function shortDeploymentPage({
  open,
  unsaved,
  save,
  statuses,
  unsavedStatuses,
}: {
  /** The row that starts open. One row is open at a time: opening one closes the other. */
  open: string | undefined;
  /** Rows drawn with an edit that is not saved yet. */
  unsaved: string[];
  /** Where the Save of the row with the edit stands. */
  save?: SaveState;
  statuses: Record<string, RowStatus>;
  /** What a row with an edit says: that it is not saved, and what still holds. */
  unsavedStatuses: Record<string, string>;
}) {
  if (!document.getElementById('mock-short-css')) {
    const style = document.createElement('style');
    style.id = 'mock-short-css';
    style.textContent = CSS;
    document.head.append(style);
  }
  let opened: string | undefined = ANCHORS[window.location.hash] ?? open;
  const saves = new Map<string, Root>();
  let timer: number | undefined;
  const observer = new MutationObserver(() => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => apply(), 60);
  });

  const formSections = () => [...document.querySelectorAll<HTMLElement>('#setup-settings-form > section')];
  for (const key of unsaved) {
    const edit = EDITS[key === 'kb' && save === 'restart' ? 'kb-restart' : key];
    const sec = edit && formSections().find((s) => s.querySelector('h2')?.textContent?.trim() === edit.title);
    const input = edit?.label
      ? [...(sec?.querySelectorAll('label') ?? [])]
          .find((l) => l.textContent?.trim().startsWith(edit.label!))
          ?.parentElement?.querySelector('input')
      : sec?.querySelector('input');
    if (edit && input) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, edit.value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function apply(clicked?: HTMLElement) {
    // Our own changes must not wake the observer.
    observer.disconnect();
    const canvas = document.querySelector<HTMLElement>('.overflow-y-auto section');
    canvas?.classList.add('mock-canvas');
    canvas?.parentElement?.classList.add('mock-shell');

    // The page's one shared button gives way to a Save in each form row.
    const saveRow = [...document.querySelectorAll('#setup-settings-form ~ div')].find((d) =>
      /Save/.test(d.textContent ?? ''),
    ) as HTMLElement | undefined;
    if (saveRow) saveRow.style.display = 'none';

    for (const sec of document.querySelectorAll<HTMLElement>(SECTIONS)) {
      const h2 = sec.querySelector('h2');
      if (!h2) continue;
      const title = (h2.textContent ?? '').trim();
      const key = KEYS[title] ?? title;
      const isOpen = opened === key;
      const edited = unsaved.includes(key);
      const dirty = edited && save !== 'saved' && save !== 'restart';

      let head = sec.querySelector<HTMLButtonElement>(':scope > .mock-head');
      if (!head) {
        head = document.createElement('button');
        head.type = 'button';
        head.className =
          'mock-head flex w-full cursor-pointer items-center gap-2 rounded-lg px-4 py-3 text-left text-ui font-semibold text-ink transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-muted';
        const own = sec.querySelector('[data-mock-status]');
        const status = own ? own.innerHTML : statusHtml(statuses[key], dirty ? unsavedStatuses[key] : undefined);
        // The title is never broken for its status: where both do not fit, the status takes the line under it.
        head.innerHTML = `<span class="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"><span class="whitespace-nowrap">${title}</span><span class="mock-status text-meta font-normal text-ink-muted">${status}</span></span>${CHEVRON}`;
        head.addEventListener('click', () => {
          opened = opened === key ? undefined : key;
          apply(head!);
        });
        sec.prepend(head);
        sec.classList.add('mock-row', 'rounded-lg', 'border', 'border-line', 'bg-surface');
        if (key === 'apps') sec.id = 'app-registrations';
        // The section's own title repeats what the row's head says. An action beside it stays.
        const titleRow = h2.parentElement as HTMLElement;
        if (titleRow.querySelector('button')) {
          titleRow.setAttribute('data-mock-title', 'action');
          h2.style.display = 'none';
        } else {
          titleRow.setAttribute('data-mock-title', 'hidden');
          titleRow.style.display = 'none';
        }
        // One Save per form section, at its end.
        if (sec.closest('#setup-settings-form')) {
          const holder = document.createElement('div');
          holder.className = 'mock-save';
          sec.append(holder);
          saves.set(key, createRoot(holder));
        }
      }
      head.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) sec.setAttribute('data-open', '');
      else sec.removeAttribute('data-open');
      for (const child of sec.children as HTMLCollectionOf<HTMLElement>) {
        if (child === head || child.getAttribute('data-mock-title') === 'hidden') continue;
        child.style.display = isOpen ? '' : 'none';
      }

      const root = saves.get(key);
      if (root) {
        const holder = sec.querySelector<HTMLElement>(':scope > .mock-save')!;
        if (edited) holder.setAttribute('data-stuck', '');
        else holder.removeAttribute('data-stuck');
        // Save is the row's main action only while there is something to save, and it says what it did,
        // beside the button, where the admin is looking.
        flushSync(() =>
          root.render(
            <div className="flex items-center justify-end gap-3">
              {dirty && save === 'failed' && (
                <span role="alert" className="min-w-0 flex-1 text-right text-meta font-medium text-danger">
                  Could not save. Your change is still here.
                </span>
              )}
              {edited && save === 'saved' && (
                <span role="status" className="text-meta font-medium text-ok">
                  Saved
                </span>
              )}
              {edited && save === 'restart' && (
                <span role="status" className="min-w-0 flex-1 text-right text-meta font-medium text-ink">
                  Saved. Restart this deployment to apply{'\u00a0'}it.
                </span>
              )}
              {dirty && !save && (
                <span className="min-w-0 flex-1 text-right text-meta font-medium text-ink">
                  <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-wait-dot align-middle" />
                  {EDITS[key]?.note ?? `Not saved: “${EDITS[key]?.label}”`}
                </span>
              )}
              <Button variant={dirty ? 'primary' : 'outline'} disabled={!dirty || save === 'saving'}>
                {dirty && save === 'saving' ? 'Saving…' : 'Save'}
              </Button>
            </div>,
          ),
        );
      }
    }
    // The open page's large gaps between blocks give way to the rows' own 12px.
    const form = document.querySelector<HTMLElement>('#setup-settings-form');
    for (const el of [
      form,
      form?.closest<HTMLElement>('.mt-6'),
      document.querySelector<HTMLElement>('[data-testid=deployment-panel]'),
    ]) {
      if (el) el.style.marginTop = '0';
    }
    // Closing the row above moves the clicked one: keep it where the admin is looking.
    clicked?.scrollIntoView({ block: 'nearest' });
    // The page loads parts of itself after first paint: settle the rows again when it changes.
    observer.observe(document.body, { childList: true, subtree: true });
  }

  apply();
  if (ANCHORS[window.location.hash]) {
    document.querySelector('section.mock-row[data-open] > .mock-head')?.scrollIntoView({ block: 'start' });
  }
}
