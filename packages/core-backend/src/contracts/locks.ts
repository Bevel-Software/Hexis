import type { LockKind } from './state/keyed-lock.contract.js';

/**
 * The lock order of the deployment: every kind of keyed lock, in the one
 * order they may be taken in.
 *
 * A holder may only ask for a kind FURTHER DOWN this list (a higher rank);
 * the lock refuses anything else. That single rule is what keeps two
 * operations from each holding what the other waits for, on one worker or
 * across several, so a new kind is added here, in its place in the order,
 * and nowhere else. Ranks leave gaps for a distribution's own kinds.
 *
 * Reading the list top to bottom is reading the widest operation first: a
 * plugin being set up contains branch work, which contains file writes,
 * which contain git in a checkout, which contains the repository's own
 * bookkeeping.
 */
export const LOCKS = {
  /**
   * A save of the setup screen: one at a time for the deployment, whichever
   * server-worker serves it. One key. Before everything, the startup phase
   * included: the save that completes setup runs the phase inside it. Waited
   * for as long as a phase may take, since a save may be behind one.
   */
  setupSave: { name: 'setup-save', rank: 20, waitMs: 30 * 60_000 },
  /**
   * The knowledge-base startup phase: of several server-workers starting
   * together, one at a time looks at whether it still has to be run. One key.
   * Before everything but a setup save, which runs the phase inside itself:
   * the phase does everything else.
   */
  startupPhase: { name: 'startup-phase', rank: 50 },
  /** Choosing a starter pack: one choice at a time for the deployment. */
  starterPack: { name: 'starter-pack', rank: 100 },
  /** Counting one user's open upload tokens and minting a new one. Key: the user. Held for a moment, around nothing else. */
  uploadSlots: { name: 'upload-slots', rank: 130 },
  /** Counting one user's open download requests and taking a slot for a new one. Key: the user. Held for a moment. */
  downloadSlots: { name: 'download-slots', rank: 140 },
  /** Building one download request: one at a time per user, since a build may hold the whole download limit in memory. Key: the user. */
  downloadBuild: { name: 'download-build', rank: 150 },
  /** Creating, joining or renaming one plugin. Key: the plugin's name. */
  plugin: { name: 'plugin', rank: 200 },
  /** Linking skills into one plugin folder. Key: the folder. */
  pluginLinks: { name: 'plugin-links', rank: 300 },
  /** One caller's namespace of the marketplace repository. Key: the namespace. */
  marketplaceNamespace: { name: 'marketplace-namespace', rank: 350 },
  /**
   * A branch's existence: creating it, deleting it, opening a change request
   * from it, applying one into it. Key: the branch. A protected branch is
   * never a key: nothing can delete it, and the busiest branch must not be
   * a lock every request into it shares.
   */
  branch: { name: 'branch', rank: 400 },
  /**
   * Whether edit locks may be granted on a branch. Taking an edit lock holds
   * it shared; deleting the branch holds it exclusively, so no save can
   * start on a branch that is going away. Key: the branch.
   */
  branchEditing: { name: 'branch-editing', rank: 450 },
  /** Folder structure changes in one checkout (a folder deleted, an emptied folder kept). Key: the checkout. */
  folderStructure: { name: 'folder-structure', rank: 480 },
  /** One change at a time to one file's bytes. Key: the file's resolved path. */
  filePath: { name: 'file-path', rank: 500 },
  /** Git in one checkout: commit, merge, pull, push, and the backup ledger beside it. Key: the workspace id. */
  checkout: { name: 'checkout', rank: 700 },
  /**
   * Making or removing a branch's checkout. Key: the branch. Below `checkout`
   * in the order because git work that holds a checkout's lock is what opens
   * a checkout that is not there yet.
   */
  checkoutSetup: { name: 'checkout-setup', rank: 720 },
  /** Fetching the knowledge-base repository from its remote: one fetch at a time, whichever worker runs it. One key. */
  repositoryFetch: { name: 'repository-fetch', rank: 750 },
  /** The knowledge-base repository's own administration: its making, its configuration, its worktree list. One key. */
  repository: { name: 'repository', rank: 800 },
} as const satisfies Record<string, LockKind>;
