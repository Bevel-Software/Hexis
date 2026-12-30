import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  WorkspaceContext,
  type WorkspaceContextValue,
} from '../../../state/workspace.context';

const apiMock = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../../../../lib/api', () => ({ authFetch: apiMock.authFetch }));

import { getFileRenderer, hasFileViewer, pickFileRenderer, rendersAsText } from '../index';
import { LegacyOfficeRenderer } from '../LegacyOfficeRenderer';
import { TextRenderer } from '../TextRenderer';
import { ImageRenderer } from '../ImageRenderer';

/**
 * The extension → renderer routing. The document viewers are code-split, so
 * the map holds anonymous lazy wrappers rather than the components
 * themselves — `lazyRenderer` stamps each wrapper with a
 * `displayName` naming what it loads, and THAT is the identity pinned here.
 * Asserting through the display name keeps this test from importing (and
 * thereby eagerly loading) the heavy chunks the wrappers exist to defer.
 */
function rendererName(component: unknown): string {
  const c = component as { displayName?: string; name?: string };
  return c.displayName ?? c.name ?? '';
}

describe('getFileRenderer: document routing', () => {
  it.each([
    ['Inbox/brief.pdf', 'LazyRenderer(PDF)'],
    ['Inbox/BRIEF.PDF', 'LazyRenderer(PDF)'],
    ['Data/book.xlsx', 'LazyRenderer(spreadsheet)'],
    ['Inbox/report.docx', 'LazyRenderer(document)'],
    ['Inbox/all-hands.pptx', 'LazyRenderer(presentation)'],
    ['Inbox/offer.eml', 'LazyRenderer(email)'],
    ['Inbox/thread.msg', 'LazyRenderer(email)'],
    ['Inbox/THREAD.MSG', 'LazyRenderer(email)'],
  ])('routes %s to its lazy viewer %s', (path, expected) => {
    expect(rendererName(getFileRenderer(path))).toBe(expected);
  });

  it.each(['old/memo.doc', 'old/deck.ppt', 'old/sheet.xls', 'old/SHOUTY.DOC'])(
    'routes the legacy %s to the legacy-format note, never the text fallback',
    (path) => {
      expect(getFileRenderer(path)).toBe(LegacyOfficeRenderer);
    },
  );

  // The text fallback would print a garbled zip for these — they get the
  // no-preview note (with ODF-honest copy) until a real viewer exists.
  it.each(['docs/spec.odt', 'decks/pitch.odp', 'data/numbers.ods', 'docs/SPEC.ODT'])(
    'routes the OpenDocument %s to the no-preview note, never the text fallback',
    (path) => {
      expect(getFileRenderer(path)).toBe(LegacyOfficeRenderer);
    },
  );

  it.each(['art/master.psd', 'art/MASTER.PSB'])('routes the Photoshop %s to the no-preview note, never the text fallback', (path) => {
    expect(getFileRenderer(path)).toBe(LegacyOfficeRenderer);
  });

  it('keeps the existing routes: unknown extensions fall back to text, images stay images', () => {
    expect(getFileRenderer('notes/scratch.unknown')).toBe(TextRenderer);
    expect(getFileRenderer('pics/logo.png')).toBe(ImageRenderer);
  });

  it('shows an access.md as the YAML it is — its `#` explanations are comments, not headings', () => {
    expect(getFileRenderer('access.md')).toBe(TextRenderer);
    expect(getFileRenderer('Plugins/GTM/access.md')).toBe(TextRenderer);
    expect(getFileRenderer('Plugins/GTM/ACCESS.MD')).toBe(TextRenderer);
    // Only the rules file: any other markdown stays a document.
    expect(rendererName(getFileRenderer('Plugins/GTM/README.md'))).toBe('MarkdownRenderer');
  });
});

/**
 * The question the change-request dialog asks before offering to show a
 * proposed document: is there a viewer for this, or only a sentence about it?
 * Derived from the routing above, so the two can't drift.
 */
