import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { logger } from '../../shared/logging.js';
import { canonicalEmail } from '../../shared/email-identity.js';
import { dedupeById } from '../../shared/frontmatter-id.js';
import type { Database } from '../database/index.js';
import type { ISignal, SignalTopic } from '../../contracts/state/index.js';
import { users } from '../database/index.js';
import { botAddress } from './bot-address-book.js';
import {
  type BotChoice,
  type BotDefinition,
  type ConnectionChoice,
  type IBotAddressBook,
  type IBotDirectory,
  type IBots,
  type Principal,
  type ResolvedConnection,
} from './bots.contract.js';

const log = logger('bots');

/**
 * Published by the server-worker that made, retired, brought back or renamed
 * a bot's row. Every other worker reads the rows again into its own copy (and
 * so its address book), so a bot made on one worker is a bot on all of them.
 */
export const BOTS_CHANGED: SignalTopic<null> = { name: 'bots-changed' };

/** A bot id that can be the local part of an address: lowercase letters, digits, dots, hyphens and underscores. */
const BOT_ID = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

/**
 * THE sentence a connection made as a bot answers with when the bot does not
 * exist for its maker: it is gone, or they may no longer act as it. One
 * sentence for both, and no name in it, so it discloses neither, nor what the
 * bot is called now.
 */
export const GONE_SENTENCE =
  'This connection was made as a bot that no longer exists or that you may no longer act as, ' +
  'so it loads nothing. Make a new connection as yourself or as a bot you may act as.';

/** What a connection whose bot is gone for its maker is called: nothing read from the bot. */
const GONE_LABEL = 'a bot';

/** The few words a list of connections shows for a connection whose bot is gone for its maker. */
export const GONE_REASON = 'you may no longer edit this bot';

/** A connection of a list whose bot could not be judged just now: the rest of the list still loads. */
export const COULD_NOT_CHECK_REASON = 'could not be checked';

/** The sentence for a bot its maker may act as but which cannot be used. */
export function unusableSentence(label: string, problem: string): string {
  return `This connection was made as the bot "${label}", which cannot be used (${problem}), so it loads nothing until that is fixed.`;
}

interface BotRow {
  id: string;
  botId: string;
  email: string;
  name: string;
  retiredAt: Date | null;
}

/**
 * The bots mechanism: keeps a users row for every bot the distribution names
 * (created when first named, retired when no longer named, brought back when
 * named again), answers who may act as which bot, and resolves what a
 * connection acts as on every call. Core owns this and none of the bots: the
 * definitions come from the distribution's {@link IBotDirectory}.
 */
