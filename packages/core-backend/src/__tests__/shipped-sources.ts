import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Every shipped source file under `dir`, as full paths: the `.ts` files,
 * with tests, test support (`__tests__`), type declarations and
 * `node_modules` left out. One walk for the suites that hold a rule to the
 * whole of `src/` by reading it.
 */
export async function shippedSources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__' && entry.name !== 'node_modules') out.push(...(await shippedSources(full)));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}
