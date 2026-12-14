import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  editableDescriptionFromSource,
  fetchEditableAgentDescription,
  mergeEditableDescription,
  saveAgentDescription,
} from '../agent-instructions.api';

describe('inline agent-description source handling', () => {
  it('shows only the agent-visible text in the editor', () => {
    expect(
      editableDescriptionFromSource(
        '<!-- private starter notes -->\r\nAcme builds solar farms.<!-- private reminder -->\r\n\r\nCheck Projects/.',
      ),
    ).toBe('Acme builds solar farms.\n\nCheck Projects/.');
  });

  it('retains private comments while replacing the public description', () => {
    const source = '<!-- starter notes -->\nOld public text.\n<!-- private reminder -->\n';
    expect(mergeEditableDescription(source, 'New public text.')).toBe(
      '<!-- starter notes -->\n\n<!-- private reminder -->\n\nNew public text.\n',
    );
  });

  it('closes an unterminated private comment before the new public text', () => {
    const source = 'Old public text.\n<!-- private note without a closer';
    expect(mergeEditableDescription(source, 'New public text.')).toBe(
      '<!-- private note without a closer\n-->\n\nNew public text.\n',
    );
  });

  it('can clear the public description without deleting private comments', () => {
    expect(mergeEditableDescription('Visible.<!-- keep me -->', '   ')).toBe('<!-- keep me -->\n');
  });
});

describe('the description routes', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const lastCall = () => {
    const [input, init] = fetchMock.mock.calls.at(-1)!;
    return { url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
  };

  it('loads the text as saved from GET /api/setup/agent-description, the editor showing the agent-visible part', async () => {
    fetchMock.mockResolvedValue(json(200, { source: '<!-- note -->\nAcme.\n' }));

    await expect(fetchEditableAgentDescription()).resolves.toEqual({ source: '<!-- note -->\nAcme.\n', description: 'Acme.' });
    expect(lastCall()).toMatchObject({ url: '/api/setup/agent-description', method: 'GET' });
  });

  it('opens empty when none is saved', async () => {
    fetchMock.mockResolvedValue(json(200, { source: '' }));

    await expect(fetchEditableAgentDescription()).resolves.toEqual({ source: '', description: '' });
  });

  it('surfaces a refused load with the server\'s sentence rather than opening an empty editor', async () => {
    fetchMock.mockResolvedValue(json(403, { error: 'Admins only' }));

    await expect(fetchEditableAgentDescription()).rejects.toThrow('Admins only');
  });

  it('saves the merged text with PUT, conditionally on the text it loaded', async () => {
    fetchMock.mockResolvedValue(json(200, { source: '<!-- private note -->\n\nNew public text.\n' }));
    const source = '<!-- private note -->\nOld public text.\n';

    await saveAgentDescription(source, 'New public text.');

    expect(lastCall()).toEqual({
      url: '/api/setup/agent-description',
      method: 'PUT',
      body: { source: '<!-- private note -->\n\nNew public text.\n', ifMatch: source },
    });
  });

  it('a 409 is thrown with the server\'s sentence', async () => {
    fetchMock.mockResolvedValue(
      json(409, { error: 'Somebody else changed the description meanwhile. Open the editor again to see it.', kind: 'description-changed' }),
    );

    await expect(saveAgentDescription('Old.', 'New.')).rejects.toThrow(
      'Somebody else changed the description meanwhile. Open the editor again to see it.',
    );
  });
});