export class BotService implements IBots {
  // eslint-disable-next-line bevel/no-worker-local-state -- a copy of the bots' rows, read from the users table whenever the definitions are read and read again on every worker when one changes them (BOTS_CHANGED)
  private rows = new Map<string, BotRow>();
  // The definitions this worker read, kept under the directory's own revision
  // and never by time: a call under another revision reads them again, so no
  // worker answers from definitions older than the revision it was just given.
  private kept: { revision: string; byId: Map<string, BotDefinition> } | null = null;
  /** The read or change of the rows this worker started last; see {@link oneAtATime}. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: Database,
    private readonly directory: IBotDirectory,
    /**
     * The address book this service keeps current. Injected so the access
     * module, built before the distribution's directory can be, decides with
     * the very book this service fills: the composition root passes the book
     * it gives access and auth, and `core/__tests__/bot-check-wired.test.ts`
     * checks that it does.
     */
    readonly addresses: IBotAddressBook,
    /**
     * The deployment's signal (`contracts/state`): a change to the rows made
     * here is published, and one made on another worker is read here. Absent
     * (a suite, a single worker), the rows are this object's own.
     */
    private readonly signal?: ISignal,
    /**
     * The handle the rows are READ through, when it is not `db`: the state
     * services' own, whose statements have a time limit, as the settings
     * service reads through it. A re-read after another worker's change then
     * fails within that limit when the database does not answer, and is made
     * again, instead of waiting for as long as the database says nothing.
     */
    private readonly readThrough: Database = db,
  ) {
    // Read again when another worker changed the rows, when a change may have
    // been missed, and again until it can be when a read failed.
    signal?.follow(BOTS_CHANGED, () => this.load());
  }

  /**
   * The definitions by id, as every call judges against them. When the
   * directory answers a revision, what this worker read under it is answered
   * again without a listing or a database read, and a call under another
   * revision syncs; the rows in between stay current through BOTS_CHANGED.
   * Without a revision every call syncs.
   */
  private async current(): Promise<Map<string, BotDefinition>> {
    const kept = await this.keptNow();
    if (kept) return kept;
    // In turn with every other read and change: the revision is asked again
    // there (a call ahead in the line may have read this very revision), and
    // what is listed is kept under the revision asked just before listing.
    return this.oneAtATime(async () => (await this.keptNow()) ?? this.listAndReconcile());
  }

  /** What this worker keeps, when it was read under the revision the directory answers now; null otherwise. */
  private async keptNow(): Promise<Map<string, BotDefinition> | null> {
    const revision = (await this.directory.revision?.()) ?? null;
    return revision !== null && this.kept?.revision === revision ? this.kept.byId : null;
  }

  /**
   * List the definitions and bring the rows in line with them, as one step
   * of the line ({@link oneAtATime}): a listing is never reconciled after a
   * later one's, so an older listing cannot bring back a bot a newer one
   * retired.
   */
  private async listAndReconcile(): Promise<Map<string, BotDefinition>> {
    const revision = (await this.directory.revision?.()) ?? null;
    const byId = firstById(await this.directory.definitions());
    await this.reconcile(byId);
    this.kept = revision === null ? null : { revision, byId };
    return byId;
  }

  /**
   * Read the bots' rows into the address book. Call once at boot, before
   * anything is decided; {@link sync} keeps it current afterwards.
   */
  async load(): Promise<void> {
    await this.oneAtATime(async () => {
      this.rows = await this.readRows();
      this.refreshAddresses();
    });
  }

  /**
   * Run `work` after every read and change of the rows this worker already
   * started, never beside one. A read asked for by another worker's change
   * and a sync of this worker's own then land in the order they ran in, so a
   * read that began before a row was made cannot put its older answer over
   * the sync that made it (the row would be missing from the address book,
   * and its bot judged as a person).
   */
  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const run = this.last.then(work, work);
    this.last = run.catch(() => undefined);
    return run;
  }

  /** The bots' rows as the database has them now. */
  private async readRows(): Promise<Map<string, BotRow>> {
    const rows = await this.readThrough
      .select({ id: users.id, botId: users.botId, email: users.email, name: users.name, retiredAt: users.botRetiredAt })
      .from(users)
      .where(isNotNull(users.botId));
    return new Map(rows.map((r) => [r.botId as string, { ...r, botId: r.botId as string }]));
  }

  /**
   * Bring the rows in line with the distribution's definitions: a row for
   * every id it names (made the first time, brought back if it was retired,
   * renamed when its name changed), and every row it no longer names
   * retired, never deleted. Rejects when the definitions cannot be listed;
   * a failed listing retires nothing. Answers the definitions by id, a
   * duplicated id held by the first definition listed.
   */
  async sync(): Promise<Map<string, BotDefinition>> {
    return this.oneAtATime(() => this.listAndReconcile());
  }

  /** Bring the rows in line with the definitions `grouped`; see {@link sync}. */
  private async reconcile(grouped: Map<string, BotDefinition>): Promise<void> {
    // The rows as the database has them now: another process may have made,
    // retired or renamed a bot since this one last looked.
    this.rows = await this.readRows();
    const now = new Date();
    let changed = false;
    try {
      for (const [id, def] of grouped) {
        if (!BOT_ID.test(id)) continue;
        const name = def.name.trim() || id;
        const row = this.rows.get(id);
        if (!row) {
          const address = botAddress(id);
          const [made] = await this.db
            .insert(users)
            .values({ email: address, emailBidx: address, name, botId: id })
            .onConflictDoNothing()
            .returning({ id: users.id, email: users.email, name: users.name });
          if (made) {
            changed = true;
            this.rows.set(id, { id: made.id, botId: id, email: made.email, name: made.name, retiredAt: null });
            log.info(`bot "${id}" has a row of its own now`);
          } else {
            // Another replica made it, or a PERSON holds the address: read what is there.
            const [existing] = await this.db
              .select({ id: users.id, botId: users.botId, email: users.email, name: users.name, retiredAt: users.botRetiredAt })
              .from(users)
              .where(eq(users.botId, id))
              .limit(1);
            if (existing) this.rows.set(id, { ...existing, botId: id });
          }
          continue;
        }
        if (row.retiredAt || row.name !== name) {
          await this.db
            .update(users)
            .set({ botRetiredAt: null, name, updatedAt: now })
            .where(eq(users.id, row.id));
          changed = true;
          if (row.retiredAt) log.info(`bot "${id}" is back, with the grants its address still has`);
          this.rows.set(id, { ...row, retiredAt: null, name });
        }
      }
      for (const row of this.rows.values()) {
        if (grouped.has(row.botId) || row.retiredAt) continue;
        await this.db
          .update(users)
          .set({ botRetiredAt: now, updatedAt: now })
          .where(and(eq(users.id, row.id), isNull(users.botRetiredAt)));
        changed = true;
        this.rows.set(row.botId, { ...row, retiredAt: now });
        // Retired, not deleted: its grants stay written, so the same id coming back inherits them.
        log.info(`bot "${row.botId}" is retired: nothing can act as it, and its grants stay until removed`);
      }
    } finally {
      // Whatever landed is announced, also when a later write threw: the next
      // sync finds those rows already made and would never announce them.
      this.refreshAddresses();
      if (changed) this.signal?.publish(BOTS_CHANGED, null);
    }
  }

  async choicesFor(actorEmail: string): Promise<BotChoice[]> {
    const byId = await this.current();
    const choices: BotChoice[] = [];
    for (const [id, def] of byId) {
      if (!(await this.mayActAs(actorEmail, def))) continue;
      choices.push({
        id,
        name: def.name.trim() || id,
        description: def.description.trim(),
        address: botAddress(id),
        unavailable: this.problemOf(id, def),
      });
    }
    return choices.sort((a, b) => a.name.localeCompare(b.name));
  }

  async actAs(actorEmail: string, botId: string): Promise<(Principal & { botId: string; name: string }) | null> {
    if (typeof botId !== 'string' || !botId) return null;
    const def = (await this.current()).get(botId);
    if (!def || this.problemOf(botId, def) !== null) return null;
    if (!(await this.mayActAs(actorEmail, def))) return null;
    const row = this.rows.get(botId);
    if (!row || row.retiredAt) return null;
    return { id: row.id, email: row.email, botId, name: row.name };
  }

  async resolveConnection(maker: Principal, choice: ConnectionChoice): Promise<ResolvedConnection> {
    if (!choice.botUserId && !choice.agentPath) return { kind: 'myself' };
    return this.resolveAgainst(await this.current(), maker, choice);
  }

  async resolveConnections(requests: readonly { maker: Principal; choice: ConnectionChoice }[]): Promise<ResolvedConnection[]> {
    const asBot = requests.some((r) => r.choice.botUserId || r.choice.agentPath);
    const grouped = asBot ? await this.current() : new Map<string, BotDefinition>();
    return Promise.all(
      requests.map(async ({ maker, choice }): Promise<ResolvedConnection> => {
        if (!choice.botUserId && !choice.agentPath) return { kind: 'myself' };
        try {
          return await this.resolveAgainst(grouped, maker, choice);
        } catch (err) {
          log.warn('judging one connection of a list failed; it is shown as not checked', { err });
          return {
            kind: 'unavailable',
            bot: { id: choice.botUserId ?? choice.agentPath ?? 'unknown', name: choice.agentPath ?? 'a bot' },
            sentence: 'Whom this connection acts as could not be checked just now.',
            reason: COULD_NOT_CHECK_REASON,
          };
        }
      }),
    );
  }

  /** What `choice`, made by `maker`, acts as, judged against the definitions `grouped` (one look at them). */
  private async resolveAgainst(
    grouped: Map<string, BotDefinition>,
    maker: Principal,
    choice: ConnectionChoice,
  ): Promise<ResolvedConnection> {
    let row: BotRow | undefined;
    if (choice.botUserId) {
      row = [...this.rows.values()].find((r) => r.id === choice.botUserId);
    } else {
      const id = (await this.directory.botIdForAgentPath?.(choice.agentPath as string)) ?? null;
      row = id ? this.rows.get(id) : undefined;
    }
    // Until the maker is known to act as the bot, the answer holds nothing
    // read from it: only the choice the connection already carries.
    const gone = (): ResolvedConnection => ({
      kind: 'unavailable',
      bot: { id: choice.botUserId ?? (choice.agentPath as string), name: GONE_LABEL },
      sentence: GONE_SENTENCE,
      reason: GONE_REASON,
    });
    if (!row || row.retiredAt) return gone();
    const def = grouped.get(row.botId);
    if (!def || !(await this.mayActAs(maker.email, def))) return gone();
    const problem = this.problemOf(row.botId, def);
    if (problem !== null) {
      return {
        kind: 'unavailable',
        bot: { id: row.botId, name: row.name },
        sentence: unusableSentence(row.name, problem),
        reason: 'cannot be used: ' + problem,
      };
    }
    return {
      kind: 'bot',
      actor: { id: row.id, email: row.email },
      madeBy: maker,
      bot: { id: row.botId, name: row.name },
      platformTools: def.platformTools,
    };
  }

  /** Why the bot `id`, defined by `def`, cannot be used; null when it can. */
  private problemOf(id: string, def: BotDefinition): string | null {
    if (!BOT_ID.test(id)) return 'its id cannot be an address';
    if (def.problem) return def.problem;
    const row = this.rows.get(id);
    // The address is a person's: the bot never got a row of its own.
    if (!row) return 'its address belongs to a person';
    return null;
  }

  private mayActAs(actorEmail: string, def: BotDefinition): Promise<boolean> {
    return this.directory.mayActAs(canonicalEmail(actorEmail), def);
  }

  /** Rebuild the address book from the rows. */
  private refreshAddresses(): void {
    this.addresses.replace([...this.rows.keys()]);
  }
}

/**
 * The definitions by id, under the one rule for a duplicated id
 * (`dedupeById`): the first definition in the directory's order is the bot,
 * and a later one is skipped with a warning.
 */
function firstById(definitions: readonly BotDefinition[]): Map<string, BotDefinition> {
  const named = definitions
    .map((def) => ({ ...def, id: typeof def.id === 'string' ? def.id.trim().toLowerCase() : '' }))
    .filter((def) => def.id);
  const first = dedupeById(named, (def) => def.id, (def, id) => {
    log.warn(`the bot id "${id}" is already taken by an earlier definition; the one at ${def.source} is skipped`);
  });
  return new Map(first.map((def) => [def.id, def]));
}
