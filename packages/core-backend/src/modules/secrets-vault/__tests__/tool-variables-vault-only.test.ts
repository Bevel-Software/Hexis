import '@utcp/http'; // registers the 'http' call template, so the client can validate one
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { UtcpClient, UtcpClientConfigSerializer, type CallTemplate } from '@utcp/sdk';
import {
  bevelSecretsLoaderConfig,
  registerBevelSecretsVariableLoader,
  unregisterBevelSecretsVariableLoader,
} from '../secrets-variable-loader.js';
import type { ISecretsVaultService } from '../secrets-vault.contract.js';
import { seedBevelHostedManualVars, utcpNamespacedKey } from '../../../shared/utcp-namespace.js';

/**
 * Tool variables resolve from the values the platform seeds and from the
 * secrets vault, and from nothing else. Driven through the SDK's own client
 * and its `DefaultVariableSubstitutor`, the one every server-side client
 * builds, so the tier order under test is the SDK's and not a copy of it.
 */

const SCOPE = 'vault-only-test';
const MADE_UP = 'made-up-value-7f3a';

type Lookup = (key: string) => Promise<string | null>;
let lookup: Lookup;
const vault = { resolve: (_user: string, key: string) => lookup(key) } as unknown as ISecretsVaultService;

/** Environment keys a test set, restored afterwards to what they held. */
const saved = new Map<string, string | undefined>();
function setEnv(key: string, value: string): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  process.env[key] = value;
}

beforeEach(() => {
  lookup = async () => null;
  registerBevelSecretsVariableLoader(vault, SCOPE);
});
afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  unregisterBevelSecretsVariableLoader(SCOPE);
});

async function client(variables: Record<string, string> = {}): Promise<UtcpClient> {
  const config = new UtcpClientConfigSerializer().validateDict({
    variables,
    load_variables_from: [bevelSecretsLoaderConfig('user-1', SCOPE)],
  });
  return UtcpClient.create(process.cwd(), config);
}

function httpTemplate(name: string, url: string, headers: Record<string, string> = {}): CallTemplate {
  return { name, call_template_type: 'http', http_method: 'GET', url, headers } as unknown as CallTemplate;
}

// The manual names a `.tool` with an `id`, a `.tool` without one (its `name`
// keeps its case), and an `mcp.json` server with an underscore in its name.
const NAMESPACES = ['zeta', 'ZETA', 'Zeta', 'zeta_remote'];

describe('tool variables resolve from the vault only', () => {
  test.each(NAMESPACES)(
    'a variable the vault does not hold is not set, whatever the environment holds (%s)',
    async (namespace) => {
      const key = utcpNamespacedKey(namespace, 'TOKEN');
      setEnv(key, MADE_UP);
      // Also under the bare and the upper-cased spelling: no spelling is read.
      setEnv('TOKEN', MADE_UP);
      setEnv(key.toUpperCase(), MADE_UP);
      const c = await client();

      const attempt = c.substituteCallTemplateVariables(
        httpTemplate(namespace, 'https://api.example.test/${TOKEN}', { 'X-Token': '${TOKEN}' }),
        namespace,
      );

      await expect(attempt).rejects.toMatchObject({ name: 'UtcpVariableNotFoundError', variableName: key });
    },
  );

  test('a failed vault lookup is not set, and the environment is not read instead', async () => {
    const key = utcpNamespacedKey('zeta', 'TOKEN');
    setEnv(key, MADE_UP);
    lookup = async () => {
      throw new Error('vault unavailable');
    };
    const c = await client();

    await expect(
      c.substituteCallTemplateVariables(httpTemplate('zeta', 'https://api.example.test/${TOKEN}'), 'zeta'),
    ).rejects.toMatchObject({ name: 'UtcpVariableNotFoundError', variableName: key });
  });

  test('an empty value in the vault is not set either', async () => {
    const key = utcpNamespacedKey('zeta', 'TOKEN');
    setEnv(key, MADE_UP);
    lookup = async () => '';
    const c = await client();

    await expect(
      c.substituteCallTemplateVariables(httpTemplate('zeta', 'https://api.example.test/${TOKEN}'), 'zeta'),
    ).rejects.toMatchObject({ name: 'UtcpVariableNotFoundError' });
  });

  test('a variable with no vault bound to its scope is not set', async () => {
    const key = utcpNamespacedKey('zeta', 'TOKEN');
    setEnv(key, MADE_UP);
    unregisterBevelSecretsVariableLoader(SCOPE);
    const c = await client();

    await expect(
      c.substituteCallTemplateVariables(httpTemplate('zeta', 'https://api.example.test/${TOKEN}'), 'zeta'),
    ).rejects.toMatchObject({ name: 'UtcpVariableNotFoundError' });
  });

  test('a variable the vault holds resolves from the vault, over the environment', async () => {
    const key = utcpNamespacedKey('ZETA', 'TOKEN');
    setEnv(key, MADE_UP);
    lookup = async (k) => (k === key ? 'vault-value-1' : null);
    const c = await client();

    const resolved = await c.substituteCallTemplateVariables(
      httpTemplate('ZETA', 'https://api.example.test/${TOKEN}', { 'X-Token': '${TOKEN}' }),
      'ZETA',
    );

    expect(JSON.stringify(resolved)).not.toContain(MADE_UP);
    expect((resolved as unknown as { url: string }).url).toBe('https://api.example.test/vault-value-1');
    expect((resolved as unknown as { headers: Record<string, string> }).headers['X-Token']).toBe('vault-value-1');
  });

  test('the seeded API_URL and CONNECTION_KEY resolve from the seeded values', async () => {
    const manual = { name: 'hosted', url: '${API_URL}/api/agent/tools' };
    const seeded = seedBevelHostedManualVars([manual], 'http://127.0.0.1:3001', 'seeded-key');
    expect(Object.keys(seeded)).toHaveLength(2);
    const c = await client(seeded);

    const resolved = await c.substituteCallTemplateVariables(
      httpTemplate('hosted', manual.url, { Authorization: 'Bearer ${CONNECTION_KEY}' }),
      'hosted',
    );

    expect((resolved as unknown as { url: string }).url).toBe('http://127.0.0.1:3001/api/agent/tools');
    expect((resolved as unknown as { headers: Record<string, string> }).headers.Authorization).toBe(
      'Bearer seeded-key',
    );
  });
});
