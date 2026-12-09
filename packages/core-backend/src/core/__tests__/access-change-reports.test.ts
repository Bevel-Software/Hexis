import { describe, it, expect, vi } from 'vitest';
import { FileChangeNotifier } from '../../modules/kb-fs/file-change-notifier.js';
import { VersionControlEventBus } from '../../modules/version-control/index.js';
import { registerAccessChangeReports } from '../access-change-reports.js';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';

const KB_DIR = 'knowledge-base';
const USER = { id: 'u1', email: 'someone@example.com', name: 'Someone' } as unknown as Parameters<
  Parameters<FileChangeNotifier['onFilesChanged']>[0]
>[0]['byUser'];

function worker(signal?: ConstructorParameters<typeof FileChangeNotifier>[0]) {
  const eventBus = new VersionControlEventBus(signal);
  const fileChangeNotifier = new FileChangeNotifier(signal);
  const accessControl = { filesChangedLocal: vi.fn() };
  registerAccessChangeReports({ eventBus, fileChangeNotifier, kb: { kbDirName: KB_DIR }, accessControl });
  return { eventBus, fileChangeNotifier, accessControl };
}

describe('registerAccessChangeReports', () => {
  it('reports the bytes of a write as they land, repo-relative, on the branch they landed on', () => {
    const { eventBus, accessControl } = worker();
    eventBus.emit({
      kind: 'file-changed',
      workspaceId: 'agent%2Fdraft',
      branch: 'agent/draft',
      path: `${KB_DIR}/Sales/access.md`,
      newSha: null,
      byUser: USER,
    } as Parameters<VersionControlEventBus['emit']>[0]);
    expect(accessControl.filesChangedLocal).toHaveBeenCalledExactlyOnceWith('agent%2Fdraft', ['Sales/access.md']);
  });

  it('reports every path a landed commit changed, and nothing outside the knowledge base', () => {
    const { fileChangeNotifier, accessControl } = worker();
    fileChangeNotifier.emit({
      workspaceId: 'main',
      branch: 'main',
      paths: [`${KB_DIR}/roles.yaml`, `${KB_DIR}/Team/Page.md`, 'tmp/upload.bin'],
      byUser: USER,
    });
    expect(accessControl.filesChangedLocal).toHaveBeenCalledExactlyOnceWith('main', ['Team/Page.md', 'roles.yaml']);
  });

  it('with several server-workers, each applies a change once, wherever it landed', async () => {
    const hub = new MemorySignalHub();
    const a = worker(hub.join('a'));
    const b = worker(hub.join('b'));
    a.fileChangeNotifier.emit({ workspaceId: 'main', branch: 'main', paths: [`${KB_DIR}/access.md`], byUser: USER });
    await hub.settled();
    expect(a.accessControl.filesChangedLocal).toHaveBeenCalledExactlyOnceWith('main', ['access.md']);
    expect(b.accessControl.filesChangedLocal).toHaveBeenCalledExactlyOnceWith('main', ['access.md']);
  });
});
