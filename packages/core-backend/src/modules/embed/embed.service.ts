import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { ACCOUNT_DEACTIVATED_MESSAGE, timingSafeStringEqual } from '../auth/index.js';
import jwt from 'jsonwebtoken';
import type { AuthUser, IGitService, IVersionControlService } from '@bevel-software/platform-shared';
import { suggestionsBranchPrefixFor } from '@bevel-software/platform-shared';
import { logger } from '../../shared/logging.js';
import { workspaceIdForBranch } from '../../shared/workspace-id.js';
import type { KbContext } from '../../shared/kb-context.js';
import type { IAccessControl } from '../access/index.js';
import { changeRequestLink, changeRequestLinkBase } from '../version-control/index.js';
import type { FileReaderRegistry } from '../workspace/index.js';
import type { WriteValidator } from '../kb-fs/index.js';
import type {
  EmbedAuthPort,
  EmbedFileView,
  EmbedLinkedAccount,
  EmbedPageView,
  EmbedLockResult,
  EmbedNodeIdResolver,
  EmbedWorkspacePort,
  EmbedProposalResult,
  EmbedSubject,
  EmbedTokenResult,
  EmbedViewer,
  IEmbedService,
} from './embed.interface.js';
import {
  EmbedAccessError,
  EmbedLockedError,
  EmbedNodeNotFoundError,
  EmbedTokenError,
} from './embed.errors.js';
import { parseEmbedRef, EmbedRefParseError, isSafeRepoRelativeEmbedPath } from './embed-link.js';
import type { IAccountLinkService } from './account-link.service.js';

const log = logger('embed');

/**
 * Lifetime of a token `open_page` mints (`kind: user`). The token rides in
 * the tool's result, so it sits in the chat transcript, and whoever holds it
 * reads and edits that one file as the token's user until it expires. Five
 * minutes (Razvan, 2026-10-09; one hour before, two before that): a token
 * copied out of a transcript stops working almost at once. A view left open
 * longer is not ended by it — the MCP App view asks its host to call
 * `open_page` again when a call is refused for the token, and carries on with
 * the fresh one (see `mcp-app/page.html`).
 */
export const EMBED_USER_TOKEN_TTL_SECONDS = 5 * 60;

/**
 * Lifetime of a token the Atlassian connector mints through the shared-secret
 * route (`kind: atlassian`). One hour, unchanged: the connector frames
 * `/embed` directly and has no host to renew a token through, and its mint
 * contract does not change (Decision 9 of the parent specification).
 */
export const EMBED_CONNECTOR_TOKEN_TTL_SECONDS = 60 * 60;

/** What the embed's config needs from the deployment's. */
export interface EmbedConfig {
  readonly jwtSecret: string;
  readonly embedSharedSecret: string;
  readonly publicFrontendUrl: string;
  readonly kbDirName: string;
}

/**
 * An embed token's claims as the service works with them, once verified.
 * The token itself is deliberately pseudonymous and placeless — it travels as
 * an iframe URL parameter, so it never carries a direct identifier (an
 * address, a name), and the file's path travels only SEALED (see
 * {@link SignedEmbedClaims}). An id is the whole of the identity, and
 * everything human-readable is resolved server-side from it.
 */
interface EmbedClaims {
  scope: 'embed';
  /** Which kind of id `sub` is. */
  kind: 'user' | 'atlassian';
  /** A Hexis user id, or an outside account id. */
  sub: string;
  repoRelative: string;
  /** Heading anchor the view should open at; absent = the top of the file. */
  slug?: string;
}

/**
 * What a token's payload carries. A JWT is signed, not encrypted, and anyone
 * holding the frame's address can decode it, so the place it opens (the path
 * and the heading) is in it only as `seal`: encrypted and authenticated under
 * a key of its own, opened by the server alone. A viewer who may not read the
 * page learns nothing about it from the token.
 */
interface SignedEmbedClaims {
  scope: 'embed';
  kind: 'user' | 'atlassian';
  sub: string;
  /** The place, sealed: base64url of IV, GCM tag and the ciphertext of a {@link SealedPlace}. */
  seal: string;
}

/** What a token's `seal` opens to. */
interface SealedPlace {
  repoRelative: string;
  slug?: string;
}

/** Resolved viewer identity for an embed request. */
interface ResolvedIdentity {
  /** Whether the token's id resolved to a user at all. */
  linked: boolean;
  user: AuthUser | null;
  /** Read access on the token's file — always false when unresolved (default-deny). */
  canRead: boolean;
  canWrite: boolean;
}

