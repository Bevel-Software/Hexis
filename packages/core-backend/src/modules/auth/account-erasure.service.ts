import { randomUUID } from 'node:crypto';
import { logger } from '../../shared/logging.js';

const log = logger('account-erasure');
import { and, eq, notExists } from 'drizzle-orm';
import { isEncryptedBlob } from '../../shared/column-crypto.js';
import type { Database } from '../database/index.js';
import { AccountChangeRefusedError } from './account-admission.js';

/** What erasing a bot's row answers: a bot is retired by its distribution, never erased. */
export const BOT_ERASURE_REFUSAL =
  'This is a bot, not a person: it is retired when its definition is removed, and its row is kept for the history that names it.';
import type { IChangeRequestReviewService } from '../version-control/index.js';
import {
  changeRequests,
  draftSaves,
  externalApiKeys,
  fileLocks,
  oauthAuthCodes,
  oauthTokens,
  pendingCommits,
  pluginJoinRequests,
  prFileApprovals,
  prMergeLog,
  users,
} from '../database/index.js';

/** The anonymised id of one erasure — how a commit or log may name the account. */
export function erasedAccountId(erasureId: string): string {
  return `deleted-${erasureId}`;
}

/** The placeholder email anonymised audit rows carry for one erasure. */
export function erasedEmailFor(erasureId: string): string {
  return `${erasedAccountId(erasureId)}@erased.invalid`;
}

/** A user row as the admin surface needs it (no avatar, no timestamps churn). */
export interface AdminUserView {
  id: string;
  email: string;
  name: string;
  createdAt: number;
}

/** The drizzle client erasure participants receive inside the transaction. */
export type ErasureTx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Identity context for one erasure run. */
export interface ErasureTarget {
  userId: string;
  /** The user's (lowercased) email at erasure time — for email-keyed rows. */
  email: string;
  /**
   * Per-erasure placeholder identity for anonymized audit rows. Random per
   * erasure: no link back to the person, but rows from ONE erasure stay
   * correlated and email-keyed unique indexes can't collide across erasures.
   */
  erasedEmail: string;
  erasedName: string;
}

/**
 * A module-owned slice of account erasure. The core service erases the rows
 * it owns (tokens, locks, review-trail anonymization, the user row) and runs
 * every registered participant so each module cleans up its own tables —
 * chat threads, connector links, routine authorship, … — without the auth
 * module knowing they exist. Registered at the composition root.
 *
 *  - `before` runs OUTSIDE the transaction, first. For idempotent pre-cleanup
 *    against external stores (e.g. chat-thread message memory) where a failure
 *    must leave a retryable state, not a half-committed one.
 *  - `inTransaction` runs INSIDE the erasure transaction, BEFORE the users row
 *    is deleted (so FKs onto users are still satisfiable and RESTRICT FKs make
 *    missed rows fail loudly). It may return a callback, which runs after the
 *    transaction commits — for external-store cleanup of rows captured during
 *    the transaction.
 */
export interface IErasureParticipant {
  before?(target: ErasureTarget): Promise<void>;
  inTransaction?(tx: ErasureTx, target: ErasureTarget): Promise<void | (() => Promise<void>)>;
}

/**
 * GDPR account erasure (Art. 17). Operator-driven: an admin deletes a user in
 * response to an erasure request. What it guarantees:
 *
 *  - Rows that ARE the user's personal data are hard-deleted: API/OAuth
 *    tokens, held file locks, the user row itself, and every registered
 *    participant's module-owned rows (chat threads incl. message memory,
 *    Microsoft connection, feedback, revalidation requests, upload tokens).
 *    Deleting the user row cascades whatever FKs onto it with ON DELETE
 *    CASCADE (account links, watchlist sources/findings, connector configs,
 *    vault secrets); deleting a connection key cascades its usage metering.
 *  - Audit rows that must survive for the review trail (approvals, merge log,
 *    change requests, queued commits — and, via participants,
 *    e.g. routine authorship) are kept but ANONYMIZED with the per-erasure
 *    placeholder identity.
 *
 * Out of scope, by firm policy (disclosed in the DPA): git history is never
 * rewritten. Commit authorship and historical access-file entries stay in the
 * KB's version history permanently as part of the tamper-evident record;
 * erasure covers every database/filesystem store plus the CURRENT KB state.
 *
 * Note: sign-in is get-or-create by email, so a person who authenticates again
 * after erasure simply gets a fresh, empty account — that is intended.
 */
