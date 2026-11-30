/**
 * Which of `holders` (the accounts holding a record in an upload or download
 * store) no longer exist. An account that cannot be asked about (the database
 * is out of reach) is taken to exist: nothing is removed on a question that
 * was not answered, and the next sweep asks again. `what` names what the
 * account holds, for the warning, which is the calling store's to give.
 */
export async function accountsGone(
  holders: Iterable<string>,
  accountExists: (userId: string) => Promise<boolean>,
  what: 'an upload' | 'a download',
  log: { warn(message: string, details: { err: unknown }): void },
): Promise<string[]> {
  const gone: string[] = [];
  for (const userId of new Set(holders)) {
    try {
      if (!(await accountExists(userId))) gone.push(userId);
    } catch (err) {
      log.warn(`could not ask whether an account with ${what} still exists; left for the next sweep:`, { err });
    }
  }
  return gone;
}
