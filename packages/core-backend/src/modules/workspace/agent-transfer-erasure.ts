/**
 * The slice of account erasure (an `IErasureParticipant`, see the auth
 * module) for files in transit: the uploads an agent sent and has not applied
 * yet, and the downloads it asked for and has not fetched.
 *
 * Their records are kept in the deployment's shared state, where every
 * server-worker reads them, and each names the account it belongs to and the
 * file by its name. They are short-lived (a link is good for a quarter of an
 * hour), and erasure does not wait for that: the records and the bytes go
 * with the account.
 *
 * Two passes. `before` removes what is there when the erasure starts; it is
 * idempotent, so an erasure that fails later and is retried loses nothing by
 * it. A request already under way can still leave a record while the erasure
 * runs, so the same removal runs once more after the account is gone, when
 * its credentials no longer open anything.
 */
export function agentTransferErasure(stores: ReadonlyArray<{ forgetUser(userId: string): Promise<void> }>): {
  before(target: { userId: string }): Promise<void>;
  inTransaction(tx: unknown, target: { userId: string }): Promise<() => Promise<void>>;
} {
  // Every store is asked, whatever an earlier one answered: the second pass
  // runs after the account is gone, where a retry of the erasure finds no
  // account and would never reach a store this one skipped. The first failure
  // is still the erasure's to report.
  const forget = async (userId: string): Promise<void> => {
    const outcomes = await Promise.allSettled(stores.map((store) => store.forgetUser(userId)));
    const failed = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    if (failed) throw failed.reason;
  };
  return {
    before: (target) => forget(target.userId),
    inTransaction: async (_tx, target) => () => forget(target.userId),
  };
}
