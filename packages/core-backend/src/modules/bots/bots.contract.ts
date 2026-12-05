/**
 * Bots: identities of their own, granted like a person and connected as by
 * choice.
 *
 * A bot is a row of the users table marked as a bot (`users.bot_id`), with an
 * address of its own, `<id>@agent.hexis`. It is granted access by that
 * address wherever a person can be, so the code that judges access, keeps
 * secrets and tool sign-ins, records authors and writes the audit log serves
 * it as it serves a person. What keeps a bot from being a person is a short
 * list of refusals at the places that decide each thing: it cannot sign in,
 * holds no role and is no admin. It is part of "everyone" like any account,
 * and holds the built-in `Agents` principal on top, so one line
 * (`deny Agents`) keeps every bot out. It changes access as any account does, judged by its
 * own grants.
 *
 * Core owns the mechanism and none of the bots: which bots exist, what
 * defines one and who may act as it are the distribution's
 * ({@link IBotDirectory}, `CorePorts.bots`). Core's own default supplies none
 * ({@link noBots}), and a deployment without bots behaves as before they
 * existed.
 */

/**
 * The bots' domain, fixed: every bot's address is `<id>@agent.hexis`. Not a
 * domain anyone can own, so nothing can be mailed to a bot. It is read
 * through {@link IBotAddresses.domain}, so a later change of it has one
 * place to start from.
 */
export const DEFAULT_BOTS_DOMAIN = 'agent.hexis';

/**
 * One definition of a bot, as the distribution reads it. Two definitions may
 * share an id: the first one the directory lists is the bot and the later
 * ones are skipped with a warning, the rule skills and tools follow.
 */
export interface BotDefinition {
  /** The bot's id: the local part of its address, and what its users row is keyed by. */
  id: string;
  /** Its name, as the "Connect as" choice shows it. */
  name: string;
  /** One line saying what it does; empty when it has none. */
  description: string;
  /**
   * What defines it, in the distribution's own terms (for the Bevel platform,
   * the path of its `.agent` file). Core never interprets it: it names a
   * skipped duplicate in the warning, and is handed back to
   * {@link IBotDirectory.mayActAs}.
   */
  source: string;
  /** Why the definition cannot be used (it is not valid), in one short phrase; null when it can. */
  problem: string | null;
  /** The platform tools a connection made as the bot is offered; null for all of them. */
  platformTools: readonly string[] | null;
}

/**
 * The distribution's bots: the port core reads them through. Who may act as
 * a bot is asked on every call. The definitions are read on every call too,
 * unless the directory answers {@link IBotDirectory.revision}: then core keeps
 * what it read for as long as that answer stays the same.
 */
export interface IBotDirectory {
  /**
   * Every definition the distribution reads, duplicates included, in a fixed
   * order of precedence the distribution chooses (for files: the folder bots
   * belong in first, then by path): the first definition of an id is the bot,
   * so the order must not depend on how a listing happened to come back.
   * Rejects when they cannot be listed at all; that is a failed listing,
   * never an empty one.
   */
  definitions(): Promise<readonly BotDefinition[]>;
  /**
   * A value that differs whenever the definitions may differ (for files in a
   * repository: the commit they are read from). Each server-worker keeps the
   * definitions it read under the value it was given, and reads them again
   * only when asked under another, so a call costs one cheap question instead
   * of a listing. Null, or absent: nothing is kept, and every call lists.
   */
  revision?(): Promise<string | null>;
  /**
   * Whether the holder of `actorEmail` may act as the bot `definition`
   * defines: only when they may WRITE what defines it. `actorEmail` is a
   * person's address or another bot's: a bot acts as another bot under the
   * same rule as a person.
   */
  mayActAs(actorEmail: string, definition: BotDefinition): Promise<boolean>;
  /**
   * The id of the bot that a connection made "as an agent" before bots
   * existed, and recorded as `agentPath`, is now made as; null when no bot
   * stands for that path. Absent: no recorded path stands for a bot.
   */
  botIdForAgentPath?(agentPath: string): Promise<string | null>;
}

/** Core's own directory: no bot at all. */
export function noBots(): IBotDirectory {
  return {
    definitions: async () => [],
    mayActAs: async () => false,
  };
}

/**
 * Which addresses are bots', asked synchronously wherever access is decided
 * (the access module owns the question; `BotAddressBook` answers it). An
 * address is canonical (lower case, trimmed) on the way in.
 */
