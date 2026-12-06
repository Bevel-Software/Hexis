/**
 * Whether a statement's failure is the server's own answer (it names a
 * severity), as opposed to no answer at all: the statement's time ran out,
 * the socket broke.
 *
 * The difference is what is known afterwards. Answered, the statement did
 * not run and the connection is as it was. Not answered, the statement may
 * still run on the server, and the connection's session is in a state
 * nobody knows: it is not used again, and ending it is what gives back
 * whatever the statement took.
 */
export function answeredByServer(err: unknown): boolean {
  return typeof err === 'object' && err !== null && typeof (err as { severity?: unknown }).severity === 'string';
}
