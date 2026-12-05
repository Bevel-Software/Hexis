import { describe, expect, it } from 'vitest';
import { createCallerScope } from '../caller-scope.js';
import { ConnectionScope } from '../../agent-scope/index.js';

/**
 * The manual readers derive a caller's email and connection scope through
 * `createCallerScope`. The scope is the one the verifier resolved for the
 * call (`ToolAuth.connection`): Myself when there is none, the bot's when the
 * connection was made as one, and a scope that loads nothing when its bot
 * cannot be used. The email is the caller's row's: a bot's own address for a
 * connection made as a bot.
 */
const AS_BOT = ConnectionScope.asBot({ path: 'reader@agent.hexis', name: 'reader' }, ['read_file'], 'bot-reader');
const GONE = ConnectionScope.unavailable({ path: 'u-gone', name: 'a bot' }, 'It loads nothing.', 'gone');

function sources(emails: Record<string, string>, failing = new Set<string>()) {
  return {
    resolveUserEmail: async (userId: string) => {
      if (failing.has(userId)) throw new Error('the database is down');
      return emails[userId];
    },
  };
}

describe('createCallerScope', () => {
  it("answers the caller's email and Myself for a credential with no connection", async () => {
    const { email, scope } = await createCallerScope(sources({ ada: 'ada@example.com' }))({ userId: 'ada' });
    expect(email).toBe('ada@example.com');
    expect(scope.toWire()).toBeUndefined();
    expect(scope.allowsPlatformTool('read_file')).toBe(true);
  });

  it("answers the bot's own address and the connection the verifier resolved for a connection made as a bot", async () => {
    const callerScope = createCallerScope(sources({ 'u-reader': 'reader@agent.hexis' }));
    const { email, scope } = await callerScope({ userId: 'u-reader', connection: AS_BOT });
    expect(email).toBe('reader@agent.hexis');
    expect(scope).toBe(AS_BOT);
    expect(scope.allowsPlatformTool('read_file')).toBe(true);
    expect(scope.allowsPlatformTool('write_file')).toBe(false);
  });

  it('answers no email for no user id, or one whose email cannot be resolved, and keeps the connection', async () => {
    const callerScope = createCallerScope(sources({}, new Set(['bob'])));
    expect((await callerScope({ userId: null })).email).toBeUndefined();
    const failed = await callerScope({ userId: 'bob', connection: GONE });
    expect(failed.email).toBeUndefined();
    expect(failed.scope).toBe(GONE);
  });

  it('answers a scope that loads nothing for a connection whose bot cannot be used, never Myself', async () => {
    const { scope } = await createCallerScope(sources({ ada: 'ada@example.com' }))({ userId: 'ada', connection: GONE });
    expect(scope.loadsAnything()).toBe(false);
    expect(scope.allowsPlatformTool('read_file')).toBe(false);
    expect(scope.toWire()?.unavailable).toBe('It loads nothing.');
  });
});