export interface IBotAddresses {
  /** Whether `email` is a bot's address. */
  isBot(email: string): boolean;
  /** The bots' domain. */
  domain(): string;
}

/**
 * The address book as the bot service keeps it: the one object the access
 * and auth modules ask ({@link IBotAddresses}), which the service fills from
 * the bots' rows. The composition root makes it and hands the same one to
 * all three.
 */
export interface IBotAddressBook extends IBotAddresses {
  /** Replace what the book holds with the addresses of the bots `botIds`. */
  replace(botIds: readonly string[]): void;
}

/** A bot as the "Connect as" choice offers it. */
export interface BotChoice {
  /** The bot's id; what a connection asks to be made as. */
  id: string;
  name: string;
  description: string;
  /** Its address, `<id>@<domain>`. */
  address: string;
  /** Why it cannot be chosen, in one short phrase; null when it can. A disabled choice is still listed. */
  unavailable: string | null;
}

/**
 * Whom a credential's connection is made as, as recorded on it: a bot's row,
 * a path recorded before bots existed, or neither (Myself).
 */
export interface ConnectionChoice {
  /** The bot's users row; null for Myself. */
  botUserId: string | null;
  /** A legacy "as an agent" path; looked up through the directory on every call. */
  agentPath: string | null;
}

/** A person or a bot, by row and address. */
export interface Principal {
  id: string;
  email: string;
}

/**
 * What a connection acts as for one call, resolved from its credential's
 * {@link ConnectionChoice} on that call:
 *  - `myself`: the person who made it, as before bots existed;
 *  - `bot`: the bot's row (every check is judged for `actor`), with the
 *    person who made the connection kept as `madeBy`;
 *  - `unavailable`: the bot cannot be used or the person may no longer act
 *    as it; the connection loads nothing and `sentence` says why. Never the
 *    person's access.
 */
export type ResolvedConnection =
  | { kind: 'myself' }
  | {
      kind: 'bot';
      actor: Principal;
      madeBy: Principal;
      bot: { id: string; name: string };
      platformTools: readonly string[] | null;
    }
  | {
      kind: 'unavailable';
      /**
       * The bot the connection was made as, as far as it may be told. Three cases:
       *  - the bot exists and its maker may act as it, but it cannot be used:
       *    `id` is the bot's id and `name` its name;
       *  - no bot answers to the connection any more, or its maker may no
       *    longer act as it: `id` is what the connection names (the bot's
       *    users row id, or a legacy agent path) and `name` a fixed label
       *    that names no bot;
       *  - one connection of a list could not be judged
       *    (`resolveConnections`): `id` is what the connection names, or
       *    `unknown`, and `name` the legacy path, or "a bot".
       */
      bot: { id: string; name: string };
      /** The one sentence the connection answers with. */
      sentence: string;
      /** The same in a few words, for a list of connections ("you may no longer edit this bot"). */
      reason: string;
    };

/**
 * The bots mechanism, as the rest of core asks it. Implemented by
 * `BotService`; a service another module needs arrives as this contract.
 */
export interface IBots {
  /** The address book the access module decides with. */
  readonly addresses: IBotAddresses;
  /**
   * The bots `actorEmail` may act as, by name, with the ones that cannot be
   * used listed disabled. Rejects when the bots cannot be listed.
   */
  choicesFor(actorEmail: string): Promise<BotChoice[]>;
  /**
   * The bot `botId`'s row when `actorEmail` may act as it and it is usable;
   * else null — ONE answer for a bot that does not exist, one that cannot be
   * used and one the actor may not act as, so a refusal discloses none of
   * them.
   */
  actAs(actorEmail: string, botId: string): Promise<(Principal & { botId: string; name: string }) | null>;
  /** Resolve what a connection made by `maker` with `choice` acts as, now. */
  resolveConnection(maker: Principal, choice: ConnectionChoice): Promise<ResolvedConnection>;
  /**
   * The same for a LIST of connections, against one look at the bots: what
   * a list of connections shows, so the bots are listed once, not once per
   * connection.
   * A connection that cannot be judged is answered `unavailable` with that
   * reason, and the others are answered as usual. Rejects only when the
   * bots cannot be listed at all.
   */
  resolveConnections(requests: readonly { maker: Principal; choice: ConnectionChoice }[]): Promise<ResolvedConnection[]>;
}