export class EmbedService implements IEmbedService {
  /**
   * Embed tokens are signed with a key DERIVED from the JWT secret (HMAC with
   * a fixed label) rather than the secret itself — domain separation, so an
   * embed token can never be replayed as a session JWT, nor the reverse. The
   * label is part of the token format: changing it invalidates every live
   * token, so it does not change.
   */
  private readonly signingKey: string;
  /**
   * The key that seals the path and heading inside a token, derived the same way under a
   * label of its own, so it is never the signing key nor the session secret.
   * Part of the token format, like the signing label.
   */
  private readonly sealKey: Buffer;

  constructor(
    private readonly config: EmbedConfig,
    private readonly kb: KbContext,
    private readonly workspaceService: EmbedWorkspacePort,
    private readonly accessControl: IAccessControl,
    private readonly authService: EmbedAuthPort,
    private readonly versionControlService: IVersionControlService,
    private readonly gitService: IGitService,
    private readonly accountLinks: IAccountLinkService,
    private readonly readers: FileReaderRegistry,
    /**
     * The pre-disk write gate every other write surface runs — the file
     * editor's and the agent tools' `roles.yaml` validity check. An embed
     * save or proposal writes through `workspaceService.writeFile`, which
     * puts bytes on disk without one, so the gate is asked here first.
     */
    private readonly validateWrite: WriteValidator,
    /** See {@link EmbedNodeIdResolver} — core has none, so core refuses an id reference. */
    private readonly resolveNodeId: EmbedNodeIdResolver | null = null,
  ) {
    this.signingKey = createHmac('sha256', config.jwtSecret)
      .update('bevel-embed-token-v1')
      .digest('hex');
    this.sealKey = createHmac('sha256', config.jwtSecret).update('bevel-embed-path-seal-v1').digest();
  }

  // ── mint ───────────────────────────────────────────────────────────────────

  sharedSecretConfigured(): boolean {
    return this.config.embedSharedSecret.length > 0;
  }

  verifySharedSecret(secret: string | undefined): boolean {
    const expected = this.config.embedSharedSecret;
    if (!expected || !secret) return false;
    // The one constant-time comparison the platform has (the password hash's).
    return timingSafeStringEqual(secret, expected);
  }

  async mintForUser(input: { userId: string; reference: string }): Promise<EmbedTokenResult> {
    if (!input.userId) throw new EmbedAccessError('Missing user id');
    return this.mint({ kind: 'user', userId: input.userId }, input.reference);
  }

  async mintToken(input: {
    accountId: string;
    email?: string;
    reference: string;
  }): Promise<EmbedTokenResult> {
    if (!input.accountId) throw new EmbedAccessError('Missing Atlassian account id');
    // The optional allowed-email-domains guard: a viewer whose domain may not
    // reach the knowledge base must not receive a token either. With a guard
    // configured and no email sent we fail CLOSED — we then cannot confirm the
    // viewer is allowed. (Unchanged from the connector's contract.)
    const email = input.email?.trim().toLowerCase() || undefined;
    if (!this.authService.isEmailDomainAllowed(email ?? '')) {
      throw new EmbedAccessError('Your email domain is not permitted to view this content');
    }
    const minted = await this.mint({ kind: 'atlassian', accountId: input.accountId }, input.reference);
    // The connector's host sizes its frame to the content (the issue panel
    // grows with the page), so its view is told to report its height; the
    // MCP path says nothing, and its host's fixed reading pane stays.
    return { ...minted, embedUrl: this.embedUrlFor(minted.token, { sizing: 'content' }) };
  }

