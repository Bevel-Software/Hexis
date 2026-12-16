import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { SkillFileEditor } from '../components/skill-page/SkillFileEditor';
import { WorkspaceApiError } from '../../workspace/services/workspace.api';
import type { SkillValidationDiagnostic } from '@bevel-software/platform-shared';

/**
 * The skill file editor's save gate, against the REAL shared validator (the
 * same `useSkillValidation` hook and `validateSkillFile` the app runs, with no
 * validation mock): typing pause blocks, settled errors block, a settled
 * valid edit saves, and a backend 422 keeps the typed text.
 *
 * The debounce is real too (300 ms), so "settled" below means one awaited
 * `settle()`: the same pause a person's typing would produce.
 */

const VALID = `---
name: newsletter
description: Drafts the Friday newsletter for review.
allowed-tools: slack_post_message
---
# Newsletter drafter
Collect the news and draft the letter.`;

/** The same skill with its description struck out, the blocking edit. */
const DESCRIPTION_STRUCK = VALID.replace('description: Drafts the Friday newsletter for review.\n', '');

const DIAGNOSTIC: SkillValidationDiagnostic = {
  path: 'Skills/newsletter/SKILL.md',
  field: 'name',
  code: 'name.length',
  message: 'The name is 70 characters; the standard allows 64.',
  correction: 'Shorten the name to 64 characters or fewer.',
  actual: '70',
  maximum: 64,
  line: 2,
};

function Editor({ onSubmit, onCancel }: { onSubmit: (next: string) => Promise<void>; onCancel: () => void }) {
  return (
    <SkillFileEditor
      file="Skills/newsletter/SKILL.md"
      base={VALID}
      mode="edit"
      owner="the platform team"
      repoPath="Skills/newsletter/SKILL.md"
      onCancel={onCancel}
      onSubmit={onSubmit}
    />
  );
}

async function settle() {
  // One debounce period (300 ms) plus a margin, the same pause a person's
  // typing would produce before the validator re-runs.
  await new Promise((r) => setTimeout(r, 380));
}

const saveButton = () => screen.getByRole('button', { name: 'Save' });

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('SkillFileEditor: the skill save gate', () => {
  it('blocks Save while validation is still pending, button and submit', async () => {
    const onSubmit = vi.fn<(next: string) => Promise<void>>(async () => {});
    const onCancel = vi.fn();
    render(<Editor onSubmit={onSubmit} onCancel={onCancel} />);
    const textarea = screen.getByRole('textbox', { name: 'Edit Skills/newsletter/SKILL.md' });

    // Strike the description and reach for Save before the typing pause has
    // run: the button is disabled and the click submits nothing.
    fireEvent.change(textarea, { target: { value: DESCRIPTION_STRUCK } });
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(onSubmit).not.toHaveBeenCalled();

    // Once the pause settles, the error is named and the gate stays shut.
    await settle();
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(onSubmit).not.toHaveBeenCalled();
    const banner = screen.getByRole('alert');
    expect(banner.textContent).toContain('description');
  });

  it('saves a settled valid edit, exact text through', async () => {
    const onSubmit = vi.fn<(next: string) => Promise<void>>(async () => {});
    const onCancel = vi.fn();
    render(<Editor onSubmit={onSubmit} onCancel={onCancel} />);
    const textarea = screen.getByRole('textbox', { name: 'Edit Skills/newsletter/SKILL.md' });

    const edited = VALID.replace('Collect the news', 'Collect and file the news');
    fireEvent.change(textarea, { target: { value: edited } });
    await settle();

    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(edited);
  });

  it('a backend 422 refusal keeps the typed text and lists the structured rules', async () => {
    const onSubmit = vi.fn<(next: string) => Promise<void>>(async () => {
      throw new WorkspaceApiError(422, 'The save was blocked; nothing changed.', [DIAGNOSTIC]);
    });
    const onCancel = vi.fn();
    render(<Editor onSubmit={onSubmit} onCancel={onCancel} />);
    const textarea = screen.getByRole('textbox', { name: 'Edit Skills/newsletter/SKILL.md' });

    const edited = VALID.replace('Collect the news', 'Collect and file the news');
    fireEvent.change(textarea, { target: { value: edited } });
    await settle();
    fireEvent.click(saveButton());

    // The refusal's own prose names the blocked operation and the outcome.
    const banner = await screen.findAllByRole('alert');
    expect(banner.some((b) => b.textContent?.includes('The save was blocked; nothing changed.'))).toBe(true);
    // The rule's field, line, message and correction are on the record.
    const text = banner.map((b) => b.textContent ?? '').join('\n');
    expect(text).toContain('line 2');
    expect(text).toContain('Shorten the name to 64 characters or fewer.');
    // The corrections apply to work that is still there.
    expect(textarea).toHaveValue(edited);
    // A refused save leaves the editor usable: not stuck busy.
    expect(saveButton()).toBeEnabled();
  });
});
