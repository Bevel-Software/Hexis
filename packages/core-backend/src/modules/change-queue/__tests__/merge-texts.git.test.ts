import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeGitRunner } from '../../version-control/git/node-git-runner.js';
import { gitBlobIdOf } from '../../../shared/git-blob-id.js';
import { mergeTexts } from '../index.js';

/**
 * `mergeTexts` against real git (`git merge-file`), and `gitBlobIdOf`
 * against `git hash-object`. Each test runs with a temp folder of its own
 * as TMPDIR, so what `mergeTexts` leaves there can be seen.
 */
const git = new NodeGitRunner(60_000);
let tmp: string;
let before: string | undefined;

beforeEach(() => {
  before = process.env.TMPDIR;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-texts-test-'));
  process.env.TMPDIR = tmp;
});
afterEach(() => {
  if (before === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = before;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const leftOver = (): string[] => fs.readdirSync(tmp);

describe('mergeTexts (real git)', () => {
  it('merges changes to different lines, and leaves no temp folder', async () => {
    const merged = await mergeTexts(git, 'one\ntwo\nthree\nfour\n', 'ONE\ntwo\nthree\nfour\n', 'one\ntwo\nthree\nFOUR\n');
    expect(merged).toBe('ONE\ntwo\nthree\nFOUR\n');
    expect(leftOver()).toEqual([]);
  });

  it('answers null when both changed the same line differently, and leaves no temp folder', async () => {
    expect(await mergeTexts(git, 'one\ntwo\nthree\n', 'mine\ntwo\nthree\n', 'theirs\ntwo\nthree\n')).toBeNull();
    expect(leftOver()).toEqual([]);
  });

  it('answers the text when both sides made the same change', async () => {
    expect(await mergeTexts(git, 'one\ntwo\n', 'ONE\ntwo\n', 'ONE\ntwo\n')).toBe('ONE\ntwo\n');
  });

  it('with an empty base: the same text added on both sides merges, different texts conflict', async () => {
    expect(await mergeTexts(git, '', 'x\ny\n', 'x\ny\n')).toBe('x\ny\n');
    expect(await mergeTexts(git, '', 'mine\n', 'theirs\n')).toBeNull();
    expect(await mergeTexts(git, '', '', 'theirs\n')).toBe('theirs\n');
  });

  it('keeps CRLF line ends', async () => {
    const merged = await mergeTexts(git, 'a\r\nb\r\nc\r\nd\r\n', 'A\r\nb\r\nc\r\nd\r\n', 'a\r\nb\r\nc\r\nD\r\n');
    expect(merged).toBe('A\r\nb\r\nc\r\nD\r\n');
  });

  it('keeps a text with no final newline as it is', async () => {
    expect(await mergeTexts(git, 'a\nb\nc\nd', 'A\nb\nc\nd', 'a\nb\nc\nD')).toBe('A\nb\nc\nD');
  });

  it('throws a git failure that is not a conflict, and leaves no temp folder', async () => {
    const failing = (exitCode: number | undefined) => ({
      run: async () => {
        throw Object.assign(new Error(`git failed (${exitCode})`), { exitCode });
      },
    });
    await expect(mergeTexts(failing(128) as never, 'a\n', 'b\n', 'c\n')).rejects.toThrow('git failed (128)');
    await expect(mergeTexts(failing(undefined) as never, 'a\n', 'b\n', 'c\n')).rejects.toThrow('git failed');
    expect(leftOver()).toEqual([]);
  });
});

describe('gitBlobIdOf', () => {
  it('is the id `git hash-object` gives the same bytes', () => {
    for (const text of ['', 'one\n', 'a\r\nb', 'ünïcødé — ✓\n', 'x'.repeat(70_000)]) {
      const file = path.join(tmp, 'f');
      fs.writeFileSync(file, text, 'utf-8');
      expect(gitBlobIdOf(text)).toBe(execFileSync('git', ['hash-object', file], { encoding: 'utf-8' }).trim());
      expect(gitBlobIdOf(new Uint8Array(Buffer.from(text, 'utf-8')))).toBe(gitBlobIdOf(text));
    }
  });
});