  /**
   * The one mint. Resolves the reference to a path on the default branch,
   * confirms the FILE EXISTS, and signs the claims.
   *
   * Access is NOT checked here and must not be: the two callers check it
   * their own way — `open_page` has already answered the caller the way
   * `read_file` would (refusal and all) before it asks for a token, and the
   * connector's mint is for an account that may not be linked to anyone yet.
   * The load path gates content on the resolved identity's read access, which
   * is the gate that decides what anybody sees.
   */
  private async mint(subject: EmbedSubject, reference: string): Promise<EmbedTokenResult> {
    const ref = parseEmbedRef(reference, this.config.kbDirName);
    let repoRelative: string;
    if ('nodeId' in ref) {
      // One dot-less segment is an id by the copy-link's shape — and ALSO a
      // legal root-level file name (`readme`, `LICENSE`). A file that is
      // actually there wins: it is what the caller named, and `open_page`
      // has just read it by that very path.
      if (isSafeRepoRelativeEmbedPath(ref.nodeId) && (await this.fileExists(ref.nodeId))) {
        repoRelative = ref.nodeId;
      } else {
        // A bare id is the app's copy-link form. Resolving it needs a node
        // graph, which core does not have; a deployment that does registers a
        // resolver (see `EmbedNodeIdResolver`).
        const resolved = this.resolveNodeId ? await this.resolveNodeId(ref.nodeId) : null;
        if (!resolved) throw new EmbedRefParseError(noFileAt(ref.nodeId));
        // The resolver runs for no viewer in particular, so what it resolved
        // to is not said back: a dead id is refused naming the id as given.
        if (!(await this.fileExists(resolved))) throw new EmbedNodeNotFoundError(noFileAt(ref.nodeId));
        repoRelative = resolved;
      }
    } else {
      repoRelative = ref.repoRelative;
      // Existence at mint time, so a dead reference fails where the caller can
      // still say something about it rather than inside a rendered iframe. A
      // stat, not a read: a deck or a workbook can be hundreds of megabytes,
      // and the view fetches its bytes later, from `/raw`, if at all.
      await this.assertExists(repoRelative);
    }
    const claims: SignedEmbedClaims = {
      scope: 'embed',
      kind: subject.kind,
      sub: subject.kind === 'user' ? subject.userId : subject.accountId,
      seal: this.seal({ repoRelative, slug: ref.slug }),
    };
    const expiresIn =
      subject.kind === 'user' ? EMBED_USER_TOKEN_TTL_SECONDS : EMBED_CONNECTOR_TOKEN_TTL_SECONDS;
    const token = jwt.sign(claims, this.signingKey, { expiresIn });
    return { token, embedUrl: this.embedUrlFor(token) };
  }

  /**
   * The view's address — what a host frames. `sizing: 'content'` tells the
   * view its host sizes the frame to the content and wants the height
   * reported; absent, the host's fixed pane is kept.
   */
  embedUrlFor(token: string, opts: { sizing?: 'content' } = {}): string {
    const sizing = opts.sizing === 'content' ? '&sizing=content' : '';
    return `${this.config.publicFrontendUrl}/embed?token=${encodeURIComponent(token)}${sizing}`;
  }

  /** The app's home: where a viewer who may not read the page is pointed. */
  private appHomeUrl(): string {
    return `${this.config.publicFrontendUrl}/`;
  }

  /** A file's address in the app — what a link opens in a new tab. */
  appUrlFor(repoRelative: string, slug?: string): string {
    const wsPath = [this.config.kbDirName, ...repoRelative.split('/')]
      .map(encodeURIComponent)
      .join('/');
    const branch = encodeURIComponent(this.kb.defaultBranch);
    const anchor = slug ? `#${encodeURIComponent(slug)}` : '';
    return `${this.config.publicFrontendUrl}/workspace/${branch}/${wsPath}${anchor}`;
  }

  // ── read ───────────────────────────────────────────────────────────────────

  async loadFile(token: string): Promise<EmbedFileView> {
    const claims = this.verifyToken(token);
    const { linked, canRead, canWrite } = await this.resolveIdentity(claims);
    const linkPage = `${this.config.publicFrontendUrl}/embed/link`;

    // Default-deny, exactly as the app does: nothing about the file leaves
    // the backend until the token's identity resolves AND may read it — not
    // its text, and not its name, path, address or kind either. The gated
    // view carries only the status the page needs for its prompt, built
    // before anything is derived from the path, so it is the same for every
    // page this viewer may not read. That includes `linkUrl`: the link page
    // without the token (which differs per page); the view adds the token it
    // already holds when it opens the link.
    if (!linked || !canRead) {
      return {
        linked,
        canRead: false,
        canWrite: false,
        linkUrl: linkPage,
        appUrl: this.appHomeUrl(),
        kbDirName: this.config.kbDirName,
        branch: this.kb.defaultBranch,
        content: '',
      };
    }
    const reader = this.readers.readerFor(claims.repoRelative);
    const base: EmbedPageView = {
      nodeName: nodeNameFor(claims.repoRelative),
      repoRelative: claims.repoRelative,
      workspacePath: this.wsPathFor(claims.repoRelative),
      kbDirName: this.config.kbDirName,
      branch: this.kb.defaultBranch,
      appUrl: this.appUrlFor(claims.repoRelative, claims.slug),
      ...(claims.slug ? { heading: claims.slug } : {}),
      content: '',
      contentIsText: reader.textEditable,
      linked: true,
      canRead: true,
      canWrite,
      linkUrl: `${linkPage}?token=${encodeURIComponent(token)}`,
    };

    // A renderer that reads BYTES is handed none here — it fetches them from
    // `/api/embed/raw` under this same token, which keeps a document or an
    // image out of a JSON payload and off the base64 round trip.
    if (!reader.textEditable) return base;
    const bytes = await this.readFileBytes(claims.repoRelative);
    const result = await reader.read(bytes, claims.repoRelative);
    // A refusal IS the file's honest textual answer (unreadable binary under
    // an extension the fallback reader took), and the app shows it as text —
    // but it is not the file's text, so the view neither claims it is nor
    // offers to save over the bytes it stands for. `save` holds the same line.
    const isText = result.kind === 'text';
    const content = isText ? result.text : result.kind === 'refusal' ? result.message : '';
    return { ...base, content, contentIsText: isText, canWrite: canWrite && isText };
  }

