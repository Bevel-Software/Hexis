import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realDisk } from '../../../__tests__/real-disk.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { personalAccessMd } from '../../plugins/index.js';
import { FixtureAccessControlService as AccessControlService } from '../../../__tests__/real-access.js';

/**
 * The shared personal layout, `<root>/personal/<email part>-<id>/`, resolved
 * through the public resolver over a real tree: a personal knowledge folder
 * and a personal plugin at the new path are their owner's alone, Admin
 * included, whether or not the repository root grants `read: everyone`.
 */

const KB_DIR = 'knowledge-base';
const WORKSPACE = 'ws-personal-folders';
const OWNER = { name: 'Ali Vega', email: 'ali@x.io' };
const FILES = {
  'roles.yaml': 'roles:\n  Admin:\n    - admin@x.io\n',
  'KnowledgeBase/personal/ali-u1/access.md': personalAccessMd(OWNER),
  'KnowledgeBase/personal/ali-u1/diary.md': '# Diary\n',
  'KnowledgeBase/Shared.md': '# Shared\n',
  'Plugins/personal/ali-u1/plugin.json': '{"name":"personal-u1"}',
  'Plugins/personal/ali-u1/access.md': personalAccessMd(OWNER),
  'Plugins/personal/ali-u1/skills/weekly/SKILL.md': '# Weekly\n',
};
const PRIVATE = [
  'KnowledgeBase/personal/ali-u1/diary.md',
  'KnowledgeBase/personal/ali-u1/access.md',
  'Plugins/personal/ali-u1/skills/weekly/SKILL.md',
];
const FOLDERS = ['KnowledgeBase/personal/ali-u1', 'Plugins/personal/ali-u1'];

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-personal-folders-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function resolver(files: Record<string, string>): Promise<AccessControlService> {
  const workspaceDir = path.join(root, WORKSPACE);
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(workspaceDir, KB_DIR, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  }
  const workspaces = {
    getWorkspacePath: async () => workspaceDir,
    ensureRemotesFetched: async () => undefined,
  } as unknown as WorkspaceService;
  return new AccessControlService(workspaces, KB_DIR, realDisk());
}

describe('a personal knowledge folder and a personal plugin at the new path', () => {
  for (const [label, rootRules] of [
    ['root read: everyone', '---\nowner:\n  - Admin\n---\nread:\n  - everyone\nwrite:\n  - Admin\n'],
    ['root read: Admin', '---\nowner:\n  - Admin\n---\nread:\n  - Admin\n'],
  ] as const) {
    it(`are their owner's alone (${label})`, async () => {
      const svc = await resolver({ ...FILES, 'access.md': rootRules });
      for (const reader of ['bob@x.io', 'admin@x.io']) {
        expect([...(await svc.canReadBatch(WORKSPACE, reader, PRIVATE)).values()], reader).toEqual([false, false, false]);
        for (const folder of FOLDERS) {
          expect(await svc.canWrite(WORKSPACE, reader, `${folder}/new.md`), `${reader} ${folder}`).toBe(false);
          expect(await svc.canOwner(WORKSPACE, reader, folder), `${reader} ${folder}`).toBe(false);
        }
      }
      expect([...(await svc.canReadBatch(WORKSPACE, OWNER.email, PRIVATE)).values()]).toEqual([true, true, true]);
      for (const folder of FOLDERS) {
        expect(await svc.canWrite(WORKSPACE, OWNER.email, `${folder}/new.md`), folder).toBe(true);
        expect(await svc.canOwner(WORKSPACE, OWNER.email, folder), folder).toBe(true);
      }
    });
  }
});
