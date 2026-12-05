import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../../version-control/index.js';
import { GitDraftStore } from '../index.js';

/** The store a draft with no checkout saves its content into, on a real repository. */

const execFileAsync = promisify(execFile);
const git = async (cwd: string, args: string[]) => (await execFileAsync('git', args, { cwd, encoding: 'buffer' })).stdout;

let repo: string;
beforeEach(async () => {
  repo = await fs.mkdtemp(path.join(os.tmpdir(), 'draft-store-'));
  await execFileAsync('git', ['init', '-q', '--bare', repo]);
});
afterEach(async () => {
  await fs.rm(repo, { recursive: true, force: true });
});

describe('GitDraftStore', () => {
  it('puts content in and answers its id, the one git gives the same bytes, for text and for bytes that are not', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const text = Buffer.from('# Plan\n\nDraft words, with ünïcode.\n');
    const binary = Buffer.from([0, 1, 2, 255, 254, 10, 13, 0, 0x80]);
    for (const bytes of [text, binary, Buffer.alloc(0)]) {
      const id = await store.putContent(bytes);
      expect(id).toMatch(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
      expect((await git(repo, ['cat-file', 'blob', id])).equals(bytes)).toBe(true);
      // The same bytes, the same id: content is stored once.
      expect(await store.putContent(Buffer.from(bytes))).toBe(id);
    }
  });
});
