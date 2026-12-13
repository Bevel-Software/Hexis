/**
 * Contract for the deployment admin check. A user is an admin iff they hold the
 * `Admin` role, or are the deployment's owner — the access model's own answer
 * (`isAdmin`). Async because resolving it reads the deployment's roles and
 * groups. Kept as an interface so tests
 * can swap a static stub without loading the access tree.
 */
export interface IAdminAccessService {
  isAdmin(email: string | undefined): Promise<boolean>;
}
