import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConnectAsChoice } from '../components/ConnectAsChoice';
import { connectedAsLabel, type BotChoice } from '../services/agent-choices.api';

const CODER: BotChoice = {
  id: 'delivery-coder',
  name: 'delivery-coder',
  description: 'writes and verifies the code for one delivery ticket',
  address: 'delivery-coder@agent.hexis',
  unavailable: null,
};
const TWIN: BotChoice = {
  id: 'release-helper',
  name: 'release-helper',
  description: '',
  address: 'release-helper@agent.hexis',
  unavailable: 'two files share the id release-helper',
};

describe('ConnectAsChoice', () => {
  it('shows nothing when no bot is on offer: the connection is the person\'s', () => {
    const { container } = render(<ConnectAsChoice bots={[]} value={null} onChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is one closed dropdown showing the choice made, Myself with the person\'s address by default', () => {
    render(<ConnectAsChoice bots={[CODER]} myselfEmail="dana@acme.com" value={null} onChange={() => {}} />);
    const box = screen.getByRole('combobox', { name: 'Connect as' });
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(box).toHaveTextContent('Myself dana@acme.com · everything you may read and write');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('opens on Myself first, chosen; then each bot as "Bot · description"', async () => {
    render(<ConnectAsChoice bots={[CODER]} myselfEmail="dana@acme.com" value={null} onChange={() => {}} />);
    await userEvent.click(screen.getByRole('combobox', { name: 'Connect as' }));
    const options = within(screen.getByRole('listbox', { name: 'Connect as' })).getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveTextContent('Myselfdana@acme.com · everything you may read and write');
    expect(options[1]).toHaveAttribute('aria-selected', 'false');
    expect(options[1]).toHaveTextContent('Bot · writes and verifies the code for one delivery ticket');
    expect(screen.queryByText(/Everything/)).not.toBeInTheDocument();
  });

  it('lists a bot that cannot be used, disabled, with its reason', async () => {
    const onChange = vi.fn();
    render(<ConnectAsChoice bots={[CODER, TWIN]} value={null} onChange={onChange} />);
    const box = screen.getByRole('combobox', { name: 'Connect as' });
    await userEvent.click(box);
    const twin = screen.getByRole('option', { name: /release-helper/ });
    expect(twin).toHaveAttribute('aria-disabled', 'true');
    expect(twin).toHaveTextContent('Cannot be used: two files share the id release-helper');
    await userEvent.click(twin);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('option', { name: /delivery-coder/ }));
    expect(onChange).toHaveBeenCalledWith('delivery-coder');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(box).toHaveFocus();
  });

  it('shows a chosen bot in the closed dropdown, and marks it in the open list', async () => {
    render(<ConnectAsChoice bots={[CODER]} value="delivery-coder" onChange={() => {}} />);
    const box = screen.getByRole('combobox', { name: 'Connect as' });
    expect(box).toHaveTextContent('delivery-coder Bot · writes and verifies the code for one delivery ticket');
    await userEvent.click(box);
    expect(screen.getByRole('option', { name: /delivery-coder/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('is walked from the keyboard: arrows past an unusable bot, Enter picks, Escape closes without a change', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const BOARD: BotChoice = { ...CODER, id: 'board', name: 'board', description: 'keeps the board tidy' };
    render(<ConnectAsChoice bots={[TWIN, CODER, BOARD]} value={null} onChange={onChange} />);
    const box = screen.getByRole('combobox', { name: 'Connect as' });
    box.focus();

    await user.keyboard('{ArrowDown}');
    expect(box).toHaveAttribute('aria-expanded', 'true');
    const active = () => document.getElementById(box.getAttribute('aria-activedescendant')!);
    expect(active()).toHaveTextContent(/^Myself/);

    // The unusable bot can be reached, so its reason is read, but Enter does not pick it.
    await user.keyboard('{ArrowDown}');
    expect(active()).toHaveTextContent(/^release-helper/);
    await user.keyboard('{Enter}');
    expect(onChange).not.toHaveBeenCalled();

    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('delivery-coder');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(box).toHaveFocus();

    await user.keyboard('{End}');
    expect(active()).toHaveTextContent(/^board/);
    await user.keyboard('{Home}');
    expect(active()).toHaveTextContent(/^Myself/);
    await user.keyboard('{Escape}');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(onChange).toHaveBeenCalledTimes(1);

    // Typing a name's first letters goes to it, as in a native select.
    await user.keyboard('b');
    expect(active()).toHaveTextContent(/^board/);
    await user.keyboard(' ');
    expect(onChange).toHaveBeenLastCalledWith('board');
    expect(box).toHaveAttribute('aria-expanded', 'false');
  });

  it('starts a new search after the list closes, however it closed', async () => {
    // The clock stands still, so every letter below falls inside one typing pause.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const user = userEvent.setup();
      const BOARD: BotChoice = { ...CODER, id: 'board', name: 'board', description: 'keeps the board tidy' };
      render(<ConnectAsChoice bots={[TWIN, CODER, BOARD]} value={null} onChange={() => {}} />);
      const box = screen.getByRole('combobox', { name: 'Connect as' });
      const active = () => document.getElementById(box.getAttribute('aria-activedescendant') ?? '');
      box.focus();

      // Letters typed while the list is open make one word.
      await user.keyboard('re');
      expect(active()).toHaveTextContent(/^release-helper/);
      await user.keyboard('{Escape}');
      await user.keyboard('d');
      expect(active()).toHaveTextContent(/^delivery-coder/);
      await user.keyboard(' ');
      await user.keyboard('b');
      expect(active()).toHaveTextContent(/^board/);
      await user.keyboard('{Tab}');
      box.focus();
      await user.keyboard('m');
      expect(active()).toHaveTextContent(/^Myself/);
      await user.click(box);
      await user.click(box);
      await user.keyboard('d');
      expect(active()).toHaveTextContent(/^delivery-coder/);
      await user.click(document.body);
      box.focus();
      await user.keyboard('r');
      expect(active()).toHaveTextContent(/^release-helper/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cannot be opened while disabled', async () => {
    render(<ConnectAsChoice bots={[CODER]} value={null} onChange={() => {}} disabled />);
    const box = screen.getByRole('combobox', { name: 'Connect as' });
    expect(box).toBeDisabled();
    await userEvent.click(box);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('closes an open list when it is disabled: enabling it does not reopen it, and the next letter starts a new search', async () => {
    // The clock stands still, so every letter below falls inside one typing pause.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const user = userEvent.setup();
      const props = { bots: [TWIN, CODER], value: null, onChange: () => {} };
      const { rerender } = render(<ConnectAsChoice {...props} />);
      const box = screen.getByRole('combobox', { name: 'Connect as' });
      const active = () => document.getElementById(box.getAttribute('aria-activedescendant') ?? '');
      box.focus();
      await user.keyboard('r');
      expect(active()).toHaveTextContent(/^release-helper/);

      rerender(<ConnectAsChoice {...props} disabled />);
      expect(box).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

      rerender(<ConnectAsChoice {...props} />);
      expect(box).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      box.focus();
      await user.keyboard('d');
      expect(active()).toHaveTextContent(/^delivery-coder/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks the person to confirm Myself when the bots could not be loaded', () => {
    render(<ConnectAsChoice bots={[]} value={null} onChange={() => {}} unavailable={{ confirmed: false, onConfirm: () => {} }} />);
    expect(screen.getByRole('alert')).toHaveTextContent("Your bots couldn't be loaded");
    expect(screen.getByLabelText('Connect as Myself anyway')).not.toBeChecked();
  });
});

describe('connectedAsLabel', () => {
  it('says as whom a connection is connected, and why it stopped', () => {
    expect(connectedAsLabel({ kind: 'myself' })).toBe('Connected as you');
    expect(connectedAsLabel(undefined)).toBe('Connected as you');
    expect(connectedAsLabel({ kind: 'bot', name: 'delivery-coder', stopped: null })).toBe('Connected as delivery-coder');
    expect(connectedAsLabel({ kind: 'bot', name: 'release-helper', stopped: 'you may no longer edit this bot' })).toBe(
      'Connected as release-helper · stopped: you may no longer edit this bot',
    );
  });
});
