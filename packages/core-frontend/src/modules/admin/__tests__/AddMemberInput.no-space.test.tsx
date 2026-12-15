import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { configureSpaces, firstSpaces } from '../../../__tests__/space-addresses';
import { AddMemberInput, SUGGEST_DEBOUNCE_MS } from '../components/AddMemberInput';

/**
 * A deployment with no space has no repository and so no workspace to ask
 * for suggestions: typing must not send `/api/workspace//access/suggest`.
 */

const asked: string[] = [];

function Harness() {
  const [value, setValue] = useState('');
  return <AddMemberInput value={value} onValueChange={setValue} onSubmit={() => {}} exclude={[]} inputLabel="Member email" busy={false} />;
}

beforeEach(() => {
  asked.length = 0;
  configureSpaces([]);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      asked.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return new Response(JSON.stringify({ roles: [], groups: [], people: [], peopleWithheld: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  configureSpaces(firstSpaces());
});

describe('AddMemberInput on a deployment with no space', () => {
  it('sends no suggest request to an empty workspace id', async () => {
    render(<Harness />);
    await userEvent.type(screen.getByRole('combobox', { name: 'Member email' }), 'alice');
    await new Promise((resolve) => setTimeout(resolve, SUGGEST_DEBOUNCE_MS + 150));
    expect(asked.filter((u) => u.includes('/api/workspace//'))).toEqual([]);
  });
});
