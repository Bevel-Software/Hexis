import { describe, it, expect, vi } from 'vitest';
import { VersionControlEventBus } from '../../modules/version-control/index.js';
import { registerAccessChangeReports } from '../access-change-reports.js';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';

const KB_DIR = 'knowledge-base';
const USER = { id: 'u1', email: 'someone@example.com', name: 'Someone' };

function worker(signal?: ConstructorParameters<typeof VersionControlEventBus>[0]) {
  const eventBus = new VersionControlEventBus(signal);
  const accessControl = { filesChangedLocal: vi.fn() };
  registerAccessChangeReports({ eventBus, kb: { kbDirName: KB_DIR }, accessControl });
  return { eventBus, accessControl };
}

const landed = (workspaceId: string, path: string) =>
  ({ kind: 'file-changed', workspaceId, branch: 'main', path, newSha: null, byUser: USER }) as unknown as Parameters<VersionControlEventBus['emit']>[0];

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

  it('reports nothing outside the knowledge base', () => {
    const { eventBus, accessControl } = worker();
    eventBus.emit(landed('main', 'tmp/upload.bin'));
    expect(accessControl.filesChangedLocal).not.toHaveBeenCalled();
  });

  it('with several server-workers, each applies a change once, wherever it landed', async () => {
    const hub = new MemorySignalHub();
    const a = worker(hub.join('a'));
    const b = worker(hub.join('b'));
    a.eventBus.emit(landed('main', `${KB_DIR}/access.md`));
    await hub.settled();
    expect(a.accessControl.filesChangedLocal).toHaveBeenCalledExactlyOnceWith('main', ['access.md']);
    expect(b.accessControl.filesChangedLocal).toHaveBeenCalledExactlyOnceWith('main', ['access.md']);
  });
});
