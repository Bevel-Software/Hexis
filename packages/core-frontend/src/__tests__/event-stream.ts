// The server's event stream, for a suite that drives a component with server
// events: a composition fixture standing in for the browser's `EventSource`
// under the real `EventBusProvider`, so a suite of any module mounts the
// provider the app mounts and sends an event the way the backend does, as a
// message on the wire, instead of building its own bus out of version
// control's context file.

import { vi } from 'vitest';
import type { VersionControlEventPayload } from '@bevel-software/platform-shared';

/** Keeps the listeners the provider registers, and hands them a message. */
class StandInEventSource {
  static latest: StandInEventSource | null = null;
  private readonly listeners = new Map<string, ((e: Event) => void)[]>();
  constructor() {
    StandInEventSource.latest = this;
  }
  addEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  close() {}
  deliver(data: string) {
    const message = new MessageEvent('message', { data });
    for (const fn of [...(this.listeners.get('message') ?? [])]) fn(message);
  }
}

export interface EventStream {
  /**
   * Sends one event down the stream the mounted `EventBusProvider` opened.
   * It reaches the subscribers before this returns, so a caller wraps it in
   * `act` like any other state change.
   */
  emit(event: VersionControlEventPayload): void;
}

/**
 * What the server answers to a request the page makes while the stream is up,
 * given the request's path and query. Returning nothing leaves the request to
 * the stand-in, which answers 200.
 */
export type ServerAnswer = (url: string, init?: RequestInit) => Response | undefined;

/**
 * Puts the stand-in in `EventSource`'s place, and answers the page's requests
 * (the provider's focus requests among them), until `vi.unstubAllGlobals()`.
 * Call it before the render, and mount `EventBusProvider` (from
 * `modules/version-control`) around what is rendered. A suite whose page asks
 * the server for something after an event (a re-read of the changed file)
 * passes `server` to answer it the way the backend would.
 */
export function standInEventStream(server?: ServerAnswer): EventStream {
  StandInEventSource.latest = null;
  vi.stubGlobal('EventSource', StandInEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return server?.(url, init) ?? new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
    }),
  );
  let sent = 0;
  return {
    emit(event) {
      const source = StandInEventSource.latest;
      if (!source) throw new Error('No EventBusProvider is mounted: nothing has opened the event stream.');
      source.deliver(JSON.stringify({ id: ++sent, ts: new Date().toISOString(), ...event }));
    },
  };
}
