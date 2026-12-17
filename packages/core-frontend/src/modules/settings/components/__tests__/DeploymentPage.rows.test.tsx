import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { AdminContext, type AdminContextValue } from '../../../admin';
import { AppRegistryContext, EMPTY_REGISTRY, type AppRegistry } from '../../../../core/registry';
import { DeploymentPage } from '../DeploymentPage';
import { findSaveButton } from '../../../../__tests__/save-button';

/**
 * The rows of Deployment below the settings form: App registrations (an
 * admin's) is core's last, and a distribution's panel keeps the last place on
 * the page under it. "What agents are told" is not one of them: it is read on
 * External agent access, where agents are connected.
 *
 * Driven at the network layer, not through the setup or toolbar modules'
 * files: the page asks for its status the way it does in the app, and
 * anything else it asks is answered 404.
 */

const { authFetchMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(async (url: string) => {
    if (url === '/api/setup/status') return json(COMPLETE_STATUS);
    return new Response('{}', { status: 404 });
  }),
}));
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  authFetch: authFetchMock,
}));

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** A settled status: setup is complete, which is when this page exists. */
const COMPLETE_STATUS = {
  complete: true,
  awaitingRestart: false,
  isAdmin: true,
  settings: [
    { key: 'knowledgeBaseDir', section: 'knowledge-base', source: 'stored', value: 'KnowledgeBase' },
    { key: 'oidcIssuerUrl', section: 'sign-in', source: 'saved', value: '' },
    { key: 'oidcClientId', section: 'sign-in', source: 'saved', value: '' },
    { key: 'oidcClientSecret', section: 'sign-in', source: 'saved', value: '' },
    // Set by the environment alone: the Audit log row is still there, with what is in force.
    { key: 'auditRetentionDays', section: 'audit', source: 'env', envVar: 'AUDIT_RETENTION_DAYS', value: '90' },
  ],
};

/** What a distribution would put at the foot of the page. */
function WorkspacePanel() {
  return <section aria-label="Workspace">Delete this workspace</section>;
}
const WITH_PANEL: AppRegistry = { ...EMPTY_REGISTRY, deploymentPanel: WorkspacePanel };

describe('DeploymentPage: the rows below the form', () => {
  it('ends on App registrations after the form, with the distribution panel under it', async () => {
    render(
      <AppRegistryContext.Provider value={WITH_PANEL}>
        <AdminContext.Provider value={{ isAdmin: true } as AdminContextValue}>
          <DeploymentPage />
        </AdminContext.Provider>
      </AppRegistryContext.Provider>,
    );
    const save = await findSaveButton();
    const apps = await screen.findByRole('group', { name: 'App registrations' });
    const panel = await screen.findByRole('region', { name: 'Workspace' });
    expect(save.compareDocumentPosition(apps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(apps.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is six closed rows of one group, and what agents are told is not among them', async () => {
    authFetchMock.mockClear();
    render(
      <AdminContext.Provider value={{ isAdmin: true } as AdminContextValue}>
        <DeploymentPage />
      </AdminContext.Provider>,
    );
    const apps = await screen.findByRole('group', { name: 'App registrations' });
    const rows = screen.getAllByRole('group').filter((el) => el.getAttribute('name') === 'deployment');
    expect(rows.map((el) => document.getElementById(el.getAttribute('aria-labelledby')!)?.textContent)).toEqual([
      'Folders and updates',
      'Single sign-on',
      'Audit log',
      'GitHub connection',
      'Marketplace',
      'App registrations',
    ]);
    // One group for all of them, so opening one closes the others; closed on arrival.
    expect(apps.tagName).toBe('DETAILS');
    expect(apps).not.toHaveAttribute('open');
    // Read on External agent access, so this page neither shows it nor asks for it.
    expect(screen.queryByRole('group', { name: 'What agents are told' })).toBeNull();
    expect(authFetchMock.mock.calls.filter(([url]) => url === '/api/agent/instructions')).toEqual([]);
    // A section the environment sets whole is a row too, without a Save bar.
    const audit = screen.getByRole('group', { name: 'Audit log' });
    expect(within(audit).getByTestId('row-status')).toHaveTextContent('Records kept 90 days');
    expect(within(audit).queryByTestId('save-bar')).toBeNull();
    expect(within(audit).getByText(/AUDIT_RETENTION_DAYS/)).toBeInTheDocument();
  });
});
