import { act, renderHook, render } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVisibleRefetch } from '../useVisibleRefetch';

function visibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useVisibleRefetch', () => {
  it('debounces a visible burst into one refetch', () => {
    const refetch = vi.fn();
    const { result } = renderHook(() => useVisibleRefetch(refetch, 250));
    act(result.current);
    act(() => vi.advanceTimersByTime(200));
    act(result.current);
    act(() => vi.advanceTimersByTime(249));
    expect(refetch).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('refetches once after three hidden schedules become visible', () => {
    const refetch = vi.fn();
    const { result } = renderHook(() => useVisibleRefetch(refetch, 250));
    visibility('hidden');
    act(() => { result.current(); result.current(); result.current(); });
    act(() => vi.advanceTimersByTime(1000));
    expect(refetch).not.toHaveBeenCalled();
    visibility('visible');
    visibility('visible');
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('checks visibility when the timer fires', () => {
    const refetch = vi.fn();
    const { result } = renderHook(() => useVisibleRefetch(refetch, 250));
    act(result.current);
    visibility('hidden');
    act(() => vi.advanceTimersByTime(250));
    expect(refetch).not.toHaveBeenCalled();
    visibility('visible');
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('cancels an older timer when a hidden event refetches on visibility', () => {
    const refetch = vi.fn();
    const { result } = renderHook(() => useVisibleRefetch(refetch, 250));
    act(result.current);
    visibility('hidden');
    act(result.current);
    visibility('visible');
    expect(refetch).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(250));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('uses the latest callback without changing schedule identity', () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { result, rerender } = renderHook(({ refetch }) => useVisibleRefetch(refetch, 250), { initialProps: { refetch: first } });
    const schedule = result.current;
    act(schedule);
    rerender({ refetch: latest });
    expect(result.current).toBe(schedule);
    act(() => vi.advanceTimersByTime(250));
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it('runs the callback of the commit when an event fires before paint', () => {
    // Layout effects run after commit and before paint and passive effects, so
    // a timer firing there stands in for any event in that window: it must
    // read the callback of the commit just made, not the previous one.
    const first = vi.fn();
    const latest = vi.fn();
    let fire = false;
    let schedule: (delay?: number) => void = () => {};
    function Harness({ refetch }: { refetch: () => void }) {
      schedule = useVisibleRefetch(refetch, 250);
      useLayoutEffect(() => {
        if (fire) vi.advanceTimersByTime(250);
      });
      return null;
    }
    const view = render(<Harness refetch={first} />);
    act(() => schedule());
    fire = true;
    view.rerender(<Harness refetch={latest} />);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it('cancels a timer and removes the visibility listener on unmount', () => {
    const refetch = vi.fn();
    const remove = vi.spyOn(document, 'removeEventListener');
    const { result, unmount } = renderHook(() => useVisibleRefetch(refetch, 250));
    act(result.current);
    visibility('hidden');
    act(result.current);
    unmount();
    expect(remove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    visibility('visible');
    act(() => vi.advanceTimersByTime(250));
    expect(refetch).not.toHaveBeenCalled();
  });
});
