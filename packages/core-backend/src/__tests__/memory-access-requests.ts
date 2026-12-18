import type { AccessRequestRecord, IAccessRequestStore, NewAccessRequest } from '../modules/access-index/index.js';

/**
 * The requests for access kept in this process, for a suite with no
 * database. It keeps the rule the table keeps: one pending request per
 * requester, node and verb.
 */
export class MemoryAccessRequests implements IAccessRequestStore {
  rows: AccessRequestRecord[] = [];

  async open(request: NewAccessRequest): Promise<AccessRequestRecord> {
    const held = this.rows.find(
      (r) => r.status === 'pending' && r.requesterEmail === request.requesterEmail && r.nodeId === request.nodeId && r.verb === request.verb,
    );
    if (held) return held;
    const made: AccessRequestRecord = {
      id: `request-${this.rows.length + 1}`,
      requesterEmail: request.requesterEmail,
      requesterName: request.requesterName,
      nodeId: request.nodeId,
      verb: request.verb,
      note: request.note?.trim() || null,
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      createdAt: new Date(),
    };
    this.rows.push(made);
    return made;
  }

  async byId(id: string): Promise<AccessRequestRecord | null> {
    return this.rows.find((r) => r.id === id) ?? null;
  }

  async ofRequester(email: string, nodeId: string): Promise<AccessRequestRecord[]> {
    return this.rows.filter((r) => r.requesterEmail === email && r.nodeId === nodeId).reverse();
  }

  async pendingOf(email: string): Promise<AccessRequestRecord[]> {
    return this.rows.filter((r) => r.requesterEmail === email && r.status === 'pending');
  }

  async pendingOn(nodeId: string): Promise<AccessRequestRecord[]> {
    return this.rows.filter((r) => r.nodeId === nodeId && r.status === 'pending');
  }

  async decide(id: string, status: 'approved' | 'declined', by: string | null): Promise<boolean> {
    const at = this.rows.findIndex((r) => r.id === id && r.status === 'pending');
    if (at === -1) return false;
    this.rows[at] = { ...this.rows[at]!, status, decidedBy: by, decidedAt: new Date() };
    return true;
  }

  async eraseRequester(email: string): Promise<void> {
    this.rows = this.rows.filter((r) => r.requesterEmail !== email);
  }
}