  /**
   * Refuse to write text over a file whose bytes are not text: the reader
   * that would show it answers a refusal, not the content, and a save would
   * replace a binary with the viewer's draft.
   */
  /** A file a page draws rather than a page: bytes no reader edits as text, or an SVG. */
  private isAsset(repoRelative: string): boolean {
    return !this.readers.readerFor(repoRelative).textEditable || /\.svg$/i.test(repoRelative);
  }

  private async assertTextEditable(repoRelative: string): Promise<void> {
    const reader = this.readers.readerFor(repoRelative);
    if (!reader.textEditable) throw new EmbedAccessError('This file is not editable as text');
    const result = await reader.read(await this.readFileBytes(repoRelative), repoRelative);
    if (result.kind !== 'text') throw new EmbedAccessError('This file is not editable as text');
  }

  async readBytes(token: string, path?: string): Promise<{ bytes: Buffer; path: string }> {
    const claims = this.verifyToken(token);
    const { linked, user, canRead } = await this.resolveIdentity(claims);
    if (!linked || !user) throw new EmbedAccessError('This view is not linked to an account');
    // A viewer who may not read the embedded page is refused before `path`
    // is even looked at, in one sentence that names nothing: the refusal of
    // a picture beside the page would otherwise name the page's folder.
    if (!canRead) throw new EmbedAccessError(NO_ACCESS_TO_PAGE);
    // A path beside the embedded file — the pictures a markdown page shows.
    // Resolved relative to the embedded file's own folder, then gated on the
    // viewer's read access for THAT file: the token scopes the view to one
    // page, never to one page's read permissions.
    const target = path ? resolveBeside(claims.repoRelative, path) : claims.repoRelative;
    if (target === null) throw new EmbedAccessError('That path is not inside this knowledge base');
    // ONE page, as the token promises: beside the page only an ASSET it draws
    // is served — a file no reader edits as text, or an SVG, the one text
    // format a page shows as a picture. Another page's text never comes
    // through this token; that page opens in the app, under its own view.
    if (target !== claims.repoRelative && !this.isAsset(target)) {
      throw new EmbedAccessError('This view shows one page; another page opens in the app');
    }
    const workspaceId = this.defaultWorkspaceId();
    if (!(await this.accessControl.canRead(workspaceId, user.email, target))) {
      throw new EmbedAccessError(`You don't have permission to read "${target}".`);
    }
    return { bytes: await this.readFileBytes(target), path: target };
  }

  // ── write ──────────────────────────────────────────────────────────────────

  async acquireLock(token: string): Promise<EmbedLockResult> {
    const { user, wsPath } = await this.requireEditor(token);
    const result = await this.versionControlService.acquireLock(
      this.defaultWorkspaceId(),
      this.kb.defaultBranch,
      wsPath,
      user,
    );
    return result.acquired
      ? { acquired: true }
      : { acquired: false, holderName: result.lock.holderName };
  }

  async heartbeat(token: string): Promise<void> {
    const claims = this.verifyToken(token);
    const { user, canWrite } = await this.resolveIdentity(claims);
    if (!user) return; // nothing held — nothing to keep alive
    const workspaceId = this.defaultWorkspaceId();
    const wsPath = this.wsPathFor(claims.repoRelative);
    // Write access is asked again on every renewal: the token outlives the
    // permission it was minted under, and a writer who lost it must not keep
    // a lock alive that shuts out the people who still have it. The lock
    // goes HERE, not only when the view hears the refusal: a frame that is
    // gone, or a host that never delivers the 403, would otherwise leave the
    // file shut to the writers who still have access until the TTL. Letting
    // go takes no access — the version-control service releases only a lock this user holds.
    if (!canWrite) {
      await this.versionControlService.releaseLockNoCommit(workspaceId, this.kb.defaultBranch, wsPath, user);
      throw new EmbedAccessError();
    }
    await this.versionControlService.heartbeatLock(workspaceId, this.kb.defaultBranch, wsPath, user);
  }