describe('hasFileViewer', () => {
  it.each([
    'Inbox/brief.pdf',
    'Inbox/report.docx',
    'Data/book.xlsx',
    'Inbox/all-hands.pptx',
    'Inbox/offer.eml',
    'Inbox/thread.msg',
    'pics/logo.png',
    'pics/diagram.svg',
    'Data/rows.csv',
  ])('%s has a viewer', (path) => {
    expect(hasFileViewer(path)).toBe(true);
  });

  it.each([
    // The no-preview note is not a viewer — it renders nothing of the file.
    'old/memo.doc',
    'old/deck.ppt',
    'old/sheet.xls',
    'docs/spec.odt',
    'decks/pitch.odp',
    'data/numbers.ods',
    // The text fallback over bytes nobody can read as text.
    'archive/bundle.zip',
    'notes/scratch.unknown',
  ])('%s has none', (path) => {
    expect(hasFileViewer(path)).toBe(false);
  });
});

/**
 * `rendersAsText` answers for names the registry ROUTES to `TextRenderer`,
 * not for everything the text fallback happens to catch.
 */
describe('rendersAsText', () => {
  it.each(['access.md', 'Teams/Eng/Access.md'])('%s is routed to text', (path) => {
    expect(rendersAsText(path)).toBe(true);
  });

  it.each([
    // An ordinary document.
    'notes/readme.md',
    // The text fallback over bytes nobody can read as text.
    'archive/bundle.zip',
    'blobs/unknown.bin',
    'notes/scratch.unknown',
  ])('%s is not', (path) => {
    expect(rendersAsText(path)).toBe(false);
  });
});

describe('pickFileRenderer, of a file whose text the page does not hold', () => {
  it('keeps the viewer that reads the file itself, and is the download note for a file without one', () => {
    expect(pickFileRenderer('art/pic.png', [], 'not-text')).toBe(getFileRenderer('art/pic.png'));
    expect(pickFileRenderer('art/clip.mp4', [], 'not-text')).toBe(LegacyOfficeRenderer);
    // The same name with its text at hand is shown as text, as any file without a viewer.
    expect(pickFileRenderer('art/clip.mp4')).toBe(getFileRenderer('notes/a.unknown'));
  });

  it('is the download note for any file too large to show, a registered viewer or not', () => {
    const Component = () => null;
    expect(pickFileRenderer('art/pic.png', [], 'too-large')).toBe(LegacyOfficeRenderer);
    expect(pickFileRenderer('data/big.json', [{ extensions: ['.json'], Component }], 'too-large')).toBe(LegacyOfficeRenderer);
    expect(pickFileRenderer('art/master.psd', [{ extensions: ['.psd'], Component }], 'not-text')).toBe(Component);
  });
});

describe('LegacyOfficeRenderer', () => {
  beforeEach(() => {
    apiMock.authFetch.mockReset();
  });

  function renderLegacy(filePath: string) {
    return render(
      <WorkspaceContext.Provider
        value={{ workspaceId: 'ws-1' } as unknown as WorkspaceContextValue}
      >
        <LegacyOfficeRenderer filePath={filePath} content="" onSave={async () => {}} />
      </WorkspaceContext.Provider>,
    );
  }

  it.each([
    ['old/memo.doc', 'Word', '.docx'],
    ['old/deck.ppt', 'PowerPoint', '.pptx'],
    ['old/sheet.xls', 'Excel', '.xlsx'],
  ])('for %s: names the format, points at %s → %s, and offers Download', (path, label, modern) => {
    renderLegacy(path);
    const note = screen.getByText(/legacy .* format/);
    expect(note.textContent).toContain(label);
    expect(note.textContent).toContain(modern);
    expect(screen.getByRole('button', { name: /Download/ })).toBeInTheDocument();
    // A note, not a parse attempt: nothing was fetched.
    expect(apiMock.authFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['docs/spec.odt', 'text document'],
    ['decks/pitch.odp', 'presentation'],
    ['data/numbers.ods', 'spreadsheet'],
  ])('for the OpenDocument %s: says no preview YET and offers Download — never a convert hint (agents read these fine)', (path, kind) => {
    renderLegacy(path);
    const note = screen.getByText(/No preview for OpenDocument files yet/);
    expect(note.textContent).toContain(kind);
    expect(note.textContent).toContain('Download the file to view it');
    expect(note.textContent).not.toMatch(/[Cc]onvert/);
    expect(screen.getByRole('button', { name: /Download/ })).toBeInTheDocument();
    expect(apiMock.authFetch).not.toHaveBeenCalled();
  });
});
