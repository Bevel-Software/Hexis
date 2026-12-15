import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The folders a deployment set up before D114 has at its repository's root,
 * each kept by a `.gitkeep`. A new deployment starts with none of them (D114).
 */
export const EXISTING_DEPLOYMENT_FOLDERS = ['KnowledgeBase', 'Plugins', 'Skills'] as const;

/**
 * Lay out at `dir` the repository of a NEW deployment: nothing. The start no
 * longer seeds a repository from a template, so a suite that starts a server
 * over a fresh repository writes the files it needs itself.
 */
export async function seedNewDeployment(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

/**
 * Lay out at `dir` the repository of an EXISTING deployment: the knowledge,
 * skills and plugins folders the old template gave every deployment, one
 * file each. Nothing else: the start writes nothing into a repository, so
 * whatever more a suite needs it writes itself.
 */
export async function seedExistingDeployment(dir: string): Promise<void> {
  for (const folder of EXISTING_DEPLOYMENT_FOLDERS) {
    await mkdir(join(dir, folder), { recursive: true });
    await writeFile(join(dir, folder, '.gitkeep'), '');
  }
}
