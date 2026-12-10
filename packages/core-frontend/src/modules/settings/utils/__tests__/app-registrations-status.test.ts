import { describe, expect, it } from 'vitest';
import type { AppRegistration } from '../../services/app-registrations.api';
import { canExtend, closedStatus, displayName, secretLine } from '../app-registrations-status';

/** Specification Requirements 5 and 7, line by line. */

const NOW = new Date('2026-12-07T12:00:00Z').getTime();
const DAY = 24 * 60 * 60_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

function reg(over: Partial<AppRegistration> & { name: string | null }): AppRegistration {
  return {
    clientId: `id-${over.name ?? 'none'}`,
    createdAt: at(-40),
    secretExpiresAt: at(200),
    people: 0,
    lastUsedAt: null,
    forCopilot: true,
    ...over,
  };
}
const ready = (...registrations: AppRegistration[]) => ({ status: 'ready' as const, registrations });

describe('the closed row’s status, first case that applies', () => {
  it('says it could not load, in red, before anything else', () => {
    expect(closedStatus({ status: 'error' }, NOW)).toEqual({ text: 'Could not load', danger: true });
  });

  it('says nothing while it loads', () => {
    expect(closedStatus({ status: 'loading' }, NOW)).toBeNull();
  });

  it('names one expired secret and how many people it stops, in red, over one expiring soon', () => {
    const list = ready(reg({ name: 'Soon', secretExpiresAt: at(3) }), reg({ name: 'Acme Copilot', secretExpiresAt: at(-5), people: 14 }));
    expect(closedStatus(list, NOW)).toEqual({ text: 'Secret expired: Acme Copilot fails for 14\u00a0people', danger: true });
  });

  it('says only that it fails when nobody uses the expired one', () => {
    expect(closedStatus(ready(reg({ name: 'Idle', secretExpiresAt: at(-1) })), NOW)!.text).toBe('Secret expired: Idle fails');
  });

  it('counts several expired secrets and the people across them', () => {
    const list = ready(
      reg({ name: 'A', secretExpiresAt: at(-1), people: 3 }),
      reg({ name: 'B', secretExpiresAt: at(-9), people: 4 }),
    );
    expect(closedStatus(list, NOW)).toEqual({ text: '2 secrets expired: their apps fail for 7\u00a0people', danger: true });
  });

  it('puts a dot before one secret inside 30 days, and counts several', () => {
    expect(closedStatus(ready(reg({ name: 'Acme Copilot (test)', secretExpiresAt: at(12.5) })), NOW)).toEqual({
      text: 'Acme Copilot (test): secret expires in 12\u00a0days',
      waits: true,
    });
    expect(closedStatus(ready(reg({ name: 'A', secretExpiresAt: at(30) }), reg({ name: 'B', secretExpiresAt: at(1) })), NOW)).toEqual({
      text: '2 secrets expire soon',
      waits: true,
    });
  });

  it('names the newest and counts the rest when all are well, or the one alone', () => {
    expect(closedStatus(ready(reg({ name: 'Newest' }), reg({ name: 'B' }), reg({ name: 'C' })), NOW)).toEqual({
      text: 'Newest and 2 more',
    });
    expect(closedStatus(ready(reg({ name: 'Only' })), NOW)).toEqual({ text: 'Only' });
    // A registration without a name is named by its client ID.
    expect(closedStatus(ready(reg({ name: null, clientId: 'c-123' })), NOW)).toEqual({ text: 'c-123' });
  });

  it('says it is optional when nothing is registered', () => {
    expect(closedStatus(ready(), NOW)).toEqual({ text: 'Optional, no apps registered' });
  });
});

describe('the line under a registration', () => {
  it('words each state of the secret', () => {
    // By the moment handed in, never the clock's: these read the same on any day.
    expect(secretLine(reg({ name: 'x', secretExpiresAt: at(-5), people: 14 }), NOW)).toBe(
      'Secret expired 5d ago, the 14\u00a0people who use it cannot sign\u00a0in',
    );
    expect(secretLine(reg({ name: 'x', secretExpiresAt: at(-5) }), NOW)).toBe('Secret expired 5d ago');
    expect(secretLine(reg({ name: 'x', secretExpiresAt: at(-5), people: 1 }), NOW)).toBe(
      'Secret expired 5d ago, the 1\u00a0person who uses it cannot sign\u00a0in',
    );
    // Long ago, it is a date: also by the moment handed in.
    expect(secretLine(reg({ name: 'x', secretExpiresAt: at(-400) }), NOW)).toBe(
      `Secret expired ${new Date(at(-400)).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`,
    );
    expect(secretLine(reg({ name: 'x', secretExpiresAt: at(12.2) }), NOW)).toBe('Secret expires in 12\u00a0days');
    expect(secretLine(reg({ name: 'x', secretExpiresAt: at(1.5) }), NOW)).toBe('Secret expires tomorrow');
    expect(secretLine(reg({ name: 'x', secretExpiresAt: at(0.5) }), NOW)).toBe('Secret expires today');
    expect(secretLine(reg({ name: 'x', secretExpiresAt: at(200) }), NOW)).toMatch(/^Secret expires \w+ \d+, 2027$/);
    expect(secretLine(reg({ name: 'x', secretExpiresAt: null }), NOW)).toBe('Secret does not expire');
  });

  it('offers Extend only where the secret has expired or expires within 30 days', () => {
    expect(canExtend(reg({ name: 'x', secretExpiresAt: at(-100) }), NOW)).toBe(true);
    expect(canExtend(reg({ name: 'x', secretExpiresAt: at(30) }), NOW)).toBe(true);
    expect(canExtend(reg({ name: 'x', secretExpiresAt: at(31) }), NOW)).toBe(false);
    expect(canExtend(reg({ name: 'x', secretExpiresAt: null }), NOW)).toBe(false);
  });

  it('names a registration by its client ID when it has no name', () => {
    expect(displayName({ name: '  ', clientId: 'abc' })).toBe('abc');
    expect(displayName({ name: 'Named', clientId: 'abc' })).toBe('Named');
  });
});
