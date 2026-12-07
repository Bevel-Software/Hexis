import { CommunicationProtocol } from '@utcp/sdk';

/**
 * Apply `decorate` once to every communication protocol of this process: each
 * instance registered now, and each instance a registered factory builds from
 * now on. The registry is the one the UTCP SDK documents as "the right home for
 * a registry a decorator writes into", so every client built afterwards is
 * covered without being told to be.
 *
 * Idempotent per `marker`: a protocol or factory already carrying it is left
 * alone, so installing on every registration (or every chain) is free.
 */
export function decorateEveryProtocol(marker: symbol, decorate: (protocol: CommunicationProtocol) => void): void {
  const once = (protocol: CommunicationProtocol | undefined): void => {
    const p = protocol as unknown as Record<symbol, unknown> | undefined;
    if (!protocol || !p || p[marker] === true) return;
    p[marker] = true;
    decorate(protocol);
  };
  const instances = CommunicationProtocol.communicationProtocols;
  for (const type of Object.keys(instances)) once(instances[type]);
  const factories = CommunicationProtocol.communicationProtocolFactories;
  for (const type of Object.keys(factories)) {
    const factory = factories[type];
    if (!factory) continue;
    const marked = factory as typeof factory & Record<symbol, unknown>;
    if (marked[marker] === true) continue;
    const wrapped = (() => {
      const protocol = factory();
      once(protocol);
      return protocol;
    }) as typeof factory & Record<symbol, unknown>;
    wrapped[marker] = true;
    factories[type] = wrapped;
  }
}
