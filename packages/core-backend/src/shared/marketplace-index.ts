/**
 * The marketplace delivery index's shared contract: the file the compiler
 * writes into the compiled tree and the marketplace module reads back out of
 * git. One home for the shapes, because two domains describe the same bytes
 * (the plugins compiler emits them, the marketplace domain serves them), and a
 * DTO imported across a domain's internal paths would couple the marketplace
 * to the compiler's file layout.
 */

/** The delivery index's file name in the compiled tree, never inside a plugin folder. */
export const MARKETPLACE_INDEX_FILE = 'marketplace-index.json';

/** One skill of one plugin in {@link MarketplaceIndexFile}. */
export interface MarketplaceIndexSkill {
  name: string;
  description: string;
  digest: string;
}

/** One plugin in {@link MarketplaceIndexFile}: enough to list it without reading any source file. */
export interface MarketplaceIndexPlugin {
  name: string;
  description: string;
  version?: string;
  /** Digest of the plugin folder, per the delivery wire contract. */
  digest: string;
  /** Names commands or hooks, when the plugin folder carries them. */
  extras: string[];
  skills: MarketplaceIndexSkill[];
  /** The plugin's emitted `.mcp.json` definitions, or an empty object. */
  mcpServers: Record<string, unknown>;
}

/** The `marketplace-index.json` file: version, name and one entry per listed plugin. */
export interface MarketplaceIndexFile {
  version: 1;
  name: string;
  plugins: MarketplaceIndexPlugin[];
}
