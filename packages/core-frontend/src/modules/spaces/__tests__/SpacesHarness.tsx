import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ConfirmProvider } from '../../../shared/components';
import { WorkspaceContext } from '../../workspace';
import { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
import { SpacesProvider } from '../components/SpacesProvider';

function Address() {
  const location = useLocation();
  return <div aria-label="address">{`${location.pathname}${location.search}`}</div>;
}

/** The providers a spaces screen stands in: the router, the workspace, the confirm dialog and the loaded spaces. */
export function SpacesHarness({ children, at = '/workspace' }: { children: ReactNode; at?: string }) {
  return (
    <MemoryRouter initialEntries={[at]}>
      <ConfirmProvider>
        <WorkspaceContext.Provider value={makeWorkspaceFixture({})}>
          <SpacesProvider>{children}</SpacesProvider>
        </WorkspaceContext.Provider>
      </ConfirmProvider>
      <Address />
    </MemoryRouter>
  );
}
