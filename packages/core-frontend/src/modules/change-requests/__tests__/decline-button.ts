import { act, screen } from '@testing-library/react';

/**
 * The change request dialog's "Decline this file" button, once the render
 * that showed it has settled. The dialog disarms Decline in an effect that
 * follows a newly selected file. A press sent before that effect has run is
 * queued ahead of it and undone by it: a person cannot press that fast, a
 * test can, depending on which timer the machine runs first. Flushing the
 * effects first makes the press the later of the two, every time.
 */
export async function declineButton(): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name: 'Decline this file' });
  await act(async () => {});
  return button;
}
