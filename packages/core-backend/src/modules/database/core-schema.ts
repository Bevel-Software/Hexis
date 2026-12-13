/**
 * CORE platform tables — the git-backed workspace and version control, auth, access,
 * change requests, locks, the pending-commits queue, connection keys, MCP
 * OAuth, the Secrets Vault, and the embed's Atlassian account links. A
 * core-only deployment migrates and runs on exactly these tables.
 *
 * Enterprise-only tables (chat, routines, watchlist, connectors, LLM config,
 * SharePoint links, feedback, upload, kb-revalidation) live in
 * `enterprise-schema.ts`, which imports the FK targets (`users`,
 * `externalApiKeys`) from here. `schema.ts` re-exports both, so existing
 * imports keep working unchanged.
 *
 * PII columns (emails, display names, change-request text) are
 * `encryptedText` — AES-256-GCM ciphertext in the database, transparently
 * decrypted on read (see `shared/column-crypto.ts`). Because the ciphertext is
 * randomized, equality lookups and unique constraints on those columns go
 * through their deterministic `*_bidx` companions (HMAC-SHA256 blind indexes,
 * `blindIndexText`) — never `eq()` an encrypted column directly. A `*_bidx`
 * column is written and compared WITH THE ADDRESS ITSELF; the database handle
 * the statement runs on turns it into the index, under that handle's key.
 */
import { sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { blindIndexText, encryptedText } from '../../shared/column-crypto.js';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: encryptedText('email').notNull(),
  /**
   * Blind index of the lowercased email — carries the uniqueness constraint
   * and every lookup-by-email (login, upsert conflict target), which the
   * randomized `email` ciphertext cannot. Write the email into it on every
   * insert, and compare it with the email.
   */
  emailBidx: blindIndexText('email_bidx').notNull(),
  name: encryptedText('name').notNull(),
  avatarUrl: encryptedText('avatar_url'),
  /**
   * scrypt hash for password login (see auth/password-hash.ts). NULL for
   * accounts that only ever signed in via SSO — password login refuses them
   * until an admin (or the user, from their Account page) sets one.
   */
  passwordHash: text('password_hash'),
  /**
   * Which generation of this account's sessions is honoured. Every session
   * token carries the value it was issued at (`sv`; a token from before the
   * column existed carries none and counts as 0), and one whose value is not
   * the row's is refused. Changing the password moves it on, so every session
   * opened with the old password ends at its next request — the one that
   * made the change is handed a fresh token. Connection keys are not
   * sessions and do not look at it.
   */
  sessionVersion: integer('session_version').default(0).notNull(),
  /**
   * The one onboarding fact the server keeps: has this person concluded the
   * connect-your-agent setup (the welcome page's Done, or the reminder
   * pill's dismiss — one field, both doors). False drives the pill in every
   * browser the account signs into; true ends it everywhere at once, which
   * is exactly what localStorage could not promise.
   *
   * Existing accounts are NOT backfilled to true: the column simply defaults
   * to false, so everyone is greeted once and anyone already connected
   * clicks Done. A plain `ADD COLUMN` is worth more than the branching a
   * backfill would need, and being shown the setup once costs a click.
   */
  onboardingDone: boolean('onboarding_done').default(false).notNull(),
  /**
   * When an admin switched this account off; NULL while it is on. A
   * deactivated account keeps its row, its history and its place in roles
   * and groups, but nothing it holds is honoured: it cannot sign in, and its
   * session, connection keys, agent tokens and internal tokens are refused
   * the next time they are presented (see `AuthService.isActive`). Turning it
   * back on restores all of them as they were.
   *
   * The off switch a host that sells seats needs — a seat is an account that
   * is on — and the one an admin uses for someone who left without erasing
   * what they did.
   */
  deactivatedAt: timestamp('deactivated_at'),
  /**
   * The id the distribution gives this row's bot, when the row is a BOT: an
   * identity of its own that people connect as, granted by its address
   * (`<bot_id>@agent.hexis`, kept in `email` like a person's), never
   * signed in to, never holding a role (see
   * `modules/bots`). Null for a person. Unique, so one id is one row: a
   * definition that comes back after it was removed brings the same row back.
   */
  botId: text('bot_id'),
  /**
   * When the distribution stopped naming this bot; null while it does, and
   * always null for a person. A retired bot's row stays, so the history that
   * names it stays readable, and nothing can act as it.
   */
  botRetiredAt: timestamp('bot_retired_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (t) => ({
  emailBidxUnq: uniqueIndex('users_email_bidx_unq').on(t.emailBidx),
  botIdUnq: uniqueIndex('users_bot_id_unq').on(t.botId),
  // Only a bot is ever retired: a person's row never carries the mark.
  botRetiredCheck: check('users_bot_retired_only_bots', sql`${t.botRetiredAt} IS NULL OR ${t.botId} IS NOT NULL`),
}));

/**
 * Per-file owner approvals on a PR. A PR is mergeable-in-Bevel when every
 * touched path has a non-stale approval from its owner. Force-pushes invalidate
 * approvals automatically because `head_sha` is part of the uniqueness key —
 * an approval row for a superseded SHA stays in the DB (audit) but doesn't
 * count toward the merge gate.
 *
 * Self-approval (approver == PR author) is allowed and flagged downstream in
 * the assembled `FileApprovalState` — enforcement of "PR-author-can't-self-
 * approve" belongs in the service layer, not the DB.
 */
export const prFileApprovals = pgTable('pr_file_approvals', {
  id: uuid('id').defaultRandom().primaryKey(),
  prNumber: integer('pr_number').notNull(),
  path: text('path').notNull(),
  approverEmail: encryptedText('approver_email').notNull(),  // lowercased at insert
  /** Blind index of `approver_email` — the uniqueness key and eq() lookup. */
  approverEmailBidx: blindIndexText('approver_email_bidx').notNull(),
  approverName: encryptedText('approver_name').notNull(),
  /**
   * The person who made the connection, when the approver above is a BOT
   * acting through it (`modules/bots`). Null for a person's own approval.
   * Erased with the person's account, like the approver.
   */
  madeByEmail: encryptedText('made_by_email'),
  /** Blind index of `made_by_email` — GDPR-erasure lookup. */
  madeByEmailBidx: blindIndexText('made_by_email_bidx'),
  madeByName: encryptedText('made_by_name'),
  headSha: text('head_sha').notNull(),
  approvedAt: timestamp('approved_at').defaultNow().notNull(),
}, (t) => ({
  // Idempotency: approving the same path on the same SHA twice must be a no-op,
  // not a duplicate row. Unique on the (PR, path, approver, headSha) tuple —
  // via the blind index, because the encrypted email is randomized.
  unq: uniqueIndex('pr_file_approvals_bidx_unq')
    .on(t.prNumber, t.path, t.approverEmailBidx, t.headSha),
  byPr: index('pr_file_approvals_by_pr').on(t.prNumber),
}));

/**
 * Audit log for change-request merges the app executed. Captures the real Bevel
 * user who clicked Merge, the SHA we merged, and whether the local merge+push
 * succeeded. `pr_number` holds the change_requests number. One row per attempt —
 * both success and failure paths insert so crash-loop scenarios are visible
 * after the fact.
 */
export const prMergeLog = pgTable('pr_merge_log', {
  id: uuid('id').defaultRandom().primaryKey(),
  prNumber: integer('pr_number').notNull(),
  triggeredByEmail: encryptedText('triggered_by_email').notNull(),
  /** Blind index of `triggered_by_email` — GDPR-erasure lookup. */
  triggeredByEmailBidx: blindIndexText('triggered_by_email_bidx').notNull(),
  triggeredByName: encryptedText('triggered_by_name').notNull(),
  /**
   * The person who made the connection, when the author above is a BOT acting
   * through it (`modules/bots`): every action of a bot names both. Null for a
   * person's own action. Erased with the person's account, like the author.
   */
  madeByEmail: encryptedText('made_by_email'),
  /** Blind index of `made_by_email` — GDPR-erasure lookup. */
  madeByEmailBidx: blindIndexText('made_by_email_bidx'),
  madeByName: encryptedText('made_by_name'),
  headShaAtMerge: text('head_sha_at_merge').notNull(),
  mergeMethod: text('merge_method').notNull(),
  succeeded: boolean('succeeded').notNull(),
  // Encrypted: merge failure output can quote author identities and CR text.
  error: encryptedText('error'),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
}, (t) => ({
  byPr: index('pr_merge_log_by_pr').on(t.prNumber),
}));

/**
 * Change requests (the app's own "pull request" model). The app used to lean on
 * GitHub PRs via the `gh` CLI; now a change request is a plain DB row plus git
 * branches, so ANY git host (GitHub, GitLab, Bitbucket, Azure DevOps, self-
 * hosted) works — the remote only stores commits/branches.
 *
 * `number` is the human-facing id and the join key the sibling tables
 * (`pr_file_approvals`, `pr_merge_log`) reference in their
 * `pr_number` column — those columns now hold THIS number, not a GitHub PR
 * number. It's a DB-assigned identity so allocation is race-free.
 *
 * The diff, head/base SHAs, and mergeability are computed live from git (not
 * stored) so a force-push or a new commit is always reflected; only durable
 * facts live here — the pairing, title/body, author, lifecycle state.
 */
