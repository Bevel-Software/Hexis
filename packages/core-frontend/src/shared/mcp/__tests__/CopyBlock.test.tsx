import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CopyBlock } from '../CopyBlock';

const { copyMock } = vi.hoisted(() => ({ copyMock: vi.fn<(text: string) => Promise<boolean>>() }));
vi.mock('../../../lib/clipboard', () => ({ copyToClipboard: copyMock }));

/**
 * `CopyBlock` is rendered by code outside this package with `label`, `value`
 * and `rows`, and read back as a field's value. It answers a copy the way
 * `SnippetBlock` does, because it is one.
 */
describe('CopyBlock', () => {
  beforeEach(() => copyMock.mockReset());

  it('names the field even when it has no label', () => {
    render(<CopyBlock label={null} value="tok_1" rows={1} />);
    expect(screen.getByRole('textbox', { name: 'Text to copy' })).toHaveValue('tok_1');
  });

  it('shows the value in a field, named by its label', () => {
    render(<CopyBlock label="Secret token" value="tok_1" rows={1} />);
    expect(screen.getByRole('textbox', { name: 'Secret token' })).toHaveValue('tok_1');
    expect(screen.getByText('Secret token')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy: Secret token' })).toHaveAttribute('type', 'button');
  });

  it('says a copy landed, out loud', async () => {
    copyMock.mockResolvedValue(true);
    render(<CopyBlock label="Secret token" value="tok_1" rows={1} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy: Secret token' }));
    });
    expect(copyMock).toHaveBeenCalledWith('tok_1');
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
  });

  it('says a refused copy and selects the value to copy by hand', async () => {
    copyMock.mockResolvedValue(false);
    render(<CopyBlock label={null} value="tok_1" rows={1} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy to clipboard' }));
    });
    expect(screen.getByRole('status')).toHaveTextContent('Copy failed');
    expect(screen.getByText(/Your browser did not allow copying/)).toBeInTheDocument();
    const field = screen.getByDisplayValue('tok_1') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe('tok_1'.length);
  });
});
