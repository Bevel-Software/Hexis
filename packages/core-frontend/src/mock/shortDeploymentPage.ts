/**
 * UX MOCK, not product code: shows the Deployment page with every section as a
 * closed row (a title and one status), the way the rows on External agent
 * access work. It rearranges the real page after it has rendered, so an open
 * row shows the page's real content. A product version would build the rows
 * into the page; nothing here is meant to ship.
 */

/** What a closed row says: a value, or what needs the admin (with its tone). */
export type RowStatus = string | { text: string; tone: 'wait' | 'danger' };

const KEYS: Record<string, string> = {
  'Knowledge, skills & tools': 'kb',
  'Single sign-on': 'sso',
  'Audit log': 'audit',
  Marketplace: 'marketplace',
  'What agents are told': 'told',
  'App registrations': 'apps',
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
/* A title row that also holds an action keeps the action. It goes where a row's action goes:
   at the end of the open row, on the right, like Save. */
section.mock-row[data-open] { display: flex; flex-direction: column; }
section.mock-row[data-open] > [data-mock-title="action"] { justify-content: flex-end; order: 1; margin-top: 12px !important; }
section.mock-row[data-open] > [data-mock-title="action"] + * { margin-top: 0 !important; }
`;

function statusHtml(status: RowStatus | undefined): string {
  if (!status) return '';
  if (typeof status === 'string') return status;
  return status.tone === 'danger'
    ? `<span class="font-medium text-danger">${status.text}</span>`
    : `<span class="font-medium text-ink">${DOT}${status.text}</span>`;
}

export function shortDeploymentPage({
  open,
  unsaved,
  statuses,
}: {
  /** Rows that start open. Rows open and close on their own: opening one never closes another. */
  open: string[];
  /** Rows drawn with an edit that is not saved yet. */
  unsaved: string[];
  statuses: Record<string, RowStatus>;
}) {
  if (!document.getElementById('mock-short-css')) {
    const style = document.createElement('style');
    style.id = 'mock-short-css';
    style.textContent = CSS;
    document.head.append(style);
  }
  const opened = new Set(open);
  let timer: number | undefined;
  const observer = new MutationObserver(() => {
    window.clearTimeout(timer);
    timer = window.setTimeout(apply, 60);
  });

  // An unsaved edit is a real one: type into the page's own field, so the form holds it.
  if (unsaved.includes('audit')) {
    const input = [...document.querySelectorAll<HTMLElement>('#setup-settings-form > section')]
      .find((sec) => sec.querySelector('h2')?.textContent?.trim() === 'Audit log')
      ?.querySelector('input');
    if (input) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '90');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function apply() {
    // Our own changes must not wake the observer.
    observer.disconnect();
    const canvas = document.querySelector<HTMLElement>('.overflow-y-auto section');
    canvas?.classList.add('mock-canvas');
    canvas?.parentElement?.classList.add('mock-shell');

    const saveRow = [...document.querySelectorAll('#setup-settings-form ~ div')].find((d) =>
      /Save/.test(d.textContent ?? ''),
    ) as HTMLElement | undefined;
    if (saveRow) saveRow.style.display = 'none';
    document.querySelectorAll('.mock-save').forEach((n) => n.remove());

    for (const sec of document.querySelectorAll<HTMLElement>(SECTIONS)) {
      const h2 = sec.querySelector('h2');
      if (!h2) continue;
      const title = (h2.textContent ?? '').trim();
      const key = KEYS[title] ?? title;
      const isOpen = opened.has(key);

      let head = sec.querySelector<HTMLButtonElement>(':scope > .mock-head');
      if (!head) {
        head = document.createElement('button');
        head.type = 'button';
        head.className =
          'mock-head flex w-full cursor-pointer items-center gap-2 rounded-lg px-4 py-3 text-left text-ui font-semibold text-ink transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-muted';
        const own = sec.querySelector('[data-mock-status]');
        const status = unsaved.includes(key)
          ? statusHtml({ text: 'Unsaved changes', tone: 'wait' })
          : own
            ? own.innerHTML
            : statusHtml(statuses[key]);
        // The title is never broken for its status: on a phone the status takes the line under it.
        head.innerHTML = `<span class="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"><span class="whitespace-nowrap">${title}</span><span class="text-meta font-normal text-ink-muted">${status}</span></span>${CHEVRON}`;
        head.addEventListener('click', () => {
          if (opened.has(key)) opened.delete(key);
          else opened.add(key);
          apply();
        });
        sec.prepend(head);
        sec.classList.add('mock-row', 'rounded-lg', 'border', 'border-line', 'bg-surface');
        // The section's own title repeats what the row's head says. An action beside it stays.
        const titleRow = h2.parentElement as HTMLElement;
        if (titleRow.querySelector('button')) {
          titleRow.setAttribute('data-mock-title', 'action');
          h2.style.display = 'none';
        } else {
          titleRow.setAttribute('data-mock-title', 'hidden');
          titleRow.style.display = 'none';
        }
      }
      head.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) sec.setAttribute('data-open', '');
      else sec.removeAttribute('data-open');
      for (const child of sec.children as HTMLCollectionOf<HTMLElement>) {
        if (child === head || child.getAttribute('data-mock-title') === 'hidden') continue;
        child.style.display = isOpen ? '' : 'none';
      }
      // One Save per open form section, at its end.
      if (isOpen && saveRow && sec.closest('#setup-settings-form')) {
        const save = saveRow.cloneNode(true) as HTMLElement;
        save.classList.add('mock-save');
        save.style.display = '';
        const button = save.querySelector('button');
        if (button) {
          button.textContent = 'Save';
          button.type = 'button';
          button.removeAttribute('form');
        }
        sec.append(save);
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
    // The page loads parts of itself after first paint: settle the rows again when it changes.
    observer.observe(document.body, { childList: true, subtree: true });
  }

  apply();
}
