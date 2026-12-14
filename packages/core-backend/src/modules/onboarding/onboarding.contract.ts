/**
 * The starter-pack question as its callers see it: what the routes ask of
 * the service, and the shapes they answer with. The frontend's
 * `starter-packs.api.ts` MIRRORS the two answer types.
 */

import type { AuthUser } from '@bevel-software/platform-shared';
import type { ITreeWalker } from '../../shared/fs.contract.js';
import type { StarterPackSummary } from './starter-packs.js';

/** `GET /api/onboarding/starter-packs`. */
export interface StarterPacksAnswer {
  /** Whether the caller should be asked: an admin, nothing chosen yet, a knowledge folder still new. */
  offered: boolean;
  /** The recorded answer — a pack's id, or `none` — or null while nobody has answered. */
  chosen: string | null;
  /** The packs to choose from, in chip order. Empty for a member, who is never asked. */
  packs: StarterPackSummary[];
  /** The chosen pack, for the first-page prompt — null when none was (or `none` was). */
  chosenPack: ChosenStarterPack | null;
}

export interface ChosenStarterPack {
  id: string;
  name: string;
  /** The team's own "write your first page" request. */
  firstPagePrompt: string;
  /** The Knowledge space the pack made for its pages, by name; null when it is not there (removed, or renamed). */
  space: string | null;
  /**
   * The pack's pages that still hold exactly what the pack wrote, as space
   * paths (`Sales/Customers.md`): those the caller may read, and no other.
   * Placeholders, not pages anyone wrote.
   */
  starterPages: string[];
  /**
   * Whether the pack's space holds a page somebody wrote, as the caller may
   * see it: one that is not a placeholder. It ticks "Write your first page".
   */
  written: boolean;
}

/** `POST /api/onboarding/starter-pack`. */
export interface StarterPackApplied {
  id: string;
  /** The chosen pack's name; null for `none`. */
  name: string | null;
  /** Pages and skills the commit added — what was absent, not what the pack holds. */
  pages: number;
  skills: number;
  /** What to tell the person: "Added 4 pages and 4 skills for Engineering." Empty for `none`. */
  summary: string;
  /** The spaces the pack was written into, by name: its Knowledge space, then its Skills and Tools space. Empty for `none`. */
  spaces: string[];
}

/** A space as the service needs it: its name, who keeps it, and the branch people read it on. */
export interface StarterPackSpace {
  name: string;
  app: 'knowledge' | 'skills';
  source: 'first' | 'hexis' | 'mirror' | 'database';
  defaultBranch: string | null;
}

/** The spaces a pack makes for itself (D126): kept by Hexis, owned by the admin who chose the pack. */
export interface StarterPackSpaces {
  list(): Promise<StarterPackSpace[]>;
  create(request: { app: 'knowledge' | 'skills'; name: string; createdBy: string; creatorEmail: string }): Promise<StarterPackSpace>;
}

/** The workspaces the service reads and writes: a branch's checkout, by its id. */
export interface StarterPackWorkspaces {
  getOrCreateForBranch(branch: string): Promise<{ id: string }>;
  getWorkspacePath(workspaceId: string): Promise<string>;
  hasBootstrappedWorkspace(workspaceId: string): Promise<boolean>;
  /**
   * A default branch's files as they are now (the nodes of its spaces over
   * the working copy), to list and read; null for a branch that has none.
   */
  defaultBranchFiles(workspaceId: string, repoDir: string): (ITreeWalker & { readTextFile(abs: string): Promise<string> }) | null;
}

/**
 * The deployment settings the service keeps its answer and its claim in:
 * `recordIfAbsent` takes the claim, `swapIfValue` takes over an expired one
 * and releases one's own, `record` keeps the answer, `reload` reads what
 * the database (every replica) holds.
 */
export interface StarterPackSettings {
  reload(key: string): Promise<string>;
  record(entries: Record<string, string>, updatedBy: string | null): Promise<void>;
  recordIfAbsent(key: string, value: string, updatedBy: string | null): Promise<boolean>;
  swapIfValue(key: string, expected: string, next: string | null, updatedBy: string | null): Promise<boolean>;
}

/** The plugin creation's identity lock, held over the name check and the commit of a pack's plugins. */
export interface PluginIdentityLocks {
  withIdentities<T>(names: string[], fn: () => Promise<T>): Promise<T>;
  /** The plugin of any Skills and Tools space that answers to `name`, as its catalogue path, or null. */
  pluginNamed(name: string): Promise<string | null>;
}

/**
 * What the onboarding routes depend on. `status` answers anyone signed in;
 * `choose` refuses a member (403), a question no longer asked (409) and a
 * pack that does not exist (404) with a `VersionControlDomainError` carrying that
 * status. The batch write's held-lock refusal, `PathHeldError` (from
 * `kb-fs`), is answered in the route's own words, as a 409 to try again,
 * since nothing was committed. Any other failure is the route's generic 500.
 */
export interface IStarterPackService {
  status(user: Pick<AuthUser, 'email'>): Promise<StarterPacksAnswer>;
  choose(user: AuthUser, id: string): Promise<StarterPackApplied>;
}
