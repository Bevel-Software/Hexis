import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

/**
 * Making a plugin.
 *
 * A plugin comes from the dedicated provisioning endpoint — the server owns
 * the folder, the seeded access.md and the commit. What is worth testing here
 * is the two refusals the dialog can reach before the call — a name that
 * collides with a plugin you cannot even see, and a name that would create a
 * nested folder — plus the fact that the caller lands somewhere real
 * afterwards, and that the server's own refusal is what the toast shows.
 */

const pluginsMock = vi.hoisted(() => ({ createPlugin: vi.fn() }));
vi.mock('../services/plugins.api', () => ({
  createPlugin: pluginsMock.createPlugin,
}));

import { NewPluginDialog } from '../components/NewPluginDialog';
import { LibraryToastProvider } from '../state/toast';
import { SpacesContext, type SpacesState } from '../../spaces';
import type { ReachableSpace } from '../../spaces/utils/space-location';
import { firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';

function LocationProbe() {
  const location = useLocation();
  return <div aria-label="pathname">{location.pathname}</div>;
}

/** The spaces of both apps, as the provider says them: Skills & Tools has `Skills` and `Plugins`. */
const SPACES = firstSpaces();

function spacesState(spaces: readonly ReachableSpace[]): SpacesState {
  return { spaces, personal: [], mayManage: false, loading: false, known: true, refresh: async () => {}, put: () => {} };
}

function renderDialog(existing: string[] = ['GTM', 'Finance'], where?: string, spaces: readonly ReachableSpace[] = SPACES) {
  const onCreated = vi.fn();
  const onClose = vi.fn();
  render(
    <MemoryRouter initialEntries={['/skills-and-tools']}>
      <SpacesContext.Provider value={spacesState(spaces)}>
        <LibraryToastProvider>
          <Routes>
            <Route
              path="*"
              element={
                <NewPluginDialog existing={existing} where={where} onClose={onClose} onCreated={onCreated} />
              }
            />
          </Routes>
          <LocationProbe />
        </LibraryToastProvider>
      </SpacesContext.Provider>
    </MemoryRouter>,
  );
  return {
    onCreated,
    onClose,
    field: () => screen.getByRole('textbox', { name: 'Plugin name' }),
    submit: () => screen.getByRole('button', { name: /Create plugin|Creating/ }),
    pathname: () => screen.getByLabelText('pathname').textContent,
  };
}

describe('NewPluginDialog', () => {
  beforeEach(() => {
    pluginsMock.createPlugin.mockReset();
    // A folder AND an identity that both DIFFER from the input, so a dialog
    // that navigates with the typed name — or with the folder — fails here.
    pluginsMock.createPlugin.mockImplementation(async (name: string) => ({
      folder: `${name}-canonical`,
      name: `${name.toLowerCase()}-id`,
    }));
  });

  it('typing straight after opening lands in the name (05f06b287)', async () => {
    const { field } = renderDialog();
    expect(field()).toHaveFocus();
    await userEvent.keyboard('Design');
    expect(field()).toHaveValue('Design');
  });

  it('will not create an unnamed plugin', () => {
    const { submit } = renderDialog();
    expect(submit()).toBeDisabled();
  });

  it('with no place given, makes the plugin in the first space of Skills & Tools and opens it', async () => {
    const { field, submit, onCreated, pathname } = renderDialog();
    fireEvent.change(field(), { target: { value: '  Design  ' } });
    fireEvent.click(submit());

    // Trimmed — the endpoint owns everything after the name. No place: the first Skills & Tools space.
    await waitFor(() => expect(pluginsMock.createPlugin).toHaveBeenCalledWith('Design', 'Skills'));
    // The route is built from the SERVER's identity — not the typed name, not the folder.
    await waitFor(() => expect(pathname()).toBe('/skills-and-tools/plugins/design-id'));
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/This one goes in/)).toBeNull();
  });

  it('with no place given, asks which space of Skills & Tools, and makes it in the one picked', async () => {
    const { field, submit } = renderDialog();
    const select = screen.getByRole('combobox', { name: /Space/ });
    // Only the spaces of Skills & Tools are offered, never a Knowledge space.
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Skills', 'Plugins']);
    fireEvent.change(select, { target: { value: 'Plugins' } });
    fireEvent.change(field(), { target: { value: 'Design' } });
    fireEvent.click(submit());
    await waitFor(() => expect(pluginsMock.createPlugin).toHaveBeenCalledWith('Design', 'Plugins'));
  });

  it('asks no question when Skills & Tools has one space, and makes it there', async () => {
    const team = spaceFixture({ id: 'sp-team', app: 'skills', name: 'Team Skills', folder: 'Skills' });
    const { field, submit } = renderDialog([], undefined, [SPACES[0]!, team]);
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.change(field(), { target: { value: 'Design' } });
    fireEvent.click(submit());
    await waitFor(() => expect(pluginsMock.createPlugin).toHaveBeenCalledWith('Design', 'Team Skills'));
  });

  it('cannot make a plugin while no space of Skills & Tools is known', () => {
    const { field, submit } = renderDialog([], undefined, []);
    fireEvent.change(field(), { target: { value: 'Design' } });
    expect(submit()).toBeDisabled();
  });

  it('makes the plugin inside the folder it was opened from, and says so', async () => {
    const { field, submit } = renderDialog(['GTM'], 'Plugins/Teams/EU');
    expect(screen.getByText(/This one goes in/)).toHaveTextContent('Plugins/Teams/EU/');
    // The place is given: no question.
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.change(field(), { target: { value: 'Design' } });
    fireEvent.click(submit());
    await waitFor(() => expect(pluginsMock.createPlugin).toHaveBeenCalledWith('Design', 'Plugins/Teams/EU'));
  });

  it('refuses a name that is already taken, whoever can see it', () => {
    // `existing` carries LOCKED plugins too. Creating `Plugins/Finance` when a
    // Finance you cannot read exists would not make a plugin — it would put
    // your items in somebody else's.
    const { field, submit } = renderDialog(['GTM', 'Finance']);
    fireEvent.change(field(), { target: { value: 'finance' } });
    expect(screen.getByRole('alert')).toHaveTextContent('already exists');
    expect(submit()).toBeDisabled();
  });

  it('refuses a name that would create a nested folder', () => {
    // `Plugins/A/B` would be read back by `pluginOfPath` as the plugin "A".
    const { field, submit } = renderDialog();
    fireEvent.change(field(), { target: { value: 'GTM/EMEA' } });
    expect(screen.getByRole('alert')).toHaveTextContent('/');
    expect(submit()).toBeDisabled();
  });

  it("shows the server's own refusal and stays open", async () => {
    // The server's check runs against the live tree (ours against a stale
    // catalog), so ITS words are the ones worth showing.
    pluginsMock.createPlugin.mockRejectedValue(
      new Error('Plugin names starting with "personal-" are reserved.'),
    );
    const { field, submit, onClose } = renderDialog();
    fireEvent.change(field(), { target: { value: 'personal-notes' } });
    fireEvent.click(submit());

    expect(await screen.findByText(/reserved/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