export const changeRequests = pgTable('change_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  number: integer('number').generatedAlwaysAsIdentity(),
  sourceBranch: text('source_branch').notNull(),
  targetBranch: text('target_branch').notNull(),
  // Encrypted: CR title/body exist only in this DB (the remote sees branches).
  // The DB-level default '' bypasses toDriver, which is fine: the empty string
  // is deliberately stored unencrypted (see encryptPii), so a defaulted row
  // and an app-written empty body hold the identical representation.
  title: encryptedText('title').notNull(),
  /**
   * The request's description, and nothing else: exactly what its author (or
   * a later edit) wrote. Hexis keeps none of its own facts in here — who must
   * approve each file is resolved live from the access rules, and an access
   * request's level and note have columns of their own below. Bodies written
   * before this release carried both as prose and hidden markers; the first
   * start on it moves them out (`moveLegacyRequestBodies` in `migrate.ts`).
   */
  body: encryptedText('body').notNull().default(''),
  /**
   * Set on a request the access-request flow opened: the level the person
   * asked for. Null on every other request. Read back by that flow to say
   * "Requested: Owner" from the request itself, whose row is always readable,
   * rather than from a branch a stale clone may not see yet.
   */
  accessRequestLevel: text('access_request_level'),
  /** The requester's note, when they wrote one. Encrypted: a person's own words. */
  accessRequestNote: encryptedText('access_request_note'),
  authorEmail: encryptedText('author_email').notNull(), // lowercased at insert
  /** Blind index of `author_email` — GDPR-erasure lookup. */
  authorEmailBidx: blindIndexText('author_email_bidx').notNull(),
  authorName: encryptedText('author_name').notNull(),
  /**
   * The person who made the connection, when the author above is a BOT acting
   * through it (`modules/bots`): every action of a bot names both. Null for a
   * person's own action. Erased with the person's account, like the author.
   */
  madeByEmail: encryptedText('made_by_email'),
  /** Blind index of `made_by_email` — GDPR-erasure lookup. */
  madeByEmailBidx: blindIndexText('made_by_email_bidx'),
  madeByName: encryptedText('made_by_name'),
  state: text('state').notNull().default('open'), // 'open' | 'merged' | 'closed'
  mergedSha: text('merged_sha'),
  // The last apply attempt that did not land (null when none, or once a gate
  // input it depended on changed). Persisted rather than only pushed to the
  // clicker so every viewer of the still-open request — its author first —
  // sees the refusal.
  // Encrypted: the reason can quote identities the way the merge log's error
  // does, and the name is a person's.
  applyFailureReason: encryptedText('apply_failure_reason'),
  applyFailureConflicts: boolean('apply_failure_conflicts'),
  applyFailedAt: timestamp('apply_failed_at'),
  applyFailedByName: encryptedText('apply_failed_by_name'),
  /**
   * Blind index of the email of the person named above — what account erasure
   * finds their name by. Written and cleared with the name, so a name never
   * stands without it: a refusal recorded before the encryption release kept
   * no address, and its name is taken off at the first start on this release
   * (`clearUnindexedRefusalNames` in `migrate.ts`).
   */
  applyFailedByEmailBidx: blindIndexText('apply_failed_by_email_bidx'),
  /** What refused the last apply: 'gate' (approvals), 'conflicts' (git), 'error' (anything else). */
  applyFailureKind: text('apply_failure_kind'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at'),
  closedAt: timestamp('closed_at'),
  /**
   * Why a closed request was closed, when something other than a person
   * closed it. Today the one value is 'repository-replaced': the admin
   * pointed the deployment at a different knowledge-base repository and chose
   * to close the requests rather than keep them. Null for every request
   * closed the ordinary way — by its author, or by the deleted-branch sweep —
   * so the column reads as "nobody recorded a reason", not as a default.
   *
   * The row is never deleted: a replaced repository loses the branches, not
   * the record of what people asked for.
   */
  closedReason: text('closed_reason'),
  /**
   * The repository whose branches the request pairs. Null means the
   * deployment's first repository, which every request made before a
   * deployment could hold several belongs to.
   */
  repositoryId: uuid('repository_id').references(() => repositories.id),
}, (t) => ({
  numberUnq: uniqueIndex('change_requests_number_unq').on(t.number),
  // Enforce the "A→B blocks A→B while open" uniqueness rule at the DB level —
  // a partial unique index on open rows only. B→A in parallel is still allowed
  // because the pair differs. Replaces the previous race-prone list scan.
  openPairUnq: uniqueIndex('change_requests_open_pair_unq')
    .on(t.sourceBranch, t.targetBranch)
    .where(sql`${t.state} = 'open'`),
  byState: index('change_requests_by_state').on(t.state),
  stateCheck: check(
    'change_requests_state_check',
    sql`${t.state} IN ('open', 'merged', 'closed')`,
  ),
  accessRequestLevelCheck: check(
    'change_requests_access_request_level_check',
    sql`${t.accessRequestLevel} IS NULL OR ${t.accessRequestLevel} IN ('write', 'owner')`,
  ),
}));

/**
 * Long-lived API tokens that authenticate remote agents (Claude Code and
 * similar MCP clients) as a specific Bevel user. Plaintext token is shown
 * once at mint time; we store only the SHA-256 hash. Verification is a hash
 * lookup, so the unique index on `token_hash` is what makes lookup O(1)
 * rather than a table scan.
 *
 * Tokens are revoked, not deleted — keeping the row preserves the audit
 * trail for `last_used_at` and lets an operator see when a leaked key was
 * actually used. A revoked row is rejected on verify because the service
 * filters on `revoked_at IS NULL`; the unique index still applies, so a
 * revoked token cannot be re-issued.
 */
export const externalApiKeys = pgTable('api_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  tokenHash: text('token_hash').notNull().unique(),
  label: text('label').notNull(),
  /**
   * What the key was minted as: `key` by hand, or a flow's own kind (a
   * Claude link). The one fact that tells such keys apart — the label is
   * free text the person may edit or imitate.
   */
  kind: text('kind').default('key').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  lastUsedAt: timestamp('last_used_at'),
  revokedAt: timestamp('revoked_at'),
  /**
   * Who ended the key — `owner` (the person disconnected it themselves) or
   * `admin` (an admin revoked it from the deployment overview). Null while
   * the key is live, and on rows revoked before this column existed, which
   * the UI reads as the owner's own doing. The owner's page uses it to say
   * "revoked by an admin" rather than "disconnected", so nobody tries to
   * reconnect a key that was taken from them.
   */
  revokedBy: text('revoked_by'),
  /**
   * When the owner deleted the key "for good" from their own pages. A
   * DELETE in name only: the row stays, because the Audit log's events hang
   * off it and a log its subject can erase is not one. Hidden from the
   * owner's listings, shown to admins as deleted; gone for real only when
   * the account is erased (the cascade) or its events have long been
   * pruned. Always set on an already-revoked row — a live key is never
   * deleted in one step.
   */
  deletedAt: timestamp('deleted_at'),
  /**
   * LEGACY. The agent configuration the key connected as — a repo-relative knowledge-base
   * path, chosen when the key is minted. Null is Everything: the key sees
   * every tool, skill and plugin its owner may read, exactly as before the
   * column existed. The path is the whole record: the file is re-read on
   * every surface build, so editing it changes what the key sees without a
   * new key (see `modules/agent-scope`).
   *
   * Since bots: only ever a LEGACY record, from before a connection could be
   * made as a bot. A key that still carries one is made as the bot the
   * distribution maps the path to, when there is one, and otherwise loads
   * nothing (see `modules/bots`). New keys never write it.
   */
  agentPath: text('agent_path'),
  /**
   * The bot this key connects as — the bot's own `users` row — or null for
   * Myself: the key acts as its owner. Every call through a key made as a bot
   * is judged for the bot's row, and checks again that the owner may still
   * act as it (see `modules/bots`).
   */
  botUserId: uuid('bot_user_id').references(() => users.id, { onDelete: 'restrict' }),
}, (t) => ({
  byUser: index('api_tokens_by_user').on(t.userId),
  byBot: index('api_tokens_by_bot').on(t.botUserId),
}));

/**
 * Per-(workspace, branch, path) edit locks. While the lock is held by a user,
 * other users see the file as locked and can't edit it. The client pings
 * `last_heartbeat_at` periodically; when `expires_at` passes without a
 * heartbeat the lock is considered stale and may be reclaimed by another
 * caller — prevents a disconnected client from holding a file hostage.
 *
 * Composite primary key on (workspace, branch, path) — one lock per file
 * per branch. The same physical path on another branch is independently
 * lockable; the spec calls this out explicitly.
 *
 * Holder identity carries both the user id (FK into `users` for referential
 * integrity) and a denormalised display name so consumers can render
 * "Locked by Alice" without a JOIN on the hot read path.
 */
