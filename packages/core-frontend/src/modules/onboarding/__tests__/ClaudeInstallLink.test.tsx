import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ClaudeInstallLink } from '../components/ClaudeInstallLink';

/**
 * The two states of the connect affordance: a live button on a reachable
 * address, nothing on a dead one.
 */
describe('ClaudeInstallLink', () => {
  it('renders the install link for a reachable https address', () => {
    render(<ClaudeInstallLink mcpUrl="https://kb.acme.com/api/mcp" />);
    const link = screen.getByRole('link', { name: 'Add to Claude' });
    expect(link).toHaveAttribute('href', expect.stringContaining('claude.ai'));
  });

  it('renders nothing for an unreachable address', () => {
    const { container } = render(<ClaudeInstallLink mcpUrl="http://localhost:3001/api/mcp" />);
    expect(container).toBeEmptyDOMElement();
  });
});