  async cancel(token: string): Promise<void> {
    const claims = this.verifyToken(token);
    const { user } = await this.resolveIdentity(claims);
    if (!user) return;
    await this.versionControlService.releaseLockNoCommit(
      this.defaultWorkspaceId(),
      this.kb.defaultBranch,
      this.wsPathFor(claims.repoRelative),
      user,
    );
  }

  async save(token: string, content: string): Promise<void> {
    const { claims, user, wsPath } = await this.requireEditor(token);
    await this.assertTextEditable(claims.repoRelative);
    // The write gate before the lock: a text the gate refuses (a `roles.yaml`
    // that would not parse) never takes a lock it has nothing to write under.
    await this.validateWrite(wsPath, content);
    const workspaceId = this.defaultWorkspaceId();
    // Bytes reach the disk ONLY under a lock this viewer holds. ASK who holds
    // it rather than acquiring again: `acquire` is strict and refuses a live
    // lock even to its own holder (so an agent sharing the user id cannot
    // steal a human's edit), which turned every Save into a 409 against the
    // writer's own Edit lock. This is the check the app's file routes make
    // (`workspace.routes` `withLock`). A viewer whose lock lapsed — a frame
    // hidden past the TTL — takes it again if it is free, and is refused if
    // somebody else took it: writing first and finding out at the release
    // would leave their text on disk under the other editor's lock.
    await this.ensureHoldsLock(workspaceId, wsPath, user);
    try {
      await this.workspaceService.writeFile(workspaceId, wsPath, content);
      // Release commits + pushes the on-disk bytes through the background
      // queue — the same path the app's file page takes out of edit mode.
      await this.versionControlService.releaseLock(workspaceId, this.kb.defaultBranch, wsPath, user);
    } catch (err) {
      await this.versionControlService
        .releaseLockNoCommit(workspaceId, this.kb.defaultBranch, wsPath, user)
        .catch((cleanupErr) => {
          // Best-effort cleanup failed — say so, so a stuck lock is
          // diagnosable, then rethrow the save's own error below.
          log.error(
            `releaseLockNoCommit failed during save cleanup ` +
              `(workspace=${workspaceId} path=${wsPath} user=${user.id})`,
            cleanupErr,
          );
          return undefined;
        });
      throw err;
    }
  }

  /**
   * File the edit as a change request authored by the viewer, on their own
   * personal suggestions branch — the same branch and the same one-request
   * bundle the app's "Propose changes" uses, so a reader who proposes from a
   * chat and from the app lands in one place.
   *
   * No lock: nothing touches the default branch, and the suggestions branch
   * is this person's own.
   *
   * The write is COMMITTED here, synchronously, before the request is opened.
   * `workspaceService.writeFile` only puts bytes on disk — the app's file
   * routes commit by releasing the lock they took, which enqueues the commit
   * for the background worker. Neither is usable here: without a commit the
   * branch head never moves, and the request opens against a tree identical
   * to its base — `changedFiles: 0`, and a reviewer told "this pull request
   * has no file changes to approve" about a proposal that is sitting
   * uncommitted on disk. An ENQUEUED commit has the same problem with a race
   * on top of it. `commitChanges` commits and pushes before returning, which
   * is what the one other server-side propose flow (the plugin join request)
   * does for exactly this reason.
   */
  async propose(token: string, content: string): Promise<EmbedProposalResult> {
    const claims = this.verifyToken(token);
    const { user, canRead } = await this.resolveIdentity(claims);
    if (!user) throw new EmbedAccessError('Link your account to propose a change');
    // Read access is the floor for proposing: a change request quotes the
    // file's new text beside its old, so proposing on a file you may not read
    // would publish what you were not allowed to see.
    if (!canRead) throw new EmbedAccessError(NO_ACCESS_TO_PAGE);
    // The guard a save runs: a proposal is text, so what it proposes over
    // has to be text too — a PDF, an image or bytes under a markdown name
    // are refused here as they are on Save, not committed as text.
    await this.assertTextEditable(claims.repoRelative);
    const wsPath = this.wsPathFor(claims.repoRelative);
    // The same write gate as a save, before a branch is made for the text: a
    // proposal is a commit, and a commit of an unparseable `roles.yaml` is
    // exactly what the gate exists to keep out of the repository.
    await this.validateWrite(wsPath, content);
    const branch = `${suggestionsBranchPrefixFor({ email: user.email, id: user.id })}knowledge`;
    // Create the branch when it is not there yet; an existing one is reused,
    // which is what bundles a person's proposals into one request. Asked of
    // ORIGIN first: a second proposal finds the branch already pushed, and
    // creating it again would fail as a non-fast-forward push, not as
    // "already exists" — the race between the two is still caught below.
    // Created through the version-control service, under its branch-lifecycle lock,
    // as every branch the app creates is: creating one is the one operation
    // that can bring a "gone" branch back under a retirement's feet.
    if (!(await this.gitService.remoteBranchExists(this.defaultWorkspaceId(), branch))) {
      await this.versionControlService
        .createBranch(this.defaultWorkspaceId(), branch, this.kb.defaultBranch)
        .catch((err: unknown) => {
          if (err instanceof Error && /already exists|non-fast-forward|fetch first/i.test(err.message)) return;
          throw err;
        });
    }
    // The suggestions branch is a draft with no checkout: read from the repository, written as the person's save.
    const workspace = await (this.workspaceService.openForReading
      ? this.workspaceService.openForReading(branch)
      : this.workspaceService.getOrCreateForBranch(branch));
    // One proposal at a time per file on this branch: two from the same
    // person landing together would otherwise write over each other before
    // either commit staged the file, and one would commit the other's text.
    // The workspace service's own per-path turn is that queue — the one the
    // app's file routes take around a write whose decision spans more than
    // one call — and the write inside takes the same turn, re-entrantly.
    await this.workspaceService.withPathTurn(workspace.id, wsPath, async () => {
      await this.workspaceService.writeFile(workspace.id, wsPath, content, { author: user });
      // Scoped to the one path this proposal is about: the suggestions branch
      // is shared by everything this person has proposed, and a bare commit
      // would sweep in another in-flight write of theirs under this message.
      await this.versionControlService.commitChanges(
        workspace.id,
        user,
        `Propose changes to ${claims.repoRelative}`,
        [wsPath],
      );
    });
    try {
      const created = await this.versionControlService.openChangeRequest(workspace.id, user, {
        sourceBranch: branch,
        targetBranch: this.kb.defaultBranch,
        title: `Changes from ${user.name}. Knowledge`,
      });
      return {
        branch,
        ...(typeof created?.number === 'number'
          ? { number: created.number, url: this.changeRequestUrl(created.number) }
          : {}),
      };
    } catch (err) {
      // The person's one open Knowledge request already covers this branch —
      // which is the state this method is trying to reach, not a failure. The
      // refusal names it, so point at it.
      const existing = duplicateRequestNumber(err);
      if (existing === null) throw err;
      return { branch, number: existing, url: this.changeRequestUrl(existing) };
    }
  }