export const fileLocks = pgTable('file_locks', {
  workspaceId: text('workspace_id').notNull(),
  branch: text('branch').notNull(),
  path: text('path').notNull(),
  holderUserId: uuid('holder_user_id').notNull().references(() => users.id),
  holderName: encryptedText('holder_name').notNull(),
  // How the lock was acquired. 'edit' (the default) is a normal write hold —
  // the holder is editing and the release publishes their bytes.
  // 'coordination' is a pure-mutex hold (see IVersionControlService.acquireLock)
  // that grants NO write authority. Persisted on the row — not inferred at
  // release time — so the write/checkpoint/commit-enqueue paths can refuse
  // to treat a coordination hold as write possession for as long as the row
  // lives, across process restarts included.
  mode: text('mode').notNull().default('edit'),
  acquiredAt: timestamp('acquired_at').defaultNow().notNull(),
  lastHeartbeatAt: timestamp('last_heartbeat_at').defaultNow().notNull(),
  expiresAt: timestamp('expires_at').notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.workspaceId, t.branch, t.path] }),
  // Sweep stale locks via `expires_at < now()` — an index avoids a full
  // table scan once the lock count grows.
  byExpiry: index('file_locks_by_expiry').on(t.expiresAt),
  byHolder: index('file_locks_by_holder').on(t.holderUserId),
  modeCheck: check('file_locks_mode', sql`${t.mode} IN ('edit', 'coordination')`),
}));

/**
 * Background commit queue. Every successful lock release enqueues a row
 * here; the queue worker drains it by running `commitFile` + `pushBranch`
 * (with the existing `pushWithRecovery` cooperative pull-rebase).
 *
 * Why a table and not an in-memory queue: the prior in-line lock-release
 * commit path stranded files on disk whenever the process died (or git
 * blipped) between disk-write and commit. A persistent queue means a
 * process crash leaves the work resumable — the next worker pass picks
 * it up. Schema choices follow from that:
 *
 *   - `id` UUID PK so the worker can `UPDATE ... WHERE id = ...` atomically
 *     without locking the queue. Read order is `(workspace_id, queued_at)`
 *     so per-workspace work stays FIFO.
 *   - `(workspace_id, branch, path)` is NOT unique. Two consecutive saves
 *     of the same file produce two rows; the worker collapses them by
 *     committing once and deleting both (commitFile is a no-op on a
 *     clean path, so the duplicate becomes a free deletion).
 *   - Author identity is denormalised (email + name) at enqueue time, like
 *     `file_locks.holder_name`. We don't FK into `users` because the
 *     startup sweep enqueues orphans with synthetic `system-recovery`
 *     attribution and there's no row for that user.
 *   - `attempts` + `last_error` drive the worker's transient-retry budget
 *     (1s/5s/30s backoff before handing off to the recovery agent) and
 *     the agent's own retry ceiling (3 runs before `status = needs_attention`).
 *   - `status` is a small enum (`pending` | `running` | `needs_attention`).
 *     Workers claim a row by flipping `pending → running` in a single
 *     UPDATE; terminal failure flips to `needs_attention` and the row
 *     stays for admin / feedback review.
 *   - `last_attempted_at` gates backoff scheduling so the worker doesn't
 *     re-pop a row that just failed.
 */
export const pendingCommits = pgTable('pending_commits', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  branch: text('branch').notNull(),
  path: text('path').notNull(),
  // Author attribution captured at enqueue. The denormalised name/email pair
  // lands on the eventual `git commit --author=` so the commit history shows
  // the human who triggered the save, not the worker.
  authorEmail: encryptedText('author_email').notNull(),  // lowercased at insert
  /** Blind index of `author_email` — GDPR-erasure lookup. */
  authorEmailBidx: blindIndexText('author_email_bidx').notNull(),
  authorName: encryptedText('author_name').notNull(),
  /**
   * The person who made the connection, when the author above is a BOT acting
   * through it (`modules/bots`): every action of a bot names both. Null for a
   * person's own action. Erased with the person's account, like the author.
   */
  madeByEmail: encryptedText('made_by_email'),
  /** Blind index of `made_by_email` — GDPR-erasure lookup. */
  madeByEmailBidx: blindIndexText('made_by_email_bidx'),
  madeByName: encryptedText('made_by_name'),
  queuedAt: timestamp('queued_at').defaultNow().notNull(),
  // `running` is set while the worker is mid-commit so a second worker
  // (e.g. after a restart with another instance still draining) doesn't
  // double-process the row. Set back to `pending` on transient failure;
  // set to `needs_attention` after the recovery-agent retry ceiling.
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  // Tracks how many full recovery-agent runs have fired for this row.
  // Bounded so a genuinely-broken commit eventually escalates to
  // `needs_attention` + feedback notice instead of looping forever.
  recoveryAgentRuns: integer('recovery_agent_runs').notNull().default(0),
  lastAttemptedAt: timestamp('last_attempted_at'),
  // Encrypted: git/agent failure output can quote author identities and paths.
  lastError: encryptedText('last_error'),
}, (t) => ({
  // Primary read pattern: drain in queued order, scoped to a workspace.
  byWorkspaceQueued: index('pending_commits_by_workspace_queued').on(t.workspaceId, t.queuedAt),
  // Sweep: find rows ready to retry (status='pending' AND last_attempted_at < now() - backoff).
  byStatus: index('pending_commits_by_status').on(t.status, t.lastAttemptedAt),
  // Admin surface: enumerate everything stuck in needs_attention.
  byStatusOnly: index('pending_commits_by_status_only').on(t.status),
  statusCheck: check(
    'pending_commits_status',
    sql`${t.status} IN ('pending', 'running', 'needs_attention')`,
  ),
}));

/**
 * The review ledger of a draft with no checkout: one row per file an agent
 * changed that its person has not confirmed yet, holding what the file was
 * BEFORE the first such change. The review panel shows a file with a row
 * whose content now differs from it. A person's own save of the file, or an
 * accept, removes the row; a reject writes the content back and removes it.
 *
 * A draft WITH a checkout keeps a copy of every file beside it instead
 * (`DiffService`'s backups); this table is for a draft without one, which
 * has no folder to copy and reads most of its files from the default branch.
 */
export const draftReviewBaselines = pgTable('draft_review_baselines', {
  workspaceId: text('workspace_id').notNull(),
  /** The file's path from the repository root. */
  path: text('path').notNull(),
  /** What the file held before, as an object id in the shared repository; null when the file was not there. */
  blobId: text('blob_id'),
  notedAt: timestamp('noted_at').defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.workspaceId, t.path] }),
}));

/**
 * The saves of a draft with no checkout that are not in a commit yet: one row
 * per file, holding what the file now is. The content itself is in the
 * shared repository (`DraftStore.putContent`); the row names it. A later save
 * of the same file replaces the row. Reads of the draft see these rows first.
 * A bundle makes each person's rows of a draft into one commit of theirs and
 * then removes exactly the rows it committed (`save_id`), so a save that
 * lands while the bundle is made stays for the next one.
 *
 * `pending_commits` is the queue of a draft WITH a checkout, whose saves are
 * on its disk; this table is for a draft without one.
 */
export const draftSaves = pgTable('draft_saves', {
  workspaceId: text('workspace_id').notNull(),
  branch: text('branch').notNull(),
  /** The file's path from the repository root. */
  path: text('path').notNull(),
  /** The content's object id in the shared repository; null when the save removed the file. */
  blobId: text('blob_id'),
  /** The file's git mode (`100644`, `100755`, `120000` for a link); null when the save removed it. */
  mode: text('mode'),
  /**
   * What the file held when it was saved, as a content id: the version the
   * person, or the agent, was looking at. Null when no file was there. Kept
   * from the FIRST save of the row through later ones (each of those was
   * made over the save before it), so it is what the draft read before any
   * of them. The bundler reads it to tell an edit made over the default
   * branch's newer version of the file from one made before the default
   * branch changed it: the first is committed after the default branch is
   * merged in, the second on the draft as it is, where the two then meet as
   * a conflict rather than one silently replacing the other.
   */
  baseBlobId: text('base_blob_id'),
  /** Who saved it, for the commit's author. Encrypted, as `pending_commits`' author. */
  authorEmail: encryptedText('author_email').notNull(),
  /** Blind index of `author_email` — GDPR-erasure lookup. */
  authorEmailBidx: blindIndexText('author_email_bidx').notNull(),
  authorName: encryptedText('author_name').notNull(),
  /**
   * The person who made the connection, when the author above is a BOT acting
   * through it (`modules/bots`), for the commit's `Made-by:` trailer. Null for
   * a person's own save. Erased with the person's account, like the author.
   */
  madeByEmail: encryptedText('made_by_email'),
  /** Blind index of `made_by_email` — GDPR-erasure lookup. */
  madeByEmailBidx: blindIndexText('made_by_email_bidx'),
  madeByName: encryptedText('made_by_name'),
  savedAt: timestamp('saved_at').defaultNow().notNull(),
  /** New with every save of the row, so a bundle removes only the saves it made a commit of. */
  saveId: uuid('save_id').defaultRandom().notNull(),
  /**
   * Whether the save changed the access rules: a rules file (`access.md`,
   * a plugin manifest), or a file whose own
   * frontmatter carries rules before or after the save. While a draft holds
   * one, its access is read from its files with the saves, never from its
   * commit alone.
   */
  touchesAccess: boolean('touches_access').notNull().default(false),
}, (t) => ({
  pk: primaryKey({ columns: [t.workspaceId, t.path] }),
  // The bundler's question: which drafts have saves older than the window.
  bySavedAt: index('draft_saves_by_saved_at').on(t.savedAt),
  // A removal has no content and no mode; a file has both, and a mode git knows.
  contentCheck: check(
    'draft_saves_content',
    sql`(${t.blobId} IS NULL AND ${t.mode} IS NULL) OR (${t.blobId} IS NOT NULL AND ${t.mode} IS NOT NULL AND ${t.mode} IN ('100644', '100755', '120000'))`,
  ),
}));

