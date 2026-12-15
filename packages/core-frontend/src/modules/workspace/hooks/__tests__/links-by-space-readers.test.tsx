import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { EventBusContext, type EventBusContextValue } from '../../../version-control/state/event-bus.context';
import { WorkspaceContext } from '../../state/workspace.context';
import { makeWorkspaceFixture } from '../../__tests__/testFixtures';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';
import { useWorkspaceImageResolver } from '../useWorkspaceImageResolver';
import { resolveToAppUrl } from '../../../embed/embed-host';

/**
 * D31 readers of a root link that were not changed with it. A root link in the
 * space form (what Copy path gives, and what `move_file` now writes, images
 * included) is still read as a repository path by the image resolver and by
 * the embed host. Pinned with `it.fails`; each passes once it reads the space form.
 */
const SALES = spaceFixture({ id: 'sp-sales', name: 'Sales Team', folder: 'sales', defaultBranch: 'main' });
beforeEach(() => configureSpaces([...firstSpaces('main'), SALES]));

const bus: EventBusContextValue = {
  subscribe: () => () => {},
  setFocus() {},
  watchWorkspace: () => () => {},
} as unknown as EventBusContextValue;

function resolver(basePath: string) {
  return renderHook(() => useWorkspaceImageResolver('ws-1', basePath), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <EventBusContext.Provider value={bus}>
        <WorkspaceContext.Provider value={makeWorkspaceFixture({ kbDirName: 'knowledge-base' })}>{children}</WorkspaceContext.Provider>
      </EventBusContext.Provider>
    ),
  }).result;
}

describe('image src in the space form (D31)', () => {
  it('a repository-form root image src loads the repository file (today)', () => {
    expect(resolver('knowledge-base/sales/deal.md').current('/knowledge-base/sales/img/a.png')?.path).toBe('knowledge-base/sales/img/a.png');
  });

  it.fails('PIN R1: a space-form root image src loads the file of that space', () => {
    expect(resolver('knowledge-base/sales/deal.md').current('/knowledge-base/Sales Team/img/a.png')?.path).toBe(
      'knowledge-base/sales/img/a.png',
    );
  });
});

describe('embed host link in the space form (D31)', () => {
  const KB = { kbDirName: 'knowledge-base', branch: 'main' };
  it.fails('PIN R2: a space-form root link opens the file of that space, not a repository path of that name', () => {
    expect(resolveToAppUrl('/knowledge-base/Sales Team/deal.md', 'knowledge-base/KnowledgeBase/a.md', KB)).not.toContain(
      '/workspace/main/knowledge-base/Sales%20Team/',
    );
  });
});
