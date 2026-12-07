import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { DeletedFileNotice } from '../DeletedFileNotice';

describe('DeletedFileNotice', () => {
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  const withEdits = () =>
    render(
      <DeletedFileNotice
        fileName="Foo.md"
        branch="main"
        deletedBy={{ name: 'Dana', at: Date.now() }}
        edits="my new paragraph"
        onClose={() => {}}
      />,
    );
  const copyEdits = () => fireEvent.click(screen.getByRole('button', { name: 'Copy edits' }));

  it('announces a second Copy edits again instead of staying silent', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    withEdits();
    await act(async () => copyEdits());
    expect(screen.getByRole('status')).toHaveTextContent('Edits copied.');
    // The second copy clears the status before the clipboard answers, so the
    // live region changes and "Edits copied." is read out again.
    act(() => copyEdits());
    expect(screen.getByRole('status')).toHaveTextContent(/^$/);
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent('Edits copied.');
  });

  it('never lets a slow refusal overwrite a later copy that landed', async () => {
    let refuseFirst!: (e: Error) => void;
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockImplementationOnce(() => new Promise((_, reject) => { refuseFirst = reject; }))
      .mockImplementationOnce(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    withEdits();
    act(() => copyEdits());
    await act(async () => copyEdits());
    expect(screen.getByRole('status')).toHaveTextContent('Edits copied.');
    await act(async () => refuseFirst(new Error('denied')));
    expect(screen.getByRole('status')).toHaveTextContent('Edits copied.');
  });

  it('stops saying "just now" once the minute has passed, without announcing the notice again', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
    render(
      <DeletedFileNotice
        fileName="Foo.md"
        branch="main"
        deletedBy={{ name: 'Dana', at: Date.now() }}
        edits={null}
        onClose={() => {}}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.closest('p')).toHaveTextContent('Foo.md was deleted from main by Dana just now.');
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(alert.closest('p')).toHaveTextContent('Foo.md was deleted from main by Dana 1m ago.');
    // What a screen reader announced has not changed, so it is not read out again.
    expect(alert).toHaveTextContent(/^Foo\.md was deleted from main by Dana$/);
  });
});