export interface IAccountErasureService {
  listUsers(): Promise<AdminUserView[]>;
  /**
   * Erase `userId`. Returns false when no such user exists. `erasureId` fixes
   * the anonymised identity (`deleted-<erasureId>@erased.invalid`) so a caller
   * can name the erased account elsewhere — e.g. a commit message — without
   * the email; random when omitted. Throws `AccountChangeRefusedError` for a
   * bot's row, before anything is touched: a bot is retired, never erased.
   */
  eraseUser(userId: string, opts?: { erasureId?: string }): Promise<boolean>;
}

export class AccountErasureService implements IAccountErasureService {
  constructor(
    private readonly db: Database,
    /**
     * The change-request review owns the approvals and the lock their writers take,
     * so it does the rewrite (see `IChangeRequestReviewService.eraseApprover`);
     * this module only decides WHEN, inside its own transaction.
     */
    private readonly changeRequestReview: Pick<IChangeRequestReviewService, 'eraseApprover'>,
    /**
     * The distribution's slices (`CorePorts.erasureParticipants`): held by
     * reference, read at erasure time, so a root may fill the array after
     * construction.
     */
    private readonly participants: IErasureParticipant[] = [],
    /**
     * Core's own module slices (the vault's managed sign-ins, say), run
     * BEFORE the distribution's. Kept apart from the port's array so core
     * never writes into an array it does not own: a root that builds a graph
     * over the same array more than once would otherwise accumulate every
     * past graph's slices, each still pointing at that graph's closed pool.
     */
    private readonly coreParticipants: IErasureParticipant[] = [],
  ) {}

  /** Every slice, core's first, as it is at erasure time. */
  private allParticipants(): IErasureParticipant[] {
    return [...this.coreParticipants, ...this.participants];
  }

  async listUsers(): Promise<AdminUserView[]> {
    // Sorted in-process: `email` is ciphertext in the database, so ORDER BY
    // would sort by IV noise. One row per team member.
    const rows = await this.db
      .select({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt })
      .from(users);
    return rows
      .map((r) => ({ ...r, createdAt: r.createdAt.getTime() }))
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  async eraseUser(userId: string, opts: { erasureId?: string } = {}): Promise<boolean> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) return false;
    // A bot's row is retired, never deleted (`modules/bots`): it is not a
    // person's account, and the audit events and history that name it stay
    // readable. Refused before anything is touched.
    if (user.botId != null) throw new AccountChangeRefusedError(BOT_ERASURE_REFUSAL);

    // Fail CLOSED on an undecryptable email. The encrypted column's read
    // fallback returns the raw ciphertext when the configured key cannot open
    // it (a rotated or wrong SECRETS_ENC_KEY); a blind index of that blob
    // would match zero audit rows while the user delete still committed — an
    // erasure that silently left the personal data behind. Nothing is
    // deleted until the key is fixed.
    if (isEncryptedBlob(user.email)) {
      throw new Error(
        `account-erasure: cannot decrypt the stored email for user id=${userId} with the ` +
          'configured SECRETS_ENC_KEY — refusing to erase, because the email-keyed audit rows ' +
          'could not be anonymised. Restore the correct key, then retry.',
      );
    }

    const target: ErasureTarget = {
      userId,
      email: user.email.toLowerCase(),
      erasedEmail: erasedEmailFor(opts.erasureId ?? randomUUID()),
      erasedName: 'Deleted user',
    };

    // Participant pre-passes (e.g. chat threads + their Mastra memory) run
    // outside the transaction on purpose: external stores are separate
    // systems, and the pre-passes are idempotent, so a failure here leaves a
    // retryable state rather than a half-committed one.
    for (const p of this.allParticipants()) {
      if (p.before) await p.before(target);
    }

    // Every email-keyed row below is matched through its blind index — the
    // email columns are randomized ciphertext — and the index is rewritten to
    // the placeholder's too, so no value keyed to the erased address survives.
    // An index column is compared and written with the address it is the
    // index of; the handle the statement runs on makes the index.
    const emailBidx = target.email;
    const erasedBidx = target.erasedEmail;

