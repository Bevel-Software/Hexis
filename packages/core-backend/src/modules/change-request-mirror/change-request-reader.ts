import { eq } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { changeRequests } from '../database/index.js';
import { repositoryKeyOfBranch } from '../../shared/workspace-id.js';
import type { IChangeRequestReader, MirroredChangeRequest } from './change-request-mirror.contract.js';

/**
 * The change requests as their mirror reads them: the row and nothing
 * computed from git. Read only. Every write of a change request stays with
 * the version-control module.
 */
export class DbChangeRequestReader implements IChangeRequestReader {
  constructor(private readonly db: DbExecutor) {}

  async byNumber(number: number): Promise<MirroredChangeRequest | null> {
    const [row] = await this.db
      .select({
        number: changeRequests.number,
        title: changeRequests.title,
        body: changeRequests.body,
        sourceBranch: changeRequests.sourceBranch,
        targetBranch: changeRequests.targetBranch,
        state: changeRequests.state,
        closedAt: changeRequests.closedAt,
      })
      .from(changeRequests)
      .where(eq(changeRequests.number, number))
      .limit(1);
    if (!row) return null;
    return {
      number: row.number,
      title: row.title,
      description: row.body,
      sourceBranch: row.sourceBranch,
      targetBranch: row.targetBranch,
      state: row.state === 'merged' ? 'merged' : row.state === 'closed' ? 'closed' : 'open',
      settledAt: row.closedAt,
    };
  }

  async openNumbersIn(repositoryKey: string): Promise<number[]> {
    // A request's repository is the one its branch references name.
    const rows = await this.db
      .select({ number: changeRequests.number, sourceBranch: changeRequests.sourceBranch })
      .from(changeRequests)
      .where(eq(changeRequests.state, 'open'));
    return rows.filter((row) => repositoryKeyOfBranch(row.sourceBranch) === repositoryKey).map((row) => row.number);
  }
}
