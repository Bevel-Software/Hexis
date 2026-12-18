import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * A test file's name says what it needs, and CI runs each group on its own
 * (`vitest.config.ts`). This holds a file to its name: a unit test that starts
 * a server is slow for everybody who runs the unit tests, and fails where no
 * database is.
 */

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const SELF = path.basename(fileURLToPath(import.meta.url));

/** What a file that needs each thing has in its text. The last one that matches is its group. */
const NEEDS = [
  { name: 's3', says: /\bS3_TEST_ENDPOINT\b/ },
  { name: 'git', says: /\bNodeGitRunner\b|\bexecFile(?:Async|Sync)?\(|promisify\(execFile\)|git-test-helpers/ },
  { name: 'pg', says: /\bPG_ADMIN_URL\b/ },
  { name: 'server', says: /\bcreateCoreServer\(|\bstartP(?:ersonalP)?latform\(|agent-tool-space-paths-platform|tools-over-nodes\.suite/ },
] as const;

const testFiles = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(path.sep).join('/'))
  .filter((file) => file.endsWith('.test.ts') && !file.endsWith('.live.test.ts') && path.posix.basename(file) !== SELF);

describe('the groups of test files', () => {
  it('each file is named after the most it needs', () => {
    const misnamed = testFiles.flatMap((file) => {
      const text = readFileSync(path.join(SRC, file), 'utf8');
      const needs = NEEDS.filter(({ says }) => says.test(text)).at(-1)?.name ?? 'unit';
      const named = NEEDS.find(({ name }) => file.endsWith(`.${name}.test.ts`))?.name ?? 'unit';
      return needs === named ? [] : [`${file}: needs ${needs}, named ${named}`];
    });
    expect(misnamed).toEqual([]);
  });
});
