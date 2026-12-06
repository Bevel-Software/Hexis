import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { DeletedFileNotice } from '../DeletedFileNotice';

describe('DeletedFileNotice', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops saying "a moment ago" once the minute has passed, without announcing the notice again', () => {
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
    expect(alert.closest('p')).toHaveTextContent('Foo.md was deleted from main by Dana a moment ago.');
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(alert.closest('p')).toHaveTextContent('Foo.md was deleted from main by Dana 1m ago.');
    // What a screen reader announced has not changed, so it is not read out again.
    expect(alert).toHaveTextContent(/^Foo\.md was deleted from main by Dana$/);
  });
});
