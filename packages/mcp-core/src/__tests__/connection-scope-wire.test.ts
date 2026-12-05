import { describe, expect, it } from 'vitest';
import { unlistedToolAnswer } from '../index.js';

/**
 * What both MCP servers answer for a tool their surface does not list: on a
 * connection made as a bot it is refused by why, never "unknown", which
 * would send the agent looking for it elsewhere.
 */
describe('unlistedToolAnswer', () => {
  it('answers unknown for a tool on a Myself connection', () => {
    expect(unlistedToolAnswer('no_such_tool', undefined)).toBe('Unknown tool "no_such_tool".');
  });

  it("refuses by the bot's name on a connection made as a bot, and with the sentence for one that cannot be used", () => {
    const asOps = { agent: { path: 'ops@agent.hexis', name: 'Ops' } };
    expect(unlistedToolAnswer('read_file', asOps)).toMatch(/acts as the bot "Ops" \(ops@agent\.hexis\)/);
    expect(unlistedToolAnswer('read_file', { ...asOps, unavailable: 'It loads nothing.' })).toBe('It loads nothing.');
  });
});
