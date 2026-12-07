import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { AdminContext, type AdminContextValue } from '../../../admin';
import { AppRegistryContext, EMPTY_REGISTRY, type AppRegistry } from '../../../../core/registry';
import { DeploymentPage } from '../DeploymentPage';
import { findSaveButton } from '../../../../__tests__/save-button';

/**
 * Where "What agents are told" sits on Deployment: it is a workspace setting,
 * below the settings form, followed only by App registrations (an admin's),
 * and a distribution's panel keeps the last place on the page under both.
 *
 * Driven at the network layer, not through the setup or toolbar modules'
 * files: the page asks for its status and the card for its instructions the
 * way they do in the app, and anything else they ask is answered 404.
 */

const { authFetchMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(async (url: string) => {
    if (url === '/api/setup/status') return json(COMPLETE_STATUS);
    if (url === '/api/agent/instructions') return json(INSTRUCTIONS);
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
    { key: 'kbRepoUrl', section: 'knowledge-base', source: 'saved', value: 'https://git.example.com/kb.git' },
    { key: 'oidcIssuerUrl', section: 'sign-in', source: 'saved', value: '' },
    { key: 'oidcClientId', section: 'sign-in', source: 'saved', value: '' },
    { key: 'oidcClientSecret', section: 'sign-in', source: 'saved', value: '' },
    // Set by the environment alone: the Audit log row is still there, with what is in force.
    { key: 'auditRetentionDays', section: 'audit', source: 'env', envVar: 'AUDIT_RETENTION_DAYS', value: '90' },
  ],
};

const INSTRUCTIONS = {
  instructions: 'Search the knowledge base first.',
  header: 'Search the knowledge base first.',
  preamble: '',
  toolPrefix: 'Search it before answering from memory.',
  toolPrefixLine: 'Search it before answering from memory.',
  truncated: false,
  preambleChars: 0,
  toolPrefixTruncated: false,
  toolPrefixChars: 40,
  unterminatedComment: false,
};

/** What a distribution would put at the foot of the page. */
function WorkspacePanel() {
  return <section aria-label="Workspace">Delete this workspace</section>;
}
const WITH_PANEL: AppRegistry = { ...EMPTY_REGISTRY, deploymentPanel: WorkspacePanel };

describe('DeploymentPage: What agents are told', () => {
  it('comes after the form, with the distribution panel under it', async () => {
    render(
      <AppRegistryContext.Provider value={WITH_PANEL}>
        <AdminContext.Provider value={{ isAdmin: true } as AdminContextValue}>
          <DeploymentPage />
        </AdminContext.Provider>
      </AppRegistryContext.Provider>,
    );
    const save = await findSaveButton();
    const told = await screen.findByRole('group', { name: 'What agents are told' });
    const panel = await screen.findByRole('region', { name: 'Workspace' });
    expect(save.compareDocumentPosition(told) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(told.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is the fifth closed row of the page’s one group, with its status, and App registrations follows it', async () => {
    render(
      <AdminContext.Provider value={{ isAdmin: true } as AdminContextValue}>
        <DeploymentPage />
      </AdminContext.Provider>,
    );
    const told = await screen.findByRole('group', { name: 'What agents are told' });
    const rows = screen.getAllByRole('group').filter((el) => el.getAttribute('name') === 'deployment');
    expect(rows.map((el) => document.getElementById(el.getAttribute('aria-labelledby')!)?.textContent)).toEqual([
      'Knowledge, skills & tools',
      'Single sign-on',
      'Audit log',
      'Marketplace',
      'What agents are told',
      'App registrations',
    ]);
    // One group for all of them, so opening this one closes the others; closed on arrival.
    expect(told.tagName).toBe('DETAILS');
    expect(told).not.toHaveAttribute('open');
    expect(await within(told).findByTestId('row-status')).toHaveTextContent(
      'Optional, no description of the knowledge base',
    );
    // A section the environment sets whole is a row too, without a Save bar.
    const audit = screen.getByRole('group', { name: 'Audit log' });
    expect(within(audit).getByTestId('row-status')).toHaveTextContent('Records kept 90 days');
    expect(within(audit).queryByTestId('save-bar')).toBeNull();
    expect(within(audit).getByText(/AUDIT_RETENTION_DAYS/)).toBeInTheDocument();
  });

  it('asks for what agents are told once, after the settings answer: the row does not start again when they arrive', async () => {
    authFetchMock.mockClear();
    render(
      <AdminContext.Provider value={{ isAdmin: true } as AdminContextValue}>
        <DeploymentPage />
      </AdminContext.Provider>,
    );
    await screen.findByRole('group', { name: 'What agents are told' });
    await waitFor(() =>
      expect(authFetchMock.mock.calls.filter(([url]) => url === '/api/agent/instructions')).toHaveLength(1),
    );
    const order = authFetchMock.mock.calls.map(([url]) => url);
    expect(order.indexOf('/api/setup/status')).toBeLessThan(order.indexOf('/api/agent/instructions'));
  });
});
