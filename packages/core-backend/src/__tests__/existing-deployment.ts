import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultKbTemplateDir } from '../assets.js';

/**
 * The folders a deployment set up before D114 has at its repository's root:
 * the old template shipped them, each kept by a `.gitkeep`. A new deployment
 * starts with none of them (D114), and the template no longer ships them.
 */
export const EXISTING_DEPLOYMENT_FOLDERS = ['KnowledgeBase', 'Plugins', 'Skills'] as const;

/**
 * Lay out at `dir` the repository of an EXISTING deployment: the template as
 * it ships now, plus the knowledge, skills and plugins folders the old
 * template gave every deployment. Suites that start a whole server over a
 * deployment that already has its folders seed their repository with this,
 * where they used to copy the template alone.
 */
export async function seedExistingDeployment(dir: string): Promise<void> {
  await cp(defaultKbTemplateDir(), dir, { recursive: true });
  for (const folder of EXISTING_DEPLOYMENT_FOLDERS) {
    await mkdir(join(dir, folder), { recursive: true });
    await writeFile(join(dir, folder, '.gitkeep'), '');
  }
}
