import { connectionOf, type ConnectionScope } from '../agent-scope/index.js';

/** Who a read is made for: what a request's credential resolved to (a `ToolAuth`'s user and connection). */
export interface ReadCaller {
  userId?: string | null;
  /**
   * What the connection may load, as the verifier resolved it on this call;
   * absent for Myself (see `ToolAuth.connection`).
   */
  connection?: ConnectionScope;
}

/** What {@link createCallerScope} is built from. */
export interface CallerScopeSources {
  /** The caller's user id → their email. */
  resolveUserEmail: (userId: string) => Promise<string | undefined>;
}

/**
 * A caller's email and the scope of their connection, for the readers of a
 * caller's manuals (the manual list, the platform manual, an inline manual),
 * so each derives them the same way. The email is resolved from the user id
 * (a bot's row for a connection made as a bot), and is undefined when there is
 * no user id or it cannot be resolved. The scope is the one the verifier
 * resolved (`connectionOf`): Myself when the credential names no bot.
 */
export function createCallerScope(
  deps: CallerScopeSources,
): (caller: ReadCaller) => Promise<{ email: string | undefined; scope: ConnectionScope }> {
  return async (caller) => {
    let email: string | undefined;
    if (caller.userId) {
      try {
        email = await deps.resolveUserEmail(caller.userId);
      } catch {
        email = undefined;
      }
    }
    return { email, scope: connectionOf(caller) };
  };
}
