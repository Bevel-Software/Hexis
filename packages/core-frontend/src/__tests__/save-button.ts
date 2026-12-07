import { screen, waitFor, within } from '@testing-library/react';

/**
 * The Save a test presses: the first-run screen's one "Save and continue",
 * or on the Deployment page the Save of the row named (the Knowledge row,
 * unless said otherwise), which sends that row's edits only. Found by role
 * and name, as a reader finds it, so the setup and settings suites share it
 * without reaching into either module.
 */
export function saveButton(row = 'Knowledge, skills & tools'): HTMLElement {
  return (
    screen.queryByRole('button', { name: 'Save and continue' }) ??
    within(screen.getByRole('form', { name: row })).getByRole('button', { name: 'Save' })
  );
}

/** `saveButton`, once the form has rendered. */
export function findSaveButton(row?: string): Promise<HTMLElement> {
  return waitFor(() => saveButton(row));
}
