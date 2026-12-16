import type { Principal } from './principal.js';

/** Who is creating something: the person, or the person an agent acts for. */
export interface Creator {
  /** The account, when the caller has one to name. */
  id?: string;
  name: string;
  email: string;
}

/**
 * The read rule of someone who starts a new folder at the top of a space
 * they cannot read. Read is default deny, so without it the folder would
 * vanish from its own creator.
 */
export interface ICreatorAccess {
  /**
   * Call before a create at `wsRelPath`. When the create starts a new folder
   * at the top of a space whose top the creator cannot read, the folder's
   * node is made at once with a read rule for the creator: on the main
   * branch and for a draft alike. Any other create needs nothing and gets
   * nothing. If the create then fails, an empty reserved folder is left.
   */
  grantForCreate(workspaceId: string, creator: Creator, wsRelPath: string, kind: 'file' | 'dir'): Promise<void>;
}

/** The creator as a principal, with a display name the entry grammar accepts. */
export function creatorPrincipal(creator: Creator): Principal {
  return { kind: 'user', email: creator.email, displayName: safeDisplayName(creator) };
}

function safeDisplayName(creator: Creator): string {
  const strip = (s: string) =>
    // eslint-disable-next-line no-control-regex -- the same control-char guard `validatePrincipal` has
    s.replace(/[<>#:\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return strip(creator.name) || strip(creator.email.split('@')[0] ?? '') || 'KB user';
}
