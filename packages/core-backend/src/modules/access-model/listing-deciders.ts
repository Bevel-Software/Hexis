/**
 * Which files decide what a listing of a branch shows, by their content.
 *
 * An edit of any other existing file leaves every listing as it was: the
 * paths are the same, and access is not in a file's content. A
 * `.bevelignore` at any depth removes paths from every listing, so whoever
 * announces a change of one must not mark it "listing unchanged".
 *
 * `repoRelativePath` is relative to the repository root, with forward slashes.
 */
export function decidesListing(repoRelativePath: string): boolean {
  return repoRelativePath.slice(repoRelativePath.lastIndexOf('/') + 1) === '.bevelignore';
}

/**
 * Whether a commit that edited one existing file left every listing as it
 * was. `undefined` (the commit was not such an edit, or could not be told)
 * is no.
 */
export function listingUnchangedBy(contentEdit: object | undefined, repoRelativePath: string): boolean {
  return contentEdit !== undefined && !decidesListing(repoRelativePath);
}
