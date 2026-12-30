import { forCaller } from '../../shared/http-errors.js';
import { hasHttpStatus } from '../tool-helpers/index.js';

/**
 * The error of a removal that landed while the folder it emptied could not be
 * kept, for the app's routes and the agent tools alike: it says what landed
 * and what did not. A reason written for the caller (an error with a status:
 * a lock held by someone else is a 409) stays the original error, its type,
 * status and payload deciding the response, with this said before its
 * message. Any other reason is a failure of ours, kept as the `cause` and
 * never quoted.
 */
export function folderNotKept(err: unknown, removedPath: string, dir: string): Error {
  const context = `"${removedPath}" was removed, but its folder "${dir}" could not be kept`;
  if (err instanceof Error && hasHttpStatus(err)) {
    err.message = `${context}: ${err.message}`;
    return err;
  }
  return forCaller(new Error(`${context}.`, { cause: err }));
}
