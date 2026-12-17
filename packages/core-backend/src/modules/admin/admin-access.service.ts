import type { IAccessControl } from '../access/index.js';
import { logger } from '../../shared/logging.js';

const log = logger('admin');
import { canonicalEmail } from '../../shared/email-identity.js';
import type { IAdminAccessService } from './admin.interface.js';

/**
 * Admin = a member of the `Admin` role, directly or through a group, or a
 * deployment owner: the access model's one answer (`IAccessControl.isAdmin`),
 * the same on every repository and branch.
 */
export class AdminAccessService implements IAdminAccessService {
  constructor(
    private readonly accessControl: Pick<IAccessControl, 'isAdmin'>,
    /**
     * Emails treated as admin WITHOUT asking the access model: the env
     * bootstrap admin (`ADMIN_EMAIL`). It is the way in when nothing else
     * works (the roles cannot be read, the database holds none yet);
     * membership here tracks the env var, so removing the var removes the
     * privilege.
     */
    private readonly alwaysAdminEmails: string[] = [],
  ) {}

  async isAdmin(email: string | undefined): Promise<boolean> {
    if (!email) return false;
    const normalized = canonicalEmail(email);
    if (this.alwaysAdminEmails.includes(normalized)) return true;
    try {
      return await this.accessControl.isAdmin(email);
    } catch (err) {
      // Any failure (the roles could not be read) resolves to "not admin",
      // the safe default. Logged so a lockout it causes can be diagnosed.
      log.warn('isAdmin resolution failed:', { err });
      return false;
    }
  }
}