/**
 * Secrets Vault — the per-user store of credentials that back UTCP tool
 * variables (`${FOO_API_KEY}`). Distinct from `vault_sources` (which holds
 * connector+URL POINTERS and no credentials): this table holds the actual
 * secret values, encrypted at rest.
 *
 * Two kinds:
 *  - `static`  — a value the user pasted (an API key). `value_encrypted` is the
 *                AES-256-GCM ciphertext of the raw value.
 *  - `oauth`   — an authorization-code credential. `value_encrypted` is the
 *                ciphertext of a JSON blob `{ clientSecret?, tokens: { access_token,
 *                refresh_token?, expires_at?, token_type? } }`; the non-secret
 *                provider config (auth/token URLs, client id, scopes) lives in
 *                `oauth_meta`. `resolve()` refreshes the access token on demand.
 *
 * `key` is the UTCP variable name a `.tool` manual references (`<manual>_<VAR>`).
 * Two provisioning tiers share this table:
 *  - `user_id` set  — a PER-USER secret (private to that user, cascade-deleted
 *                     with them), unique per `(user_id, key)`.
 *  - `user_id NULL` — a SHARED/admin secret, set by a writer of the `.tool` file
 *                     and read by every invoker of that tool. Unique per `key`
 *                     via the partial index below (a plain `(user_id, key)` index
 *                     treats NULLs as distinct, so it can't enforce one shared
 *                     row per key on its own).
 * `kind` is validated in the service, not a DB CHECK.
 */
export const secrets = pgTable('secrets', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  /** The UTCP variable name this secret resolves (e.g. `FOO_API_KEY`). */
  key: text('key').notNull(),
  /** `static` | `oauth`. */
  kind: text('kind').notNull().default('static'),
  /** Operator-chosen display name. */
  label: text('label'),
  /** AES-256-GCM ciphertext (`iv:tag:ct`) — the value (static) or token JSON (oauth). */
  valueEncrypted: text('value_encrypted').notNull(),
  /** Non-secret OAuth provider config for `oauth` kind; null for `static`. */
  oauthMeta: jsonb('oauth_meta').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (t) => ({
  byUser: index('secrets_by_user').on(t.userId),
  userKeyUnq: uniqueIndex('secrets_user_key_unq').on(t.userId, t.key),
  // One shared (admin) row per key: enforce uniqueness only across NULL-user rows.
  sharedKeyUnq: uniqueIndex('secrets_shared_key_unq').on(t.key).where(sql`${t.userId} is null`),
}));

/**
 * OAuth clients dynamically registered by MCP clients (RFC 7591 DCR). When an
 * MCP client (claude.ai, Claude Code) connects to `/api/mcp` without a
 * connection key, it registers itself here via `POST /register`, then runs the
 * PKCE authorization-code flow against our authorize/token endpoints.
 *
 * `client_secret_encrypted` is AES-256-GCM ciphertext (`iv:tag:ct`), NOT a
 * hash: the MCP SDK's token-endpoint client-auth middleware plaintext-compares
 * `client.client_secret`, so `getClient` must return the original value. In
 * practice MCP clients register as PUBLIC clients (`token_endpoint_auth_method
 * 'none'`, PKCE only) and the column stays NULL. `metadata` snapshots the full
 * registration object so `getClient` can rebuild it without lossy re-mapping.
 */
