/** A branch of the first repository, as the browser API names it. */
export const primaryBranch = (name: string): string => `~primary~${name}`;
export const primaryWorkspaceId = (name: string): string => encodeURIComponent(primaryBranch(name));