    const postCommit: Array<() => Promise<void>> = [];
    await this.db.transaction(async (tx) => {
      // Token-shaped rows (all hashed, but they key to the user). Dependents
      // like the LLM-usage metering rows cascade at the DB layer.
      await tx.delete(externalApiKeys).where(eq(externalApiKeys.userId, userId));
      await tx.delete(oauthAuthCodes).where(eq(oauthAuthCodes.userId, userId));
      await tx.delete(oauthTokens).where(eq(oauthTokens.userId, userId));

      // Personal-data rows the core owns.
      await tx.delete(fileLocks).where(eq(fileLocks.holderUserId, userId));
      // Recorded plugin join requests. DELETED, not anonymised like the audit
      // rows below: the row carries the person's address and name, it is not
      // part of the review trail (the change request it opened is, and that
      // is anonymised with the rest), and the table is unique on
      // `(requester_email, plugin_key)` — so a row left behind would be
      // INHERITED by a later account signing in with the same address, which
      // would see a stranger's request as its own and be unable to make a new
      // one. Sign-in is get-or-create by email, so that is not hypothetical.
      //
      // A JOB MAY BE MID-FLIGHT against one of these rows, and this statement
      // says nothing to it — it is a background clone and push in another
      // stack, possibly in another process, with no transaction to join. What
      // stops it opening a change request in an erased person's name is the
      // other side of the same delete: the job holds a fencing token from
      // `plugin_join_requests.claim_token`, it re-beats that claim before the
      // change request (see `PluginJoinRequestJobs.attempt`), and a beat
      // against a row that no longer exists matches nothing. The job reads
      // that as its claim being gone and stops without opening anything or
      // writing anything back — so no row is resurrected here either.
      await tx
        .delete(pluginJoinRequests)
        .where(eq(pluginJoinRequests.requesterEmailBidx, emailBidx));

      // Audit rows: anonymize in place (no user FK on these; they key by email).
      //
      // The approvals belong to the change-request review, and so does the lock
      // their writers take — one of those writers COPIES rows (a change request
      // bringing itself up to date re-pins the approvals its merge did not
      // disturb onto the new head), and a copy that read this person's row a
      // moment before the rewrite would insert their real address back
      // afterwards. The version-control service takes that lock exclusively and rewrites the
      // rows, in THIS transaction, so it stays held until the erasure commits.
      await this.changeRequestReview.eraseApprover(tx, target.email, {
        email: target.erasedEmail,
        name: target.erasedName,
      });
      await tx
        .update(prMergeLog)
        .set({ triggeredByEmail: target.erasedEmail, triggeredByEmailBidx: erasedBidx, triggeredByName: target.erasedName })
        .where(eq(prMergeLog.triggeredByEmailBidx, emailBidx));
      await tx
        .update(changeRequests)
        .set({ authorEmail: target.erasedEmail, authorEmailBidx: erasedBidx, authorName: target.erasedName })
        .where(eq(changeRequests.authorEmailBidx, emailBidx));
      // The refusal a still-open request shows ("<name> could not apply
      // this"), on requests of any author — found by the index of the address
      // it was recorded with, like every other row. One recorded before the
      // encryption release kept no address, and has no name to find either:
      // the first start on this release took it off (`migrate.ts`,
      // `clearUnindexedRefusalNames`), because matching such a row by display
      // name missed a person who had been renamed and hit their namesake.
      await tx
        .update(changeRequests)
        .set({ applyFailedByName: target.erasedName, applyFailedByEmailBidx: erasedBidx })
        .where(eq(changeRequests.applyFailedByEmailBidx, emailBidx));
      // Queued-but-uncommitted saves: the eventual git commit is authored with
      // the placeholder instead of the erased identity. The file content still
      // lands — erasing an account must not lose other people's KB state.
      await tx
        .update(pendingCommits)
        .set({ authorEmail: target.erasedEmail, authorEmailBidx: erasedBidx, authorName: target.erasedName })
        .where(eq(pendingCommits.authorEmailBidx, emailBidx));
      // The person behind a bot's actions (`modules/bots`): named beside the
      // bot on its queued saves, its saves of a draft held in the database,
      // the requests it opened and the merges it made, and erased there as
      // everywhere else.
      for (const table of [pendingCommits, draftSaves, changeRequests, prMergeLog] as const) {
        await tx
          .update(table)
          .set({ madeByEmail: target.erasedEmail, madeByEmailBidx: erasedBidx, madeByName: target.erasedName })
          .where(eq(table.madeByEmailBidx, emailBidx));
      }
      // The same for a draft's saves held in the database (a draft with no
      // checkout): its bundle's commit is authored with the placeholder.
      await tx
        .update(draftSaves)
        .set({ authorEmail: target.erasedEmail, authorEmailBidx: erasedBidx, authorName: target.erasedName })
        .where(eq(draftSaves.authorEmailBidx, emailBidx));

      // Module-owned rows, before the users delete so FKs onto users are
      // still satisfiable — and so a participant that MISSES rows makes the
      // users delete below fail on its RESTRICT FK, rolling everything back:
      // a loud retry, never a silent orphan.
      for (const p of this.allParticipants()) {
        if (!p.inTransaction) continue;
        const cb = await p.inTransaction(tx, target);
        if (cb) postCommit.push(cb);
      }

      // Finally the user row (plus its ON DELETE CASCADE dependents).
      await tx.delete(users).where(eq(users.id, userId));
    });