  // ── account links ──────────────────────────────────────────────────────────

  async linkAccount(token: string, userId: string): Promise<void> {
    const claims = this.verifyToken(token);
    // Only an outside account has anything to link; a token already minted
    // for a Hexis user names its person and must not re-point at another.
    if (claims.kind !== 'atlassian') {
      throw new EmbedAccessError('This view is already signed in');
    }
    await this.accountLinks.link(claims.sub, userId);
  }

  async listLinkedAccounts(userId: string): Promise<EmbedLinkedAccount[]> {
    const rows = await this.accountLinks.listForUser(userId);
    return rows.map((r) => ({
      atlassianAccountId: r.atlassianAccountId,
      createdAt: r.createdAt.getTime(),
    }));
  }

  async unlinkAccount(userId: string, accountId: string): Promise<boolean> {
    return this.accountLinks.unlink(userId, accountId);
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /**
   * Make sure `user` holds an EDIT lock on `wsPath` on the default branch:
   * keep it when they already do, take it when nobody does (an expired row
   * reads as none), refuse with the holder's name when somebody else does.
   */
  private async ensureHoldsLock(workspaceId: string, wsPath: string, user: AuthUser): Promise<void> {
    const branch = this.kb.defaultBranch;
    const current = await this.versionControlService.getLock(workspaceId, branch, wsPath);
    if (current) {
      // A coordination hold grants no write authority, so it is not "ours"
      // for a save even when the id matches.
      if (current.holderUserId === user.id && current.mode !== 'coordination') return;
      throw new EmbedLockedError(current.holderName);
    }
    const taken = await this.versionControlService.acquireLock(workspaceId, branch, wsPath, user);
    if (!taken.acquired) throw new EmbedLockedError(taken.lock.holderName);
  }

  private defaultWorkspaceId(): string {
    return workspaceIdForBranch(this.kb.defaultBranch);
  }

  private wsPathFor(repoRelative: string): string {
    return `${this.config.kbDirName}/${repoRelative}`;
  }

  /**
   * A change request's address, through the same builder the version-control tools
   * use — so a proposal made from a chat and one made by an agent point at
   * the same place, path prefix of a proxied deployment included.
   */
  private changeRequestUrl(number: number): string {
    return changeRequestLink(number, changeRequestLinkBase(this.config.publicFrontendUrl)).url;
  }

  /**
   * Resolve, authorize and locate an edit. Throws `EmbedAccessError` when the
   * identity does not resolve or may not write. Returns the user (for lock
   * attribution) and the workspace-relative path.
   */
  private async requireEditor(
    token: string,
  ): Promise<{ claims: EmbedClaims; user: AuthUser; wsPath: string }> {
    const claims = this.verifyToken(token);
    const { user, canWrite } = await this.resolveIdentity(claims);
    if (!user) throw new EmbedAccessError('Link your account to edit');
    if (!canWrite) throw new EmbedAccessError();
    await this.workspaceService.getOrCreateForBranch(this.kb.defaultBranch);
    return { claims, user, wsPath: this.wsPathFor(claims.repoRelative) };
  }

  async viewerOf(token: string): Promise<EmbedViewer> {
    const claims = this.verifyToken(token);
    const identity = await this.resolveIdentity(claims);
    return { ...identity, repoRelative: claims.repoRelative };
  }

  /** Resolve the token's identity to a user + read/write verdicts. */
  private async resolveIdentity(claims: EmbedClaims): Promise<ResolvedIdentity> {
    const unresolved: ResolvedIdentity = { linked: false, user: null, canRead: false, canWrite: false };
    const userId =
      claims.kind === 'user' ? claims.sub : await this.accountLinks.getUserId(claims.sub);
    if (!userId) return unresolved;
    const user = await this.authService.getUserById(userId);
    if (!user) return unresolved;
    // The gate every credential passes: a token minted for an account an
    // admin has since switched off reads, saves and proposes nothing, and is
    // told what every other door tells that person.
    if (!(await this.authService.isActive(userId))) throw new EmbedAccessError(ACCOUNT_DEACTIVATED_MESSAGE);
    const workspaceId = this.defaultWorkspaceId();
    const canRead = await this.accessControl.canRead(workspaceId, user.email, claims.repoRelative);
    // Write implies read in the access resolver; the `canRead &&` guard pins
    // that here, so no caller can see canWrite without canRead.
    const canWrite =
      canRead && (await this.accessControl.canWrite(workspaceId, user.email, claims.repoRelative));
    return { linked: true, user, canRead, canWrite };
  }

  /** Whether `repoRelative` is a file on the default branch — a stat, never a read. */
  private async fileExists(repoRelative: string): Promise<boolean> {
    try {
      await this.assertExists(repoRelative);
      return true;
    } catch (err) {
      if (err instanceof EmbedNodeNotFoundError) return false;
      throw err;
    }
  }

  /** The typed 404 of {@link readFileBytes}, for a reference, without reading a byte. */
  private async assertExists(repoRelative: string): Promise<void> {
    const workspaceId = this.defaultWorkspaceId();
    await this.workspaceService.getOrCreateForBranch(this.kb.defaultBranch);
    if (!(await this.workspaceService.isFile(workspaceId, this.wsPathFor(repoRelative)))) {
      throw new EmbedNodeNotFoundError(`${repoRelative} doesn't exist on ${this.kb.defaultBranch}`);
    }
  }

  private async readFileBytes(repoRelative: string): Promise<Buffer> {
    const workspaceId = this.defaultWorkspaceId();
    await this.workspaceService.getOrCreateForBranch(this.kb.defaultBranch);
    try {
      const read = await this.workspaceService.readFileBinary(workspaceId, this.wsPathFor(repoRelative));
      return Buffer.isBuffer(read) ? read : Buffer.from(read);
    } catch (err) {
      // A missing file is a bad or stale reference, not a server fault —
      // surface it as a typed 404 so the view says what is wrong instead of
      // showing a 500. Everything else (EACCES, EIO, …) stays unexpected.
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
        throw new EmbedNodeNotFoundError(
          `${repoRelative} doesn't exist on ${this.kb.defaultBranch}`,
        );
      }
      throw err;
    }
  }

