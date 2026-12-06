/**
 * UX MOCK, not product code: shows the Deployment page with every section as a
 * closed row (a title and one status), the way the rows on External agent
 * access work. It rearranges the real page after it has rendered, so the open
 * state of each row shows the page's real content. A product version would
 * build the rows into the page; nothing here is meant to ship.
 */

/** What each existing section would say when closed, from the mock's canned data. */
const STATUS: Record<string, string> = {
  'Knowledge, skills & tools': 'git.acme.com/acme/knowledge',
  'Single sign-on': 'Microsoft, verified',
  'Audit log': 'Kept 365 days',
  Marketplace: 'Registered',
  'What agents are told': 'Description set',
};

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

const CSS = `
section.mock-row { padding: 0 !important; box-shadow: none !important; margin: 12px 0 0 !important; }
section.mock-row[data-open] { padding: 0 16px 16px !important; }
section.mock-row[data-open] > .mock-head { width: calc(100% + 32px); margin: 0 -16px; }
section.mock-row[data-open] > .mock-head .mock-chevron { transform: rotate(90deg); }
section.mock-row > * { margin-top: 0 !important; margin-bottom: 0 !important; }
section.mock-row[data-open] > * + * { margin-top: 16px !important; }
section.mock-row[data-open] > .mock-head + * { margin-top: 0 !important; }
`;

export function shortDeploymentPage(openKey: string | null) {
  if (!document.getElementById('mock-short-css')) {
    const style = document.createElement('style');
    style.id = 'mock-short-css';
    style.textContent = CSS;
    document.head.append(style);
  }
  let open = openKey;

  const observer = new MutationObserver(() => {
    window.clearTimeout(timer);
    timer = window.setTimeout(apply, 60);
  });
  let timer: number | undefined;

  function apply() {
    // Our own changes must not wake the observer.
    observer.disconnect();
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
      const isOpen = open === key;

      let head = sec.querySelector<HTMLButtonElement>(':scope > .mock-head');
      if (!head) {
        head = document.createElement('button');
        head.type = 'button';
        head.className =
          'mock-head flex w-full cursor-pointer items-center gap-2 rounded-lg px-4 py-3 text-left text-ui font-semibold text-ink transition-colors hover:bg-hover';
        const own = sec.querySelector('[data-mock-status]');
        head.innerHTML = `<span class="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"><span class="whitespace-nowrap">${title}</span><span class="text-meta font-normal text-ink-muted">${
          own ? own.innerHTML : (STATUS[title] ?? '')
        }</span></span>${CHEVRON}`;
        head.addEventListener('click', () => {
          open = open === key ? null : key;
          apply();
        });
        sec.prepend(head);
        sec.classList.add('mock-row', 'rounded-lg', 'border', 'border-line', 'bg-surface');
        // The section's own title row repeats what the row's head says.
        const titleRow = h2.parentElement as HTMLElement;
        titleRow.setAttribute('data-mock-title', '');
        titleRow.style.display = 'none';
      }
      head.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) sec.setAttribute('data-open', '');
      else sec.removeAttribute('data-open');
      for (const child of sec.children as HTMLCollectionOf<HTMLElement>) {
        if (child === head || child.hasAttribute('data-mock-title')) continue;
        child.style.display = isOpen ? '' : 'none';
      }
      // One form, one Save: it shows at the end of whichever form section is open.
      if (isOpen && saveRow && sec.closest('#setup-settings-form')) {
        const save = saveRow.cloneNode(true) as HTMLElement;
        save.classList.add('mock-save');
        const button = save.querySelector('button');
        if (button) button.textContent = 'Save';
        save.style.display = '';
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