export const oauthClients = pgTable('oauth_clients', {
  clientId: text('client_id').primaryKey(),
  clientSecretEncrypted: text('client_secret_encrypted'),
  clientSecretExpiresAt: timestamp('client_secret_expires_at'),
  redirectUris: jsonb('redirect_uris').notNull().$type<string[]>().default(sql`'[]'::jsonb`),
  tokenEndpointAuthMethod: text('token_endpoint_auth_method').notNull().default('none'),
  clientName: text('client_name'),
  metadata: jsonb('metadata').notNull().$type<Record<string, unknown>>().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

/**
 * One-time OAuth authorization codes, issued when a user clicks Finish on the
 * `/connect` consent page and exchanged at `/token` within seconds. Stored as
 * a SHA-256 hash like every other bearer secret here. The row binds the code
 * to (user, client, redirect_uri, PKCE challenge) so the token exchange can
 * verify all four; single-use is enforced by the atomic consume
 * `UPDATE … SET consumed_at = now() WHERE consumed_at IS NULL` (same pattern
 * as `upload_tokens.used_at`).
 */
export const oauthAuthCodes = pgTable('oauth_auth_codes', {
  id: uuid('id').defaultRandom().primaryKey(),
  codeHash: text('code_hash').notNull().unique(),
  clientId: text('client_id').notNull().references(() => oauthClients.clientId),
  userId: uuid('user_id').notNull().references(() => users.id),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  scope: text('scope'),
  resource: text('resource'),
  expiresAt: timestamp('expires_at').notNull(),
  consumedAt: timestamp('consumed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  /**
   * The "Connect as" choice made on the consent step, carried from Finish to
   * the token exchange that makes (or finds) the agent connection — the code
   * is the only thing that travels between the two. Null is Everything.
   * Legacy since bots: a code minted now carries `bot_user_id` instead.
   */
  agentPath: text('agent_path'),
  /** The bot chosen on the consent step, carried to the exchange; null for Myself. */
  botUserId: uuid('bot_user_id').references(() => users.id, { onDelete: 'restrict' }),
}, (t) => ({
  // Sweep expired/spent rows without a full scan.
  byExpiry: index('oauth_auth_codes_by_expiry').on(t.expiresAt),
  byBot: index('oauth_auth_codes_by_bot').on(t.botUserId),
}));

/**
 * "This person connected this agent" — the durable record behind the Audit
 * log's agent rows. An OAuth grant cannot be that record: its token row is
 * replaced on every refresh (hourly) and pruned once its refresh window
 * closes, so nothing about it outlives a month. This row is made the first
 * time a token is minted for a (user, client) pair, kept across every refresh
 * (each new token row points at it), and REVOKED rather than deleted when the
 * person or an admin cuts the agent off — its events stay readable under it.
 *
 * A connection is the AGENT, per person — not the OAuth client registration.
 * Claude registers a fresh client on every re-authorisation (dynamic client
 * registration mints a new id each time), so keying by registration gave one
 * person five "Claude" rows for one agent. `agent_key` is what a connection is
 * keyed by instead: the registered client name, folded (a name-less client
 * falls back to its id), so every registration of "Claude" by one person
 * lands on the same live row; `client_id` records the registration that
 * first made it. `client_name` is that registration's name as shown.
 *
 * One LIVE connection per (user, agent): the partial unique index below. A
 * reconnect after a revoke is a new row, so the old one's history and its
 * "revoked by an admin" mark are never overwritten.
 */
export const agentConnections = pgTable('agent_connections', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull().references(() => oauthClients.clientId),
  clientName: text('client_name'),
  /** The folded client name, or the client id when the registration carried none. */
  agentKey: text('agent_key').notNull(),
  connectedAt: timestamp('connected_at').defaultNow().notNull(),
  lastUsedAt: timestamp('last_used_at'),
  revokedAt: timestamp('revoked_at'),
  /** `owner` | `admin` — who ended it; null while live. Same vocabulary as `api_tokens.revoked_by`. */
  revokedBy: text('revoked_by'),
  /**
   * LEGACY. The agent configuration the person chose to connect as on the consent step — a
   * repo-relative knowledge-base path — or null for Everything. Set by every
   * consent that lands on the row, so re-authorising with another choice
   * changes what the agent sees from its next request. Same meaning as
   * `api_tokens.agent_path`, and legacy since bots in the same way.
   */
  agentPath: text('agent_path'),
  /**
   * The bot the person chose to connect as on the consent step, or null for
   * Myself. Set by every consent that lands on the row, as `agent_path` was,
   * so re-authorising with another choice changes whom the agent acts as
   * from its next request.
   */
  botUserId: uuid('bot_user_id').references(() => users.id, { onDelete: 'restrict' }),
}, (t) => ({
  byUser: index('agent_connections_by_user').on(t.userId),
  byBot: index('agent_connections_by_bot').on(t.botUserId),
  liveUnq: uniqueIndex('agent_connections_live_unq')
    .on(t.userId, t.agentKey)
    .where(sql`${t.revokedAt} is null`),
}));

/**
 * OAuth access/refresh token pairs minted by the token endpoint. Like
 * `api_tokens`: plaintext shown only in the token response, SHA-256 hashes
 * stored, revoked-not-deleted so `last_used_at` keeps its audit value and a
 * revoked token can't be re-issued. One row per pair; refresh rotation
 * retires the old row (`rotated_at`) and inserts a new one. A retired row's
 * access token still verifies until its own expiry, unless the row is then
 * revoked: by a revoke, a sign-out, or its refresh token's one allowed replay
 * within the reuse grace, which revokes it in the statement that admits it.
 *
 * `connection_id` names the {@link agentConnections} row the pair belongs to,
 * so every call made with the token is attributed to that agent and revoking
 * the agent can revoke exactly its tokens. Null only on rows minted before
 * the column existed.
 */
export const oauthTokens = pgTable('oauth_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  accessTokenHash: text('access_token_hash').notNull().unique(),
  refreshTokenHash: text('refresh_token_hash').unique(),
  clientId: text('client_id').notNull().references(() => oauthClients.clientId),
  userId: uuid('user_id').notNull().references(() => users.id),
  connectionId: uuid('connection_id').references(() => agentConnections.id, { onDelete: 'cascade' }),
  scope: text('scope'),
  resource: text('resource'),
  expiresAt: timestamp('expires_at').notNull(),
  refreshExpiresAt: timestamp('refresh_expires_at'),
  revokedAt: timestamp('revoked_at'),
  /**
   * When a refresh of this row's refresh token minted its successor. Set by
   * rotation and never by a revoke, so the two are told apart: a rotated
   * row's access token still verifies until its own expiry, and its refresh
   * token is honoured once more within the reuse grace (see
   * `exchangeRefreshToken`), a replay that revokes the row — access token
   * included — in the statement that admits it; a revoked row does neither.
   * Null on a row whose refresh token has not been used, and on rows from
   * before the column existed, which rotation then marks as it does any
   * other.
   */
  rotatedAt: timestamp('rotated_at'),
  lastUsedAt: timestamp('last_used_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (t) => ({
  byUser: index('oauth_tokens_by_user').on(t.userId),
  byExpiry: index('oauth_tokens_by_expiry').on(t.expiresAt),
  byConnection: index('oauth_tokens_by_connection').on(t.connectionId),
}));

/**
 * The Audit log's events: one row per thing an external agent called through
 * the platform — a hexis capability (the platform's own tools, `read_file`,
 * `call_tool_chain`, …), a tool from a `.tool` manual or a connected MCP
 * server, or a skill it read. Append-only; pruned past the deployment's
 * retention window (the `auditRetentionDays` setting).
 *
 * Deliberately WITHOUT arguments or results: a call's inputs can carry
 * secrets and personal data, and the log's question is "what was used, by
 * which agent, when" — not "what was said".
 *
 * Exactly one principal per row (the CHECK): the connection key or the agent
 * connection the call arrived through, or the knowledge-base page whose
 * script made the call as the person viewing it (`page_path`). Key and
 * connection cascade, so deleting a key for good, revoking-then-erasing a
 * person, or dropping a connection takes its events along — the same contract
 * the LLM-usage rows already keep; a page's events go with the person.
 */
export const agentEvents = pgTable('agent_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  keyId: uuid('key_id').references(() => externalApiKeys.id, { onDelete: 'cascade' }),
  connectionId: uuid('connection_id').references(() => agentConnections.id, { onDelete: 'cascade' }),
  /** The knowledge-base path of the HTML page that made the call, for a page's calls; null otherwise. */
  pagePath: text('page_path'),
  /** `capability` | `tool` | `skill`. */
  kind: text('kind').notNull(),
  /** The MCP server / `.tool` manual (catalog name) for a tool, the skill folder for a skill; null for a capability. */
  manual: text('manual'),
  /** The tool's bare name, or the skill's name. */
  name: text('name').notNull(),
  /**
   * `ok` | `error` | `denied` | `refused`. Denied: the caller's sign-in for the
   * tool was missing, so nothing ran. Refused: the viewer answered a page's
   * request to write with Deny, so nothing ran.
   */
  outcome: text('outcome').notNull(),
  durationMs: integer('duration_ms'),
  /**
   * The bot the call was made as, when its connection was made as one; null
   * when the person acted as themselves. `user_id` stays the person who made
   * the connection, so every event of a bot names both.
   */
  botUserId: uuid('bot_user_id').references(() => users.id, { onDelete: 'restrict' }),
  at: timestamp('at').defaultNow().notNull(),
}, (t) => ({
  // The two read paths: one principal's events, newest first.
  byKey: index('agent_events_by_key').on(t.keyId, t.at),
  byConnection: index('agent_events_by_connection').on(t.connectionId, t.at),
  byPage: index('agent_events_by_page').on(t.userId, t.pagePath, t.at),
  // The retention prune, and per-user counts.
  byAt: index('agent_events_by_at').on(t.at),
  byUser: index('agent_events_by_user').on(t.userId),
  byBot: index('agent_events_by_bot').on(t.botUserId),
  kindCheck: check('agent_events_kind', sql`${t.kind} IN ('capability', 'tool', 'skill')`),
  outcomeCheck: check('agent_events_outcome', sql`${t.outcome} IN ('ok', 'error', 'denied', 'refused')`),
  principalCheck: check(
    'agent_events_principal',
    sql`num_nonnulls(${t.keyId}, ${t.connectionId}, ${t.pagePath}) = 1`,
  ),
}));

/**
 * UNUSED IN THIS RELEASE. It backed the per-session boundary that a deployment
 * now owns for itself, behind the agent read/write hooks; nothing in this
 * package reads or writes it any more. The definition stays for ONE release so
 * that no deployment runs a version in which neither side has the table, and
 * the NEXT release drops it (see `TODOS.md`). Do not build on it.
 */
export const sessionOntologyTouches = pgTable('session_ontology_touches', {
  sessionId: text('session_id').notNull(),
  ontology: text('ontology').notNull(),
  touchedAt: timestamp('touched_at').defaultNow().notNull(),
}, (t) => ({
  // The composite PK leads with `session_id`, so a load-by-session SELECT is
  // already served by the PK index — no separate `by_session` index needed.
  pk: primaryKey({ columns: [t.sessionId, t.ontology] }),
  // Backstop sweep of abandoned runs via `touched_at < cutoff`.
  byTouchedAt: index('session_ontology_touches_by_touched_at').on(t.touchedAt),
}));

/**
 * Deployment-wide settings an admin can change from the setup screen, so a
 * fresh install does not have to be told everything through the environment
 * before it will boot.
 *
 * KEY/VALUE rather than typed columns: the set grows (the KB remote first, the
 * branch model after it), and a migration per setting buys nothing when every
 * value arrives from a text input anyway. Validation lives with the setting's
 * definition, not in the column type.
 *
 * The ENVIRONMENT still wins over anything stored here — a row is a fallback,
 * never an override. That is what lets an existing deployment adopt this table
 * with no behaviour change, and stops a value typed once in a browser from
 * quietly outranking the infrastructure config that is under review.
 */
