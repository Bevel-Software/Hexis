import { describe, expect, it } from 'vitest';
import { primaryBranch } from '../../__tests__/branch-refs.js';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import { publicConfig } from '../public-config.js';
import { testKbContext } from '../../__tests__/kb-context.js';

describe('GET /api/config payload', () => {
  const body = publicConfig(testKbContext(), {
    marketplaceGitUrl: 'https://kb.acme.com/git/marketplace.git',
    mcpUrl: 'https://kb.acme.com/api/mcp',
  });

  it('advertises the agent-instructions capability, which the local bridge keys on', () => {
    expect(body.agentInstructions).toBe(true);
  });

  /**
   * The local bridge polls `/api/agent/catalog-revision` to notice a manual or
   * a skill changing under a live connection — but only when this says the
   * route is there. It must never probe: an unknown `/api/*` path falls
   * through to the JWT mounts and answers 401, which the bridge reads as a
   * rejected credential.
   */
  it('advertises the catalog-revision capability, on the same terms', () => {
    expect(body.catalogRevision).toBe(true);
  });

  /** The local bridge reads the read-only hints on every listing, on the same terms. */
  it('advertises the tool-hints capability, on the same terms', () => {
    expect(body.toolHints).toBe(true);
  });

  it('carries the branch model and the two addresses it was handed', () => {
    expect(body.branchModel.defaultBranch).toBe(DEFAULT_BRANCH);
    expect(body.branchModel.protectedBranches).toContain(DEFAULT_BRANCH);
    expect(body.mcpUrl).toBe('https://kb.acme.com/api/mcp');
    expect(body.marketplaceGitUrl).toBe('https://kb.acme.com/git/marketplace.git');
    expect(body.kbLayout).toBeDefined();
  });

  it('names the folder that holds the repository, which an address that names a space is read with', () => {
    expect(body.kbDirName).toBe(testKbContext().kbDirName);
    expect(body.kbDirName).not.toBe('');
  });
});
