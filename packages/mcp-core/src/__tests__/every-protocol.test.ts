import { afterEach, describe, expect, it } from 'vitest';
import { CommunicationProtocol } from '@utcp/sdk';
import { installBinaryResponses } from '../binary-responses.js';
import { decorateEveryProtocol } from '../every-protocol.js';
import { installGetHasNoBody } from '../get-has-no-body.js';

/**
 * Several decorators are installed in turn at every registration, so the
 * factory each one wraps is usually another decorator's wrapper. A factory is
 * still wrapped once per decorator, however many registrations follow.
 */

const TYPE = 'every-protocol-test';
const factories = CommunicationProtocol.communicationProtocolFactories;
const fakeProtocol = (): CommunicationProtocol => ({}) as unknown as CommunicationProtocol;

afterEach(() => {
  delete factories[TYPE];
});

describe('decorateEveryProtocol', () => {
  it('wraps a factory once per decorator, however often the decorators are installed in turn', () => {
    const first = Symbol('first');
    const second = Symbol('second');
    const ran: string[] = [];
    let built = 0;
    factories[TYPE] = () => {
      built += 1;
      return fakeProtocol();
    };
    const install = (): void => {
      decorateEveryProtocol(first, () => ran.push('first'));
      decorateEveryProtocol(second, () => ran.push('second'));
    };

    install();
    const settled = factories[TYPE]!;
    for (let i = 0; i < 25; i += 1) install();

    expect(factories[TYPE]).toBe(settled);
    settled();
    expect(built).toBe(1);
    expect(ran).toEqual(['first', 'second']);
  });

  it('holds for the two installed at every registration', () => {
    factories[TYPE] = fakeProtocol;
    const install = (): void => {
      installGetHasNoBody();
      installBinaryResponses();
    };

    install();
    const settled = factories[TYPE]!;
    for (let i = 0; i < 25; i += 1) install();

    expect(factories[TYPE]).toBe(settled);
  });
});