export const deploymentSettings = pgTable('deployment_settings', {
  key: text('key').primaryKey(),
  /** Ciphertext when `encrypted`, plain text otherwise. */
  value: text('value').notNull(),
  /**
   * Whether `value` is sealed with the secrets key. Stored per row rather than
   * inferred from the key name so a reader never has to know the catalogue to
   * know whether it is holding a secret.
   */
  encrypted: boolean('encrypted').default(false).notNull(),
  /**
   * Who last wrote it. `set null` on delete rather than cascade: erasing a
   * person must not take the deployment's configuration with them.
   */
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * What this deployment presents to claude.ai as a "GitHub Enterprise Server"
 * so that Cowork and claude.ai can add the per-user marketplace: the app id,
 * client id and secrets an Owner pastes into Claude's admin settings. ONE row,
 * generated on first use, replaced whole on rotate. Secrets are sealed with
 * the secrets key, as stored settings are — see
 * `marketplace/github-facade/github-facade-credentials.service.ts`.
 */
export const githubFacadeIdentity = pgTable('github_facade_identity', {
  id: text('id').primaryKey(),
  appId: text('app_id').notNull(),
  clientId: text('client_id').notNull(),
  /** Sealed. */
  clientSecret: text('client_secret').notNull(),
  /** Sealed. */
  webhookSecret: text('webhook_secret').notNull(),
  /** Sealed — PKCS#1 PEM. */
  privateKeyPem: text('private_key_pem').notNull(),
  publicKeyPem: text('public_key_pem').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  rotatedAt: timestamp('rotated_at'),
  /**
   * When an admin said the deployment is registered with their Claude
   * organization; null while it is not. Nothing on the Claude side reports
   * this back, so an admin states it. Not sealed: it is the one fact about
   * this row every signed-in person may read.
   */
  registeredAt: timestamp('registered_at'),
});

/**
 * One-time codes the Claude connect flow issues on the consent page and
 * Anthropic's backend exchanges seconds later — in the database so the
 * replica that issued a code and the replica asked to exchange it agree.
 *
 * Keyed by the PERSON: "one live code per person" is the table's own rule,
 * not a cleanup's. Issuing upserts their row — the newest code overwrites
 * the last in one statement — so the table holds at most one row per user,
 * for as long as the user exists (the row goes with them), and nothing ever
 * has to sweep it. The client id is data the exchange checks, not part of
 * the key: the bridge has one client, and a rotated client id must not leave
 * a dead row behind under the old one. The code's hash is the unique lookup
 * an exchange uses, spent by a conditional update. See
 * `marketplace/github-facade/github-facade-codes.store.ts`.
 */
export const githubFacadeCodes = pgTable('github_facade_codes', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull(),
  codeHash: text('code_hash').notNull().unique(),
  redirectUri: text('redirect_uri').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  consumedAt: timestamp('consumed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

/**
 * Join requests as the platform RECORDS them, distinct from the change
 * request that eventually carries one.
 *
 * A join request used to be nothing but a change request: the endpoint did
 * the branch, the clone, the grant commit, the push and the change request
 * before it answered, so the row and the answer were the same event. The
 * first request from a person is a full clone, which is many seconds on a
 * real repository, and the click looked like a freeze. The record is what
 * lets the click be answered first: the route writes a row and returns, and
 * the git work runs after, against the row.
 *
 * Which makes the row the durable statement "this person asked", and the
 * only one — the change request is a CONSEQUENCE of it, recorded back here
 * as `change_request_number` once it exists. That is the whole reason this
 * is a table and not a queue in memory: a process that dies between the
 * answer and the push must leave the ask behind, and the boot sweep re-runs
 * every row still `pending`.
 *
 *   pending   asked, and the git work has not finished (or has not started)
 *   opened    the change request exists; its number is here
 *   failed    the git work refused, and `failure_reason` says what it said
 *
 * `(requester_email, plugin_key)` is UNIQUE, which is what makes two tabs and
 * two clicks one request: the second ask upserts the same row. A `failed` row
 * is revived to `pending` by the next ask rather than replaced, so a retry
 * continues the recorded request instead of opening a second one.
 *
 * `plugin_key` is the plugin's primary FOLDER below the plugins root — the
 * same key the join BRANCH is cut from, so a record and its branch cannot
 * drift, and renaming the plugin's identity (which moves no folder) orphans
 * no record.
 */
export const pluginJoinRequests = pgTable('plugin_join_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  requesterEmail: encryptedText('requester_email').notNull(), // lowercased at insert
  /** Blind index of `requester_email` — the uniqueness key, the by-requester read and the erasure delete. */
  requesterEmailBidx: blindIndexText('requester_email_bidx').notNull(),
  /** Denormalised for the commit/change-request authorship, like `file_locks.holder_name`. */
  requesterName: encryptedText('requester_name').notNull(),
  pluginKey: text('plugin_key').notNull(),
  status: text('status').notNull().default('pending'),
  /** What the git work said when it refused — shown to the requester verbatim. Encrypted: git quotes identities. */
  failureReason: encryptedText('failure_reason'),
  changeRequestNumber: integer('change_request_number'),
  /**
   * When a process took this row's git work, and the whole of the mutual
   * exclusion over it.
   *
   * A redeploy runs two processes for as long as the changeover takes, and
   * both sweep. Their single-flight maps are per-process, so without this
   * they would clone, commit and push the same branch against the same shared
   * workspace at the same time. Claiming is one conditional UPDATE — the row
   * is taken only if nobody holds it — so the loser simply does not run.
   *
   * A CLAIM EXPIRES, because a process can die holding one and the request
   * would otherwise be owed forever. The window has to exceed the longest
   * honest attempt, which is a first-ever request's full clone; past it, the
   * next sweep or click takes the row over. A row that was never claimed at
   * all — recorded a moment before the process died — is claimable at once,
   * which is the common restart case.
   */
  claimedAt: timestamp('claimed_at'),
  /**
   * WHICH claim `claimed_at` is the liveness of — a fencing token, fresh on
   * every claim.
   *
   * A timestamp alone says a row is held; it cannot say by whom. So a worker
   * that misses the stale window — a long GC pause, a host that froze, a
   * network partition that outlived three beats — carries on believing it
   * holds the row that somebody else has since taken, and its `markOpened`
   * or `markFailed`, addressed by id alone, lands on the NEW attempt: the
   * second worker's run is settled by the first worker's outcome, or a row
   * mid-flight is stamped `failed` under it. Two change requests for one
   * request is the same race a step earlier.
   *
   * Every write that decides or holds the row therefore names the token it
   * believes it holds, and matches nothing if the token has moved on. A
   * superseded worker's writes become no-ops rather than corruption, and it
   * learns it was superseded from its next beat returning false — which is
   * also how it learns the row was DELETED out from under it, the shape
   * account erasure takes.
   */
  claimToken: uuid('claim_token'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (t) => ({
  // One request per person per plugin — the DB's rule, not a caller's. Also
  // the index the plugin listing's by-requester read is served from.
  // Via the blind index, because the encrypted email is randomized.
  requesterPluginUnq: uniqueIndex('plugin_join_requests_requester_bidx_plugin_unq')
    .on(t.requesterEmailBidx, t.pluginKey),
  // The boot sweep: every row still `pending`, without a full scan.
  byStatus: index('plugin_join_requests_by_status').on(t.status),
  statusCheck: check(
    'plugin_join_requests_status',
    sql`${t.status} IN ('pending', 'opened', 'failed')`,
  ),
}));

/**
 * Links an account from an outside system — today an Atlassian (Forge)
 * account id — to a Hexis user, so an embed minted for that account resolves
 * to a person whose read and write access the view obeys.
 *
 * KEPT UNDER ITS ENTERPRISE NAME, deliberately. The table was created by the
 * Bevel Platform's own migration history before the embed moved into Hexis;
 * an upgraded database already holds every link its Jira users made, and
 * nobody is going to re-link. So the core migration creates it only if it is
 * absent and adopts what is there otherwise (see
 * `0017_atlassian_account_links.sql`), and the generic name this table
 * deserves is not worth a data migration for a column nobody reads by name.
 *
 * Not sealed: an Atlassian account id is an opaque identifier from another
 * system, which is the same reason the rest of those are left in the clear.
 *
 * PK is the account id — one Hexis user per Atlassian account — while one
 * user may hold several account ids across sites, which is what `by_user`
 * serves. Links die with the user (`onDelete: 'cascade'`): an erasure request
 * must never be blocked by a leftover embed link.
 */
export const atlassianAccountLinks = pgTable('atlassian_account_links', {
  atlassianAccountId: text('atlassian_account_id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (t) => ({
  byUser: index('atlassian_account_links_by_user').on(t.userId),
}));

/**
 * The ledger of the DATA halves of migrations: the rewrites SQL cannot do
 * because they read sealed columns, run by the application right after the
 * SQL history under the same lock (`migrate.ts`). One row per pass, written
 * in the SAME transaction as the rows it rewrote, so a pass is recorded done
 * exactly when its work is — a crash between the SQL history's own ledger
 * and the pass leaves no row here, and the next start runs the pass. Drizzle's
 * `__drizzle_migrations_core` ledger records only the SQL.
 *
 * The PII backfill of migration 0016 predates this table and keeps its own
 * marker (the nullability of the blind-index columns it finalises).
 */
export const dataMigrations = pgTable('data_migrations', {
  /** The pass, named after the migration whose data half it is: `0020_change_request_body_is_the_description`. */
  name: text('name').primaryKey(),
  appliedAt: timestamp('applied_at').defaultNow().notNull(),
  /** What the pass did, for an operator reading the ledger: rows moved, say. */
  note: text('note'),
});

/**
 * Where the access service's head maps start from after a restart: the last
 * commit a map was made of, and the files of that commit that declare access
 * of their own, each with the id of the file version that declares it. With
 * it a start reads those few versions and what changed since, where it would
 * otherwise read every file version of the knowledge base once.
 *
 * It holds paths and object ids, and no rule: the rules are read from git
 * again. One row per deployment (`key` is fixed). `version` is written as
 * the saving build's reading of the files and git sha (`DbHeadSeedStore`);
 * a row whose `version` is not this build's is not read, because which
 * versions declare something is the saving build's reading of them.
 */
export const accessHeadSeeds = pgTable('access_head_seeds', {
  key: text('key').primaryKey(),
  version: text('version').notNull(),
  commit: text('commit').notNull(),
  /** `[path, object id]` for every file of `commit` that declares access of its own. */
  declaring: jsonb('declaring').notNull().$type<Array<[string, string]>>(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * The shared stores of the state contracts (`contracts/state`): small records
 * one request leaves for a later one, which may land on another
 * server-worker. One table for every store; `store` names which. `value` is
 * plain JSON and is not encrypted, so a store keeps personal data out of it
 * and out of `key` (a key made from an address is hashed by its owner).
 * A row past `expires_at` reads as absent and is removed by a sweep.
 */
export const sharedState = pgTable(
  'shared_state',
  {
    store: text('store').notNull(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.store, t.key] }), index('shared_state_expires_at_idx').on(t.expiresAt)],
);

/**
 * The git repositories of one deployment. A deployment had one; it can now
 * hold several, and a space names the one its files live in.
 *
 *   primary   the repository the deployment had first. Its row has the key
 *             `primary`; its address and credential stay in the deployment
 *             settings, so `url` and `credential_sealed` are null.
 *   managed   a bare repository Hexis keeps itself, with no remote.
 *   external  a repository at `url`, reached with the token in
 *             `credential_sealed`.
 *
 * `key` is the short name a workspace id carries (`~<key>~<branch>`), so it
 * is lowercase letters, digits and hyphens and never changes.
 * `credential_sealed` is the access token, encrypted with the deployment's
 * `SECRETS_ENC_KEY` (`TokenCrypto`). In this row and not in the secrets
 * vault: a vault entry is read by any tool that declares a variable of its
 * name. The `last_sync_*` columns say how the last exchange with the remote
 * went.
 */
export const repositories = pgTable('repositories', {
  id: uuid('id').defaultRandom().primaryKey(),
  key: text('key').notNull(),
  source: text('source').notNull(),
  url: text('url'),
  credentialSealed: text('credential_sealed'),
  defaultBranch: text('default_branch').notNull(),
  /** `hexis`: changes are made in Hexis and pushed. `both`: commits made on the host are taken in too. */
  syncDirection: text('sync_direction').notNull().default('hexis'),
  /** The host whose pull requests mirror this repository's change requests; null when none do. */
  crMirror: text('cr_mirror'),
  lastSyncCommit: text('last_sync_commit'),
  lastSyncAt: timestamp('last_sync_at'),
  lastSyncError: text('last_sync_error'),
  // Why the last exchange failed, as a word the interface can act on
  // (`credentials`: ask for a new token). Null with no error.
  lastSyncErrorKind: text('last_sync_error_kind'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  createdBy: uuid('created_by').references(() => users.id),
}, (t) => ({
  keyUnq: uniqueIndex('repositories_key_unq').on(t.key),
  sourceCheck: check('repositories_source', sql`${t.source} IN ('primary', 'managed', 'external')`),
  syncDirectionCheck: check('repositories_sync_direction', sql`${t.syncDirection} IN ('hexis', 'both')`),
  crMirrorCheck: check(
    'repositories_cr_mirror',
    sql`${t.crMirror} IS NULL OR ${t.crMirror} IN ('github', 'gitlab', 'azure-devops')`,
  ),
}));

/**
 * Which pull request on a git host mirrors which change request
 * (`modules/change-request-mirror`). One row per mirrored change request, made
 * at the first attempt to open its pull request.
 *
 * `host_id` is the host's own name for the pull request (GitHub's number,
 * GitLab's iid, Azure DevOps' id); null until the host has opened it.
 * `host_state` is the state the host last answered. `sent_hash` is a hash of
 * the title and description last sent, so an edit is told from no change
 * without keeping the text a second time. `last_error` is what the last
 * failed call said, cleared by the next one that works.
 */
export const changeRequestMirrors = pgTable('change_request_mirrors', {
  id: uuid('id').defaultRandom().primaryKey(),
  changeRequestNumber: integer('change_request_number').notNull().references(() => changeRequests.number, { onDelete: 'cascade' }),
  // A repository that is removed takes the record of its pull requests with it.
  repositoryId: uuid('repository_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  host: text('host').notNull(),
  hostId: text('host_id'),
  url: text('url'),
  hostState: text('host_state'),
  mergeCommit: text('merge_commit'),
  sentHash: text('sent_hash'),
  // Encrypted: a host's refusal can quote a branch name or a title.
  lastError: encryptedText('last_error'),
  lastErrorAt: timestamp('last_error_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (t) => ({
  numberUnq: uniqueIndex('change_request_mirrors_number_unq').on(t.changeRequestNumber),
  byRepository: index('change_request_mirrors_by_repository').on(t.repositoryId),
  hostCheck: check('change_request_mirrors_host', sql`${t.host} IN ('github', 'gitlab', 'azure-devops')`),
  hostStateCheck: check(
    'change_request_mirrors_host_state',
    sql`${t.hostState} IS NULL OR ${t.hostState} IN ('open', 'merged', 'closed')`,
  ),
}));

/**
 * Every piece of content of the default branch: one row per file of every
 * space, one per space, and one per node that lives in no space. Text is in
 * `content`; a binary file has its bytes in git or object storage
 * (`blob_id`, `storage_url`) and what could be read out of it in
 * `extracted_text`.
 *
 * `id` is the internal key and never leaves the database. `public_id` is the
 * id a page declares for itself, when it declares one. `path` is the path
 * inside the space, with no leading slash; a node outside any space has
 * neither a space nor a path.
 *
 * A removed node keeps its row with `deleted_at` set, so it can be restored
 * and its history stays readable. The unique indexes cover live rows only,
 * so a new file can take the path of a removed one. `version` goes up with
 * every change of the row.
 */
export const nodes = pgTable('nodes', {
  id: uuid('id').defaultRandom().primaryKey(),
  publicId: text('public_id'),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  spaceId: uuid('space_id').references((): AnyPgColumn => spaces.id, { onDelete: 'restrict' }),
  path: text('path'),
  content: text('content'),
  /** The content's object id in the space's repository; null for a node with no repository. */
  blobId: text('blob_id'),
  /** The file's git mode (`100644`, `100755`, `120000`); null for a node that is not a file. */
  mode: text('mode'),
  storageUrl: text('storage_url'),
  extractedText: text('extracted_text'),
  meta: jsonb('meta').notNull().default({}).$type<Record<string, unknown>>(),
  sizeBytes: integer('size_bytes'),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: uuid('updated_by').references(() => users.id),
  deletedAt: timestamp('deleted_at'),
}, (t) => ({
  // One live node per path of a space.
  spacePathUnq: uniqueIndex('nodes_space_path_unq')
    .on(t.spaceId, t.path)
    .where(sql`${t.deletedAt} IS NULL AND ${t.path} IS NOT NULL`),
  // One live node per declared id.
  publicIdUnq: uniqueIndex('nodes_public_id_unq')
    .on(t.publicId)
    .where(sql`${t.deletedAt} IS NULL AND ${t.publicId} IS NOT NULL`),
  // Listing a folder is a prefix match on the path, which needs this operator class.
  bySpacePath: index('nodes_by_space_path').on(t.spaceId, t.path.op('text_pattern_ops')),
  byKind: index('nodes_by_kind').on(t.kind),
  pathNeedsSpace: check('nodes_path_needs_space', sql`${t.path} IS NULL OR ${t.spaceId} IS NOT NULL`),
}));

/**
 * A space: a named collection of content in one of the two apps. A space is
 * itself a node of kind `space` (its `id` is that node's, and that node has
 * no space of its own), so access rules and links can name it like any other
 * node.
 *
 * A space with a repository is the folder `folder` of it (`''` is the whole
 * repository). A space with none keeps its content in the database only. A
 * personal space belongs to one person. A renamed space keeps its earlier
 * names in `former_names`, so old paths still find it.
 */
export const spaces = pgTable('spaces', {
  id: uuid('id').primaryKey().references((): AnyPgColumn => nodes.id),
  app: text('app').notNull(),
  name: text('name').notNull(),
  // One line on what the space is for, shown on its card and in its settings.
  description: text('description').notNull().default(''),
  kind: text('kind').notNull().default('space'),
  ownerUserId: uuid('owner_user_id').references(() => users.id),
  repositoryId: uuid('repository_id').references(() => repositories.id, { onDelete: 'restrict' }),
  folder: text('folder').notNull().default(''),
  formerNames: jsonb('former_names').notNull().default([]).$type<string[]>(),
  // The commit of the repository's default branch the space's nodes were
  // last made equal to. Null: never, so the next projection reads the whole folder.
  nodesCommit: text('nodes_commit'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  createdBy: uuid('created_by').references(() => users.id),
  deletedAt: timestamp('deleted_at'),
}, (t) => ({
  // Names are compared without case: a space is the first part of a path.
  nameUnq: uniqueIndex('spaces_name_unq').on(sql`lower(${t.name})`).where(sql`${t.deletedAt} IS NULL`),
  appCheck: check('spaces_app', sql`${t.app} IN ('knowledge', 'skills')`),
  kindCheck: check('spaces_kind', sql`${t.kind} IN ('space', 'personal')`),
  personalHasOwner: check('spaces_personal_has_owner', sql`${t.kind} <> 'personal' OR ${t.ownerUserId} IS NOT NULL`),
}));

/**
 * A typed link from one node to another: `kind` says what the link means.
 * One row per (from, to, kind). A link goes with either of its nodes.
 */
export const edges = pgTable('edges', {
  id: uuid('id').defaultRandom().primaryKey(),
  fromNode: uuid('from_node').notNull().references(() => nodes.id, { onDelete: 'cascade' }),
  toNode: uuid('to_node').notNull().references(() => nodes.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (t) => ({
  // Also serves "what does this node link to".
  unq: uniqueIndex('edges_from_to_kind_unq').on(t.fromNode, t.toNode, t.kind),
  // "What links to this node".
  byTarget: index('edges_by_target').on(t.toNode, t.kind),
}));

/**
 * The earlier versions of a node whose history is not in git: one row per
 * version, holding what the node was. `deleted` marks the version at which
 * it was removed. Old rows are pruned by `saved_at`.
 */
export const nodeVersions = pgTable('node_versions', {
  nodeId: uuid('node_id').notNull().references(() => nodes.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  name: text('name').notNull(),
  content: text('content'),
  meta: jsonb('meta').notNull().default({}).$type<Record<string, unknown>>(),
  deleted: boolean('deleted').notNull().default(false),
  savedBy: uuid('saved_by').references(() => users.id),
  savedAt: timestamp('saved_at').defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.nodeId, t.version] }),
  // The retention sweep: everything saved before a date.
  bySavedAt: index('node_versions_by_saved_at').on(t.savedAt),
}));

/**
 * The queue of changes waiting to be applied, one queue per workspace. An
 * entry is one unit of change (a save of several files, a merge, a commit
 * that arrived from the host) and its files are in `change_queue_items`.
 * Entries of one workspace are applied strictly in the order of `id`.
 *
 * `workspace_id` is the repository-qualified workspace the entry belongs to.
 * For a space with no repository it is `space:<space id>`.
 *
 *   waiting    not applied yet
 *   applying   a runner has taken it
 *   applied    done; `commit_sha` names the commit when there is one
 *   conflict   it could not be applied over what is there; a person decides
 *   failed     an attempt broke; `last_error` says how, `attempts` how often
 *
 * The author columns are kept as `pending_commits` keeps them: sealed, with
 * a blind index for account erasure, and the person behind a bot beside it.
 */
export const changeQueue = pgTable('change_queue', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  repositoryId: uuid('repository_id').references(() => repositories.id),
  branch: text('branch').notNull().default(''),
  kind: text('kind').notNull(),
  crNumber: integer('cr_number'),
  /** For a merge or an incoming entry: the commits it brings, as the runner needs them. */
  commits: text('commits'),
  message: text('message'),
  authorEmail: encryptedText('author_email').notNull(), // lowercased at insert
  /** Blind index of `author_email`, for the erasure lookup. */
  authorEmailBidx: blindIndexText('author_email_bidx').notNull(),
  authorName: encryptedText('author_name').notNull(),
  /**
   * The person who made the connection, when the author above is a BOT acting
   * through it (`modules/bots`). Null for a person's own change.
   */
  madeByEmail: encryptedText('made_by_email'),
  /** Blind index of `made_by_email`, for the erasure lookup. */
  madeByEmailBidx: blindIndexText('made_by_email_bidx'),
  madeByName: encryptedText('made_by_name'),
  status: text('status').notNull().default('waiting'),
  attempts: integer('attempts').notNull().default(0),
  // Encrypted: git failure output can quote author identities and paths.
  lastError: encryptedText('last_error'),
  commitSha: text('commit_sha'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  appliedAt: timestamp('applied_at'),
}, (t) => ({
  // The runner's read: the entries of one workspace, in order.
  byWorkspace: index('change_queue_by_workspace').on(t.workspaceId, t.id),
  byStatus: index('change_queue_by_status').on(t.status),
  kindCheck: check('change_queue_kind', sql`${t.kind} IN ('save', 'merge', 'incoming')`),
  statusCheck: check(
    'change_queue_status',
    sql`${t.status} IN ('waiting', 'applying', 'applied', 'conflict', 'failed')`,
  ),
}));

/**
 * The files of one queue entry, in the order they are applied (`seq`).
 * `path` is a repository path, or a space path for a space with no
 * repository. A move names where the file goes in `new_path`. Small text
 * rides in `content`; anything else is already in the repository as
 * `blob_id`.
 */
export const changeQueueItems = pgTable('change_queue_items', {
  queueId: bigint('queue_id', { mode: 'number' }).notNull().references(() => changeQueue.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  operation: text('operation').notNull(),
  path: text('path').notNull(),
  newPath: text('new_path'),
  nodeId: uuid('node_id').references(() => nodes.id, { onDelete: 'set null' }),
  content: text('content'),
  blobId: text('blob_id'),
  mode: text('mode'),
}, (t) => ({
  pk: primaryKey({ columns: [t.queueId, t.seq] }),
  operationCheck: check('change_queue_items_operation', sql`${t.operation} IN ('write', 'delete', 'move')`),
}));

/**
 * Everyone and everything an access rule can name: a person (by address), a
 * group, a role, an agent, a plugin, and the two words `everyone` and
 * `agents`. Part of the access index, which is written from the rules files
 * and answers listing questions; the access engine's verdict stays the truth.
 *
 * A person is keyed by the blind index of their address, as every table that
 * keys by an address is, and has no name here. Everything else is keyed by
 * (kind, name). `user_id` links a person to their account once they have one.
 */
export const principals = pgTable('principals', {
  id: uuid('id').defaultRandom().primaryKey(),
  kind: text('kind').notNull(),
  name: text('name'),
  email: encryptedText('email'), // lowercased at insert
  /** Blind index of `email`: the uniqueness key, the lookup and the erasure delete. */
  emailBidx: blindIndexText('email_bidx'),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (t) => ({
  kindNameUnq: uniqueIndex('principals_kind_name_unq').on(t.kind, t.name).where(sql`${t.name} IS NOT NULL`),
  // Via the blind index, because the encrypted email is randomized.
  personUnq: uniqueIndex('principals_person_bidx_unq').on(t.emailBidx).where(sql`${t.kind} = 'person'`),
  kindCheck: check(
    'principals_kind',
    sql`${t.kind} IN ('person', 'group', 'role', 'agent', 'plugin', 'everyone', 'agents')`,
  ),
  identityCheck: check(
    'principals_identity',
    sql`(${t.kind} = 'person' AND ${t.emailBidx} IS NOT NULL) OR (${t.kind} <> 'person' AND ${t.name} IS NOT NULL)`,
  ),
}));

/**
 * The access index: one row per (node, principal, verb) a rules file states.
 * `node_id` is the folder or file the rule is on, `source_node_id` the rules
 * file it was written from, so a changed rules file replaces exactly its own
 * rows. `deny` marks a rule that takes the verb away.
 */
export const accessGrants = pgTable('access_grants', {
  id: uuid('id').defaultRandom().primaryKey(),
  nodeId: uuid('node_id').notNull().references(() => nodes.id, { onDelete: 'cascade' }),
  principalId: uuid('principal_id').notNull().references(() => principals.id, { onDelete: 'cascade' }),
  verb: text('verb').notNull(),
  deny: boolean('deny').notNull().default(false),
  sourceNodeId: uuid('source_node_id').references(() => nodes.id, { onDelete: 'cascade' }),
}, (t) => ({
  unq: uniqueIndex('access_grants_unq').on(t.nodeId, t.principalId, t.verb, t.deny),
  byPrincipal: index('access_grants_by_principal').on(t.principalId),
  verbCheck: check('access_grants_verb', sql`${t.verb} IN ('read', 'write', 'download', 'owner')`),
}));

/**
 * Who is in which group, for the access index: `member_id` is a member of
 * `group_id`. A member can itself be a group.
 */
export const principalMembers = pgTable('principal_members', {
  groupId: uuid('group_id').notNull().references(() => principals.id, { onDelete: 'cascade' }),
  memberId: uuid('member_id').notNull().references(() => principals.id, { onDelete: 'cascade' }),
}, (t) => ({
  pk: primaryKey({ columns: [t.groupId, t.memberId] }),
  // "Which groups is this principal in".
  byMember: index('principal_members_by_member').on(t.memberId),
}));
