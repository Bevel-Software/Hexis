import {
  PERSONAL_DIR,
  personalFolderLeaf,
  personalLeafHoldsId,
  type FileTreeEntry,
} from '@bevel-software/platform-shared';

/** The one name the tree shows a person's own knowledge folder by. */
export const PERSONAL_ENTRY_NAME = 'Personal';

/**
 * The knowledge root's children with the caller's personal folder taken out
 * of them, and the "Personal" entry to show in its place.
 *
 * The folder lives at `<knowledge root>/personal/<email part>-<id>/`. The
 * one at exactly that path is preferred; failing it, one carrying the id
 * (made under an earlier email part). Which folder is really the person's is
 * the server's to say, by the folder's rules: every write under the entry
 * asks it first and goes where it answers. Whether or not it exists, the entry is
 * there (`exists: false` gives a folder that is not on disk yet, at the path
 * a first write will make). The raw `personal` folder is left in the tree
 * only when it holds something else — files a knowledge base already kept
 * there; nobody else's personal folder reaches the tree, because the server
 * lists no folder its reader may not read.
 */
export function splitPersonalFolder(
  knowledgeRoot: FileTreeEntry,
  user: { id: string; email: string },
): { personal: FileTreeEntry; exists: boolean; children: FileTreeEntry[] } {
  const children = knowledgeRoot.children ?? [];
  const parent = children.find((c) => c.type === 'directory' && c.name === PERSONAL_DIR);
  const leaves = (parent?.children ?? []).filter((c) => c.type === 'directory' && personalLeafHoldsId(c.name, user.id));
  const own = leaves.find((c) => c.name === personalFolderLeaf(user)) ?? leaves[0];
  const personal: FileTreeEntry = own
    ? { ...own, name: PERSONAL_ENTRY_NAME }
    : {
        name: PERSONAL_ENTRY_NAME,
        relativePath: `${knowledgeRoot.relativePath}/${PERSONAL_DIR}/${personalFolderLeaf(user)}`,
        type: 'directory',
        children: [],
      };
  if (!parent) return { personal, exists: !!own, children };
  const rest = (parent.children ?? []).filter((c) => c !== own);
  return {
    personal,
    exists: !!own,
    children: rest.length > 0 ? children.map((c) => (c === parent ? { ...parent, children: rest } : c)) : children.filter((c) => c !== parent),
  };
}