  private verifyToken(token: string): EmbedClaims {
    let decoded: unknown;
    try {
      decoded = jwt.verify(token, this.signingKey);
    } catch {
      throw new EmbedTokenError();
    }
    const c = decoded as Partial<SignedEmbedClaims> & {
      accountId?: unknown;
      repoRelative?: unknown;
      slug?: unknown;
    };
    if (c?.scope !== 'embed') throw new EmbedTokenError();
    // The path and heading, opened from the seal. A token minted before they
    // were sealed carries them in the clear as `repoRelative` and `slug`;
    // those live an hour at most, so an upgrade would otherwise expire every
    // open panel on the spot, and reading the old spelling keeps them working
    // until then.
    const place =
      typeof c.seal === 'string'
        ? this.open(c.seal)
        : typeof c.repoRelative === 'string' && c.repoRelative
          ? { repoRelative: c.repoRelative, slug: typeof c.slug === 'string' ? c.slug : undefined }
          : null;
    if (!place) throw new EmbedTokenError();
    const { repoRelative, slug } = place;
    // A token minted by the release BEFORE the subject was generalised keyed
    // the identity on `accountId` alone. Those were minted for two hours, so an upgrade
    // would otherwise expire every open Atlassian panel on the spot; reading
    // the old spelling costs one branch and keeps them working.
    if (typeof c.accountId === 'string' && c.accountId) {
      return { scope: 'embed', kind: 'atlassian', sub: c.accountId, repoRelative, slug };
    }
    if ((c.kind !== 'user' && c.kind !== 'atlassian') || typeof c.sub !== 'string' || !c.sub) {
      throw new EmbedTokenError();
    }
    return { scope: 'embed', kind: c.kind, sub: c.sub, repoRelative, slug };
  }

