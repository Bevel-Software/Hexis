import path from 'node:path';
import { NodeGitRunner } from '../modules/version-control/git/node-git-runner.js';
import type { IGitRunner } from '../shared/git.contract.js';
import type { ITreeWalker } from '../shared/fs.contract.js';
import type { KbContext } from '../shared/kb-context.js';
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { KbRepository, repositoryDirFor } from '../modules/workspace/kb-repository.js';
import type { IKbRepository } from '../modules/workspace/kb-repository.contract.js';
import { onlyRepository, type IKbRepositories } from '../modules/workspace/kb-repositories.js';
import { WorkspaceService } from '../modules/workspace/workspace.service.js';
import { KbStartupRunner, type KbStartupRunnerOptions } from '../modules/workspace/startup/kb-startup-runner.js';
import { recordTestRepositoryRoot } from './test-repositories.js';
import { TemplateFilesStep } from '../modules/workspace/startup/steps/template-files.step.js';
import { realDisk } from './real-disk.js';

/**
 * The repository a suite's services share when it builds them by hand: one
 * next to the workspaces root (see `repositoryDirFor`), as the composition
 * root would place it there for a deployment with no backups root. Removed
 * once the file's suites are done (see `test-repositories.ts`): a suite's
 * teardown removes its fixture root, not what sits beside it.
 */
export function testKbRepository(
  workspacesRoot: string,
  kbDirName: string,
  kbRepoUrl: string | (() => string),
  gitRunner?: IGitRunner,
): IKbRepository {
  const dir = repositoryDirFor(workspacesRoot, kbDirName);
  // `<root>.repository`, which holds `.kb-repositories/<key>/` (`repositoryDirFor`).
  recordTestRepositoryRoot(`${path.resolve(workspacesRoot)}.repository`);
  return new KbRepository({
    dir,
    kbRepoUrl: typeof kbRepoUrl === 'function' ? kbRepoUrl : () => kbRepoUrl,
    gitRunner: gitRunner ?? new NodeGitRunner(),
  });
}

/**
 * A WorkspaceService as a suite builds it: the constructor's arguments, with
 * the repository — which only the composition root builds in the product —
 * made here when the suite passes none.
 */
export function newWorkspaceService(
  workspacesRoot: string,
  kbRepoUrl: string | (() => string),
  kb: Pick<KbContext, 'kbDirName' | 'defaultBranch'>,
  disk: ITreeWalker,
  gitRunner: IGitRunner = new NodeGitRunner(),
  setAsideRoot?: string,
  aroundSetAside?: (workspaceId: string, move: () => Promise<void>) => Promise<void>,
  repository?: IKbRepository | IKbRepositories,
): WorkspaceService {
  const given = repository ?? testKbRepository(workspacesRoot, kb.kbDirName, kbRepoUrl, gitRunner);
  return new WorkspaceService(
    workspacesRoot,
    kbRepoUrl,
    // A suite that names no layout gets the default one, as a fresh deployment
    // does. Read THROUGH `kb`, never copied: a context's names are getters.
    'layout' in kb
      ? (kb as Pick<KbContext, 'kbDirName' | 'defaultBranch' | 'layout'>)
      : {
          get kbDirName() {
            return kb.kbDirName;
          },
          get defaultBranch() {
            return kb.defaultBranch;
          },
          layout: DEFAULT_KB_LAYOUT,
        },
    disk,
    gitRunner,
    setAsideRoot,
    aroundSetAside,
    // One repository, as every suite has but the ones about several.
    'ofBranch' in given ? given : onlyRepository(given),
  );
}

/** A KbStartupRunner as a suite builds it — the repository made here when the suite passes none. */
export function newKbStartupRunner(
  opts: Omit<KbStartupRunnerOptions, 'repository'> & { repository?: IKbRepository },
): KbStartupRunner {
  return new KbStartupRunner({
    ...opts,
    repository: opts.repository ?? testKbRepository(opts.workspacesRoot, opts.kbDirName, opts.kbRepoUrl, opts.gitRunner),
  });
}

/**
 * The startup step that writes the template's files into the knowledge base,
 * over the real disk, as the composition root builds it
 * (`core/create-core-services.ts`). A suite outside the workspace module that
 * runs the real initialization phase takes it from here.
 */
export function templateFilesStep(kb: KbContext): TemplateFilesStep {
  return new TemplateFilesStep(realDisk(), kb);
}
