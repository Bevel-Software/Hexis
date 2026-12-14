import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';

/**
 * A tool's source is read on the default branch of the space that keeps it,
 * at its path from that repository's root: the tool is named by its
 * catalogue path, `<Space>/<path in the space>`.
 */

const readMock = vi.hoisted(() => ({ readFileOnBranch: vi.fn() }));
vi.mock('../../change-requests', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readFileOnBranch: readMock.readFileOnBranch,
}));

import { useToolSource } from '../hooks/useToolSource';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';

const SECOND = '~second~main';

beforeEach(() => {
  readMock.readFileOnBranch.mockReset().mockResolvedValue('{"name":"crm"}');
  configureSpaces([
    ...firstSpaces().filter((space) => space.name !== 'Skills'),
    spaceFixture({ id: 'sp-team', app: 'skills', name: 'Team Skills', folder: 'Skills' }),
    spaceFixture({ id: 'sp-kit', app: 'skills', name: 'Kit', folder: 'Kit', source: 'hexis', repositoryKey: 'second', defaultBranch: SECOND }),
  ]);
});

describe('useToolSource', () => {
  it('reads a tool of a second repository on its space branch', async () => {
    const { result } = renderHook(() => useToolSource('Kit/crm.tool', true));
    await waitFor(() => expect(result.current.status).toBe('loaded'));
    expect(readMock.readFileOnBranch).toHaveBeenCalledWith(SECOND, 'Kit/crm.tool');
    expect(result.current.content).toBe('{"name":"crm"}');
  });

  it('reads a tool of a space named unlike its folder at the folder', async () => {
    const { result } = renderHook(() => useToolSource('Team Skills/ops/crm.tool', true));
    await waitFor(() => expect(result.current.status).toBe('loaded'));
    expect(readMock.readFileOnBranch).toHaveBeenCalledWith(DEFAULT_BRANCH, 'Skills/ops/crm.tool');
  });

  it('fails without a read for a path no space holds, and reads nothing while closed', async () => {
    const { result } = renderHook(() => useToolSource('Nowhere/crm.tool', true));
    await waitFor(() => expect(result.current.status).toBe('error'));
    renderHook(() => useToolSource('Kit/crm.tool', false));
    expect(readMock.readFileOnBranch).not.toHaveBeenCalled();
  });
});
