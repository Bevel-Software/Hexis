/**
 * The server's event stream, for a test of something that listens to it.
 *
 * The test environment has no `EventSource`. `withServerEvents` mounts the
 * app's own `EventBusProvider` over a stand-in that keeps the listeners the
 * provider registers, and `sendServerEvent` sends one event down that
 * stream. So the code under test is driven the way the backend drives it: by
 * a message on the wire.
 *
 * Call `stubServerEvents()` in a `beforeEach`, and `vi.unstubAllGlobals()`
 * after.
 */
import type { ReactNode } from 'react';
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { EventBusProvider } from '../modules/version-control';

class FakeEventSource {
  static latest: FakeEventSource | null = null;
  private readonly listeners = new Map<string, ((e: Event) => void)[]>();
  constructor() {
    FakeEventSource.latest = this;
  }
  addEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  close() {}
  send(event: unknown) {
    const message = new MessageEvent('message', { data: JSON.stringify(event) });
    for (const fn of [...(this.listeners.get('message') ?? [])]) fn(message);
  }
}

/** Put the stand-in stream in place of the browser's. */
export function stubServerEvents(): void {
  FakeEventSource.latest = null;
  vi.stubGlobal('EventSource', FakeEventSource);
}

/** `children` under the app's event bus, listening to the stand-in stream. */
export function withServerEvents(children: ReactNode) {
  return <EventBusProvider>{children}</EventBusProvider>;
}

/** Send one event down the stream the mounted provider opened. */
export function sendServerEvent(event: { kind: string } & Record<string, unknown>): void {
  act(() => {
    FakeEventSource.latest?.send(event);
  });
}
