import { and, desc, eq } from 'drizzle-orm';
import { canonicalEmail } from '../../shared/email-identity.js';
import { accessRequests, pgErrorCode, type DbExecutor } from '../database/index.js';
import type { AccessVerb } from './access-index.contract.js';

export type AccessRequestStatus = 'pending' | 'approved' | 'declined';

/** One request for a verb on a node. */
export interface AccessRequestRecord {
  readonly id: string;
  readonly requesterEmail: string;
  readonly requesterName: string;
  readonly nodeId: string;
  readonly verb: AccessVerb;
  readonly note: string | null;
  readonly status: AccessRequestStatus;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly createdAt: Date;
}

export interface NewAccessRequest {
  readonly requesterEmail: string;
  readonly requesterName: string;
  readonly nodeId: string;
  readonly verb: AccessVerb;
  readonly note?: string | null;
}

/** The requests for access: who asks for which verb on which node, and what became of it. */
export interface IAccessRequestStore {
  /** The pending request of this requester for this verb on this node, made when there is none. Asking twice gives the same one. */
  open(request: NewAccessRequest): Promise<AccessRequestRecord>;
  byId(id: string, tx?: DbExecutor): Promise<AccessRequestRecord | null>;
  /** The requests of one requester on one node, newest first. */
  ofRequester(email: string, nodeId: string): Promise<AccessRequestRecord[]>;
  /** Every pending request of one requester, on any node. */
  pendingOf(email: string): Promise<AccessRequestRecord[]>;
  /** The pending requests on a node, oldest first. */
  pendingOn(nodeId: string): Promise<AccessRequestRecord[]>;
  /** Answer a pending request. False when it was answered already. */
  decide(id: string, status: 'approved' | 'declined', by: string | null, tx?: DbExecutor): Promise<boolean>;
  /** Take out every request of a person, when their account is erased. */
  eraseRequester(email: string, tx?: DbExecutor): Promise<void>;
}

const UNIQUE_VIOLATION = '23505';

export class DbAccessRequestStore implements IAccessRequestStore {
  constructor(private readonly db: DbExecutor) {}

  async open(request: NewAccessRequest): Promise<AccessRequestRecord> {
    const email = canonicalEmail(request.requesterEmail);
    const pending = and(
      eq(accessRequests.requesterEmailBidx, email),
      eq(accessRequests.nodeId, request.nodeId),
      eq(accessRequests.verb, request.verb),
      eq(accessRequests.status, 'pending'),
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const [held] = await this.db.select().from(accessRequests).where(pending).limit(1);
      if (held) return held as AccessRequestRecord;
      try {
        const [made] = await this.db
          .insert(accessRequests)
          .values({
            requesterEmail: email,
            requesterEmailBidx: email,
            requesterName: request.requesterName,
            nodeId: request.nodeId,
            verb: request.verb,
            note: request.note?.trim() || null,
          })
          .returning();
        return made as AccessRequestRecord;
      } catch (err) {
        // Two asks at once: the other one made it. Read it.
        if (pgErrorCode(err) !== UNIQUE_VIOLATION) throw err;
      }
    }
    throw new Error('the request could not be recorded');
  }

  async byId(id: string, tx: DbExecutor = this.db): Promise<AccessRequestRecord | null> {
    const [row] = await tx.select().from(accessRequests).where(eq(accessRequests.id, id)).limit(1);
    return (row as AccessRequestRecord | undefined) ?? null;
  }

  async ofRequester(email: string, nodeId: string): Promise<AccessRequestRecord[]> {
    const rows = await this.db
      .select()
      .from(accessRequests)
      .where(and(eq(accessRequests.requesterEmailBidx, canonicalEmail(email)), eq(accessRequests.nodeId, nodeId)))
      .orderBy(desc(accessRequests.createdAt));
    return rows as AccessRequestRecord[];
  }

  async pendingOf(email: string): Promise<AccessRequestRecord[]> {
    const rows = await this.db
      .select()
      .from(accessRequests)
      .where(and(eq(accessRequests.requesterEmailBidx, canonicalEmail(email)), eq(accessRequests.status, 'pending')));
    return rows as AccessRequestRecord[];
  }

  async pendingOn(nodeId: string): Promise<AccessRequestRecord[]> {
    const rows = await this.db
      .select()
      .from(accessRequests)
      .where(and(eq(accessRequests.nodeId, nodeId), eq(accessRequests.status, 'pending')))
      .orderBy(accessRequests.createdAt);
    return rows as AccessRequestRecord[];
  }

  async decide(id: string, status: 'approved' | 'declined', by: string | null, tx: DbExecutor = this.db): Promise<boolean> {
    const changed = await tx
      .update(accessRequests)
      .set({ status, decidedBy: by, decidedAt: new Date() })
      .where(and(eq(accessRequests.id, id), eq(accessRequests.status, 'pending')))
      .returning({ id: accessRequests.id });
    return changed.length > 0;
  }

  async eraseRequester(email: string, tx: DbExecutor = this.db): Promise<void> {
    await tx.delete(accessRequests).where(eq(accessRequests.requesterEmailBidx, canonicalEmail(email)));
  }
}
