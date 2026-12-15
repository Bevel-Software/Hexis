import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { WorkspaceService, type ReadTreeFilter } from '../workspace.service.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';

const KB = 'knowledge-base';

async function mkFile(dir: string, rel: string, body = 'x'): Promise<void> {
  const abs = path.join(dir, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, body, 'utf-8');
}

/** Flatten a FileTreeEntry into the set of relativePaths it contains. */
function paths(entry: { relativePath: string; children?: { relativePath: string; children?: unknown }[] }): string[] {
  const own = [entry.relativePath];
  const kids = (entry.children ?? []).flatMap((c) => paths(c as never));
  return [...own, ...kids];
}

describe('WorkspaceService.listFiles — read filter', () => {
  let root: string;
  let svc: WorkspaceService;
  let workspaceDir: string;
  let workspaceId: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-ws-rf-'));
    workspaceId = workspaceIdForBranch(primaryBranch('target-company-state'));
    workspaceDir = path.join(root, workspaceId);
    // The inner `<kbDir>/.git` makes resolveWorkspaceDir accept the workspace
    // without cloning.
    await fs.mkdir(path.join(workspaceDir, KB, '.git'), { recursive: true });
    // Fixture (workspace-relative): a readable folder, a denied folder, a
    // readable folder whose only child is denied, and a top-level file.
    await mkFile(workspaceDir, 'Open/a.md');
    await mkFile(workspaceDir, 'Open/b.md');
    await mkFile(workspaceDir, 'Secret/s1.md');
    await mkFile(workspaceDir, 'Secret/Vault/v1.md');
    await mkFile(workspaceDir, 'Mixed/hidden.md');
    await mkFile(workspaceDir, 'top.md');
    // A denied folder with a grant below it: Scopes/ itself is closed, but
    // Scopes/Deploy/ is shared (a linked skill's folder opened to a plugin's
    // readers, say), and its files are readable.
    await mkFile(workspaceDir, 'Scopes/Deploy/SKILL.md');
    await mkFile(workspaceDir, 'Scopes/other.md');
    svc = newWorkspaceService(root, 'https://example.invalid/repo.git', testKbContext({ kbDirName: KB }), new NodeFs());
    await svc.getWorkspacePath(workspaceId);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('with no filter, returns the full tree (regression-safe)', async () => {
    const all = paths(await svc.listFiles(workspaceId));
    expect(all).toContain('Secret/s1.md');
    expect(all).toContain('Mixed/hidden.md');
    expect(all).toContain('Open/a.md');
  });

  it('CRITICAL regression: an all-permissive filter yields the IDENTICAL tree as no filter', async () => {
    // When access resolution says every path is readable, the tree must be
    // byte-for-byte what the pre-feature code returned.
    const allowAll: ReadTreeFilter = async (ps) => new Map(ps.map((p) => [p, true]));
    const unfiltered = await svc.listFiles(workspaceId);
    const filtered = await svc.listFiles(workspaceId, allowAll);
    expect(filtered).toEqual(unfiltered);
  });

  it('drops denied files, and a denied directory with nothing readable beneath it', async () => {
    const filter: ReadTreeFilter = async (ps) =>
      new Map(ps.map((p) => [p, !(p.includes('Secret') || p.includes('Scopes') || p.endsWith('hidden.md'))]));
    const all = paths(await svc.listFiles(workspaceId, filter));

    // Readable files survive.
    expect(all).toContain('Open/a.md');
    expect(all).toContain('Open/b.md');
    expect(all).toContain('top.md');
    // A denied directory whose whole subtree is denied is gone, with the
    // subtree — including a nested folder the walk did look into.
    expect(all).not.toContain('Secret');
    expect(all).not.toContain('Secret/s1.md');
    expect(all).not.toContain('Secret/Vault');
    expect(all).not.toContain('Scopes');
    // Denied file is gone.
    expect(all).not.toContain('Mixed/hidden.md');
  });

  it('keeps a denied directory as the way to what is readable beneath it', async () => {
    // Scopes/ is closed; Scopes/Deploy/ and its file are shared. The closed
    // folder shows as a container — the reader can reach the skill through
    // the tree — with its own contents still filtered (other.md is gone).
    const filter: ReadTreeFilter = async (ps) =>
      new Map(ps.map((p) => [p, p.startsWith('Scopes/Deploy') || (!p.includes('Secret') && !p.includes('Scopes') && !p.endsWith('hidden.md'))]));
    const all = paths(await svc.listFiles(workspaceId, filter));
    expect(all).toContain('Scopes');
    expect(all).toContain('Scopes/Deploy');
    expect(all).toContain('Scopes/Deploy/SKILL.md');
    expect(all).not.toContain('Scopes/other.md');
    // Unchanged for a subtree with nothing readable in it.
    expect(all).not.toContain('Secret');
  });

  it('keeps a closed folder whose only readable content is an EMPTY sub-folder', async () => {
    // A readable folder is kept on its own verdict, children or not — so the
    // closed folder above it has a child, and stays as the way there.
    await fs.mkdir(path.join(workspaceDir, 'Scopes', 'Empty'), { recursive: true });
    const filter: ReadTreeFilter = async (ps) =>
      new Map(ps.map((p) => [p, p === 'Scopes/Empty' || (!p.includes('Secret') && !p.includes('Scopes') && !p.endsWith('hidden.md'))]));
    const all = paths(await svc.listFiles(workspaceId, filter));
    expect(all).toContain('Scopes');
    expect(all).toContain('Scopes/Empty');
    expect(all).not.toContain('Scopes/Deploy');
    expect(all).not.toContain('Scopes/other.md');
  });

  it('keeps a readable directory left empty after filtering (D4)', async () => {
    const filter: ReadTreeFilter = async (ps) =>
      new Map(ps.map((p) => [p, !p.endsWith('hidden.md')]));
    const tree = await svc.listFiles(workspaceId, filter);
    // Find the Mixed directory node.
    const findNode = (
      e: { relativePath: string; type?: string; children?: unknown[] },
    ): { children?: unknown[] } | null => {
      if (e.relativePath === 'Mixed') return e;
      for (const c of (e.children ?? []) as { relativePath: string; children?: unknown[] }[]) {
        const hit = findNode(c);
        if (hit) return hit;
      }
      return null;
    };
    const mixed = findNode(tree as never);
    expect(mixed).not.toBeNull();
    expect((mixed!.children ?? []).length).toBe(0);
  });

  describe('withheld — how many entries the read rules kept out, never which', () => {
    it('is absent when nothing was filtered out (no filter, or everything readable)', async () => {
      const allowAll: ReadTreeFilter = async (ps) => new Map(ps.map((p) => [p, true]));
      expect((await svc.listFiles(workspaceId)).withheld).toBeUndefined();
      expect((await svc.listFiles(workspaceId, allowAll)).withheld).toBeUndefined();
    });

    it('counts exactly the dropped entries: denied files and denied folders with nothing readable beneath', async () => {
      // Denied: Mixed/hidden.md, and Secret/ with its whole subtree —
      // Secret, Secret/s1.md, Secret/Vault, Secret/Vault/v1.md. Everything
      // else, Mixed/ included, is readable.
      const filter: ReadTreeFilter = async (ps) =>
        new Map(ps.map((p) => [p, !(p.includes('Secret') || p.endsWith('hidden.md'))]));
      expect((await svc.listFiles(workspaceId, filter)).withheld).toBe(5);
    });

    it('counts per folder as well: each folder that stays carries what was kept out beneath it', async () => {
      const filter: ReadTreeFilter = async (ps) =>
        new Map(ps.map((p) => [p, !(p.includes('Secret') || p.endsWith('hidden.md'))]));
      const tree = await svc.listFiles(workspaceId, filter);
      const byPath = new Map(tree.children!.map((c) => [c.relativePath, c]));
      // Mixed/ lost its one file; Open/ lost nothing and says nothing.
      expect(byPath.get('Mixed')?.withheld).toBe(1);
      expect(byPath.get('Open')?.withheld).toBeUndefined();
      // The root has the total: Secret/ (4, its subtree included) + Mixed/hidden.md.
      expect(tree.withheld).toBe(5);
    });

    it('does not count a closed folder kept as the way to a grant below it', async () => {
      // Scopes/ is closed but stays as a container; only Scopes/other.md is dropped.
      const filter: ReadTreeFilter = async (ps) =>
        new Map(ps.map((p) => [p, p !== 'Scopes' && p !== 'Scopes/other.md']));
      const tree = await svc.listFiles(workspaceId, filter);
      expect(paths(tree)).toContain('Scopes');
      expect(tree.withheld).toBe(1);
    });

    it('counts every entry of a tree the caller may read none of', async () => {
      const filter: ReadTreeFilter = async () => new Map();
      const tree = await svc.listFiles(workspaceId, filter);
      expect(tree.children).toEqual([]);
      // Every entry below the root, exactly — the root itself is never withheld.
      expect(tree.withheld).toBe(paths(await svc.listFiles(workspaceId)).length - 1);
    });

    /**
     * `.bevelignore` is a file like any other to the tree: listed where the
     * caller may read it, counted as withheld where they may not. It used to
     * be marked `'unlisted'` for non-admins — hidden and uncounted — until
     * that listing decision was reversed on 2026-10-23.
     */
    it('lists a readable .bevelignore and counts a denied one as withheld, like any file', async () => {
      await mkFile(workspaceDir, '.bevelignore', '');
      await mkFile(workspaceDir, 'Mixed/.bevelignore', '');
      // A reader kept out of Mixed/ is kept out of its ignore file too.
      const filter: ReadTreeFilter = async (ps) => new Map(ps.map((p) => [p, !p.startsWith('Mixed/')]));
      const tree = await svc.listFiles(workspaceId, filter);
      expect(paths(tree)).toContain('.bevelignore');
      expect(paths(tree)).not.toContain('Mixed/.bevelignore');
      const mixed = tree.children!.find((c) => c.relativePath === 'Mixed');
      // hidden.md and .bevelignore: two files kept out, both counted.
      expect(mixed?.withheld).toBe(2);
      expect(tree.withheld).toBe(2);
    });
  });

  it('fails closed: a path not marked readable is dropped', async () => {
    // Filter returns an empty verdict for everything → nothing readable.
    const filter: ReadTreeFilter = async () => new Map();
    const all = paths(await svc.listFiles(workspaceId, filter));
    // Only the workspace root itself remains; every child was dropped.
    expect(all).toEqual(['.']);
  });
});
