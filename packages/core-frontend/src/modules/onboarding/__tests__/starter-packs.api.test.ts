import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/api', () => ({ authFetch: vi.fn() }));

import { authFetch } from '../../../lib/api';
import { StarterPackApiError, chooseStarterPack, fetchStarterPacks } from '../services/starter-packs.api';

/**
 * The starter-pack calls as the server answers them since a pack makes its
 * own spaces (D126): the chosen pack names its Knowledge space and says
 * whether anyone wrote there, and a choice says the spaces it wrote into.
 */

const answer = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

beforeEach(() => {
  vi.mocked(authFetch).mockReset();
});

describe('fetchStarterPacks', () => {
  it("hands on the chosen pack's space, its untouched pages as space paths, and whether a page was written", async () => {
    const chosenPack = {
      id: 'sales',
      name: 'Sales',
      firstPagePrompt: 'Fill in the Customers page.',
      space: 'Sales',
      starterPages: ['Sales/About us.md'],
      written: true,
    };
    vi.mocked(authFetch).mockResolvedValue(answer({ offered: false, chosen: 'sales', packs: [], chosenPack }));
    expect(await fetchStarterPacks()).toEqual({ offered: false, chosen: 'sales', packs: [], chosenPack });
    expect(authFetch).toHaveBeenCalledWith('/api/onboarding/starter-packs');
  });

  it('keeps a chosen pack whose space is gone, with no space', async () => {
    const chosenPack = { id: 'sales', name: 'Sales', firstPagePrompt: '', space: null, starterPages: [], written: false };
    vi.mocked(authFetch).mockResolvedValue(answer({ offered: false, chosen: 'sales', packs: [], chosenPack }));
    expect((await fetchStarterPacks()).chosenPack).toEqual(chosenPack);
  });
});

describe('chooseStarterPack', () => {
  it('posts the id and answers the spaces the pack wrote into', async () => {
    const applied = {
      id: 'sales',
      name: 'Sales',
      pages: 2,
      skills: 2,
      summary: 'Added 2 pages and 2 skills for Sales.',
      spaces: ['Sales', 'Sales Skills and Tools'],
    };
    vi.mocked(authFetch).mockResolvedValue(answer(applied));
    expect(await chooseStarterPack('sales')).toEqual(applied);
    expect(authFetch).toHaveBeenCalledWith('/api/onboarding/starter-pack', expect.objectContaining({ method: 'POST', body: JSON.stringify({ id: 'sales' }) }));
  });

  it("refuses in the server's words", async () => {
    vi.mocked(authFetch).mockResolvedValue(answer({ error: 'Starter pages were already chosen for this knowledge base.' }, 409));
    const refused = await chooseStarterPack('sales').catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(StarterPackApiError);
    expect(refused).toMatchObject({ status: 409, message: 'Starter pages were already chosen for this knowledge base.' });
  });
});