  /** Seal a token's place: AES-256-GCM under the seal key, a fresh IV each time. */
  private seal(place: SealedPlace): string {
    const iv = randomBytes(SEAL_IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.sealKey, iv);
    const sealed = Buffer.concat([cipher.update(JSON.stringify(place), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
  }

  /** Open a seal, or null when it does not open: altered, truncated, or sealed under another key. */
  private open(seal: string): SealedPlace | null {
    const raw = Buffer.from(seal, 'base64url');
    if (raw.length <= SEAL_IV_BYTES + SEAL_TAG_BYTES) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.sealKey, raw.subarray(0, SEAL_IV_BYTES));
      decipher.setAuthTag(raw.subarray(SEAL_IV_BYTES, SEAL_IV_BYTES + SEAL_TAG_BYTES));
      const plain = Buffer.concat([
        decipher.update(raw.subarray(SEAL_IV_BYTES + SEAL_TAG_BYTES)),
        decipher.final(),
      ]);
      const place = JSON.parse(plain.toString('utf8')) as Partial<SealedPlace> | null;
      if (typeof place?.repoRelative !== 'string' || !place.repoRelative) return null;
      return { repoRelative: place.repoRelative, slug: typeof place.slug === 'string' ? place.slug : undefined };
    } catch {
      // Authentication failed (the token is not one this server sealed), or
      // what opened is not a place.
      return null;
    }
  }
}

const SEAL_IV_BYTES = 12;
const SEAL_TAG_BYTES = 16;

/**
 * The one refusal a viewer who may not read the embedded page gets from raw
 * and propose. Fixed, so it names no path and is the same for every page.
 */
const NO_ACCESS_TO_PAGE = "You don't have access to this page.";

/** A mint's refusal of a reference by id: the id as given, never a path it resolved to. */
function noFileAt(nodeId: string): string {
  return `No file at the reference '${nodeId}'`;
}

/** Display name = file basename without its extension. */
function nodeNameFor(repoRelative: string): string {
  const base = repoRelative.split('/').pop() ?? repoRelative;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * A path written relative to `from`'s folder, resolved to a repo-relative
 * path — or null when it escapes the repository or is otherwise unsafe.
 * A path with a leading slash (`/x`) is taken from the repository root:
 * that is the form the embed view sends, translating the workspace path a
 * renderer hands it.
 */
export function resolveBeside(from: string, path: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(path)) return null;
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  // Judged again decoded: `%0a` is a newline once the escape is undone.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(decoded)) return null;
  const absolute = decoded.startsWith('/');
  const base = absolute ? [] : from.split('/').slice(0, -1);
  const parts = [...base];
  for (const seg of decoded.replace(/^\/+/, '').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      // Out of the repository — never a path this view may serve.
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.length > 0 ? parts.join('/') : null;
}

/**
 * The number of the open request the server says already covers this branch
 * pair, or null when the failure was something else. The refusal carries the
 * number precisely so a caller can point at the request instead of treating
 * the state as broken.
 */
function duplicateRequestNumber(err: unknown): number | null {
  const detail = (err as { details?: { existingNumber?: unknown }; existingNumber?: unknown } | null) ?? null;
  const candidate = detail?.details?.existingNumber ?? detail?.existingNumber;
  if (typeof candidate === 'number') return candidate;
  if (err instanceof Error) {
    // The refusal's own sentence ("An open change request already exists
    // from … to … (#12)"), and only that shape: a count or a numeric token
    // after some other "already" is not a request.
    const match = /change request already exists[^#]*#(\d+)/i.exec(err.message);
    if (match) return Number(match[1]);
  }
  return null;
}