    // The two second passes below run BEFORE the callbacks, not after them: a
    // callback talks to an external store and can reject, and the erasure it
    // would abandon is already committed — `eraseUser` cannot be retried into
    // it, so a pass sequenced behind a failing callback is a pass that may
    // never run at all. Nothing here depends on a callback having succeeded.

    // The second pass for the approvals, for the same kind of reason as the one
    // the change requests already had.
    //
    // The lock above orders this erasure against every writer that takes it,
    // and `approveFile` re-reads the account under that lock before it writes
    // — so an approval in flight when this commits is refused rather than
    // landing in the erased name. This is the belt to that pair of braces: it
    // costs one statement, it is idempotent, and it means the guarantee does
    // not rest on every future writer of this table remembering the lock. A
    // row that got in anyway is rewritten here.
    //
    // Only while NO account answers to the address, exactly as below: someone
    // who signs in again at it since the commit is a new person, and the
    // approvals they make are their own.
    await this.db
      .update(prFileApprovals)
      .set({ approverEmail: target.erasedEmail, approverEmailBidx: erasedBidx, approverName: target.erasedName })
      .where(
        and(
          eq(prFileApprovals.approverEmailBidx, emailBidx),
          notExists(this.db.select({ id: users.id }).from(users).where(eq(users.emailBidx, emailBidx))),
        ),
      );

    // Once more, after the commit, for the one writer that can still be
    // holding the person's name: a join-request job that confirmed its claim
    // just before the delete above landed and opened its change request just
    // after. The delete is what stops it — the next confirmation finds no
    // row — but the open it was already inside lands in the real name. The
    // update is idempotent, so a second pass costs one statement and closes
    // that window for a request that landed by now; the job's own re-check
    // of the requester right before it opens (see `PluginJoinRequestJobs`)
    // narrows what can land after. Only while NO account answers to the
    // address: one made again with the same email since the commit is a new
    // person, and their requests are their own.
    await this.db
      .update(changeRequests)
      .set({ authorEmail: target.erasedEmail, authorEmailBidx: erasedBidx, authorName: target.erasedName })
      .where(
        and(
          eq(changeRequests.authorEmailBidx, emailBidx),
          notExists(this.db.select({ id: users.id }).from(users).where(eq(users.emailBidx, emailBidx))),
        ),
      );

    // And the person behind a bot, on the five records that name them beside
    // it. The writers of a request, an approval and a merge join the lock
    // above and ask for the person's account before they write (`holdMaker`
    // in version control), so one in flight either landed before the
    // rewrite or is refused; for those this is the belt, as for the
    // approvals above. A queued save, and a draft's save held in the
    // database, do neither: the bytes are already written, so the save is
    // never refused (`PendingCommitsService.enqueue`), and this pass is what
    // takes a row recorded while the erasure ran. Same statement, same
    // guard, same reason.
    for (const table of [changeRequests, prFileApprovals, pendingCommits, draftSaves, prMergeLog] as const) {
      await this.db
        .update(table)
        .set({ madeByEmail: target.erasedEmail, madeByEmailBidx: erasedBidx, madeByName: target.erasedName })
        .where(
          and(
            eq(table.madeByEmailBidx, emailBidx),
            notExists(this.db.select({ id: users.id }).from(users).where(eq(users.emailBidx, emailBidx))),
          ),
        );
    }

    // And the refusal note, for the apply this person was inside when the
    // commit landed: recording it takes no lock and names no user row, so it
    // can write their name after the rewrite above. Same statement, same
    // guard, same reason.
    await this.db
      .update(changeRequests)
      .set({ applyFailedByName: target.erasedName, applyFailedByEmailBidx: erasedBidx })
      .where(
        and(
          eq(changeRequests.applyFailedByEmailBidx, emailBidx),
          notExists(this.db.select({ id: users.id }).from(users).where(eq(users.emailBidx, emailBidx))),
        ),
      );

    // And a draft's saves held in the database: a write this person (or an
    // agent acting as them) was inside when the commit landed records its
    // save after the rewrite above, in the real name, and the bundle would
    // author a commit with it. Same statement, same guard, same reason.
    await this.db
      .update(draftSaves)
      .set({ authorEmail: target.erasedEmail, authorEmailBidx: erasedBidx, authorName: target.erasedName })
      .where(
        and(
          eq(draftSaves.authorEmailBidx, emailBidx),
          notExists(this.db.select({ id: users.id }).from(users).where(eq(users.emailBidx, emailBidx))),
        ),
      );

    // Post-commit callbacks (e.g. Mastra memory cleanup for chat threads
    // captured inside the transaction).
    for (const cb of postCommit) await cb();

    log.info(`erased user id=${userId}`);
    return true;
  }
}
