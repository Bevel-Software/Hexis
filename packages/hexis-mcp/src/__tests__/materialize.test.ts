import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { ConnectionKeyRejectedError } from '../deployment.js';
import {
  expandPlaceholders,
  extractArchive,
  materializePlugin,
  prepareStdioSpec,
  readBodyCappedToFile,
  resolveCommand,
  type MaterializedPlugin,
} from '../materialize.js';
import type { HexisMcpConfig } from '../config.js';
import { setReportedClient } from '../handshake.js';

let root: string;
let m: MaterializedPlugin;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-mat-'));
  m = { pluginRoot: path.join(root, 'plugin'), pluginData: path.join(root, 'data') };
  await fs.mkdir(path.join(m.pluginRoot, 'bin'), { recursive: true });
  await fs.mkdir(m.pluginData, { recursive: true });
  await fs.writeFile(path.join(m.pluginRoot, 'bin', 'server.js'), '// server\n');
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('materializePlugin: the archive request', () => {
  const previousHome = process.env.HEXIS_HOME;
  beforeEach(() => {
    process.env.HEXIS_HOME = root;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setReportedClient(null);
    if (previousHome === undefined) delete process.env.HEXIS_HOME;
    else process.env.HEXIS_HOME = previousHome;
  });

  it('reports the harness beside the credential, like every other upstream read', async () => {
    setReportedClient({ name: 'pi', version: '0.52.0' });
    const inits: Array<RequestInit | undefined> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        inits.push(init);
        return new Response('{}', { status: 500 });
      }),
    );
    const config: HexisMcpConfig = { baseUrl: 'https://x.example', connectionKey: 'bevel_k' };
    await expect(materializePlugin(config, 'GTM')).rejects.toThrow(/HTTP 500/);
    const headers = (inits[0]?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer bevel_k');
    expect(headers['X-Bevel-Client']).toBe('pi/0.52.0');
  });

  it('sends no client header when the harness named no client', async () => {
    setReportedClient(null);
    const inits: Array<RequestInit | undefined> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        inits.push(init);
        return new Response('{}', { status: 500 });
      }),
    );
    const config: HexisMcpConfig = { baseUrl: 'https://x.example', connectionKey: 'bevel_k' };
    await expect(materializePlugin(config, 'GTM')).rejects.toThrow(/HTTP 500/);
    const headers = (inits[0]?.headers ?? {}) as Record<string, string>;
    expect(headers['X-Bevel-Client']).toBeUndefined();
  });
});

describe('materializePlugin: a rejected connection key', () => {
  const previousHome = process.env.HEXIS_HOME;
  beforeEach(() => {
    process.env.HEXIS_HOME = root;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (previousHome === undefined) delete process.env.HEXIS_HOME;
    else process.env.HEXIS_HOME = previousHome;
  });

  it('ends in the same plain sentence as every other key-authenticated request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const config: HexisMcpConfig = { baseUrl: 'https://x.example', connectionKey: 'bevel_k' };
    await expect(materializePlugin(config, 'GTM')).rejects.toBeInstanceOf(ConnectionKeyRejectedError);
  });

  it('keeps a sign-in\'s 401 generic — only a key is the key\'s fault', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const config: HexisMcpConfig = {
      baseUrl: 'https://x.example',
      connectionKey: 'internal',
      renewConnectionKey: async () => {
        throw new Error('materializePlugin does not renew');
      },
    };
    const err = await materializePlugin(config, 'GTM').catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(ConnectionKeyRejectedError);
    expect(String(err)).toMatch(/HTTP 401/);
  });
});

describe('materializePlugin: plugin folder names', () => {
  // Every refusal below throws before any directory or request exists, so a
  // dead deployment address is fine here.
  const config: HexisMcpConfig = { baseUrl: 'http://127.0.0.1:1', connectionKey: 'k' };

  it('refuses the reserved fallback namespace in ANY casing — the filesystems here fold case', async () => {
    await expect(materializePlugin(config, '.hexis-fallbacks')).rejects.toThrow(/reserved/);
    // A folder differing only in case would alias the reserved directory on
    // Windows and default macOS, putting the stale-fallback sweep in reach of
    // a "plugin"'s files.
    await expect(materializePlugin(config, '.HEXiS-FALLBACKS')).rejects.toThrow(/reserved/);
  });

  it('refuses separators, dot-navigation and empty names', async () => {
    for (const bad of ['', '.', '..', 'a/b', 'a\\b']) {
      await expect(materializePlugin(config, bad)).rejects.toThrow(/not a plugin folder/);
    }
  });
});

describe('expandPlaceholders', () => {
  it('is a single, non-recursive replacement; unknown placeholders stay literal', () => {
    expect(expandPlaceholders('${PLUGIN_ROOT}/rules.yaml', m)).toBe(`${m.pluginRoot}/rules.yaml`);
    expect(expandPlaceholders('${PLUGIN_DATA}/cache', m)).toBe(`${m.pluginData}/cache`);
    // The spec: "Unrecognized placeholder-like text MUST remain literal."
    expect(expandPlaceholders('${VENDOR_KEY}', m)).toBe('${VENDOR_KEY}');
  });

  it('never rescans replacement text — a directory whose PATH contains a token stays literal', () => {
    const odd: MaterializedPlugin = { pluginRoot: '/odd/${PLUGIN_DATA}', pluginData: '/data' };
    expect(expandPlaceholders('${PLUGIN_ROOT}/rules.yaml', odd)).toBe('/odd/${PLUGIN_DATA}/rules.yaml');
  });
});

describe('extractArchive', () => {
  const zipWith = async (name: string, entries: [string, string][]) => {
    const zip = new AdmZip();
    for (const [entryName, content] of entries) zip.addFile(entryName, Buffer.from(content));
    const archive = path.join(root, name);
    await fs.writeFile(archive, zip.toBuffer());
    return archive;
  };

  it('counts EVERY entry against the cap, directory entries included', async () => {
    // Two directory entries + two files = four entries; a cap of 3 must trip
    // even though only two entries would ever be extracted.
    const archive = await zipWith('caps.zip', [
      ['d1/', ''],
      ['d2/', ''],
      ['d1/a.txt', 'a'],
      ['d2/b.txt', 'b'],
    ]);
    const dest = path.join(root, 'out-refused');
    await fs.mkdir(dest, { recursive: true });
    await expect(extractArchive(archive, dest, 'p', 1024, 3)).rejects.toThrow(/more than 3 entries/);
  });

  it('extracts an archive that sits exactly at the cap', async () => {
    const archive = await zipWith('fits.zip', [
      ['d1/', ''],
      ['d1/a.txt', 'a'],
    ]);
    const dest = path.join(root, 'out-fits');
    await fs.mkdir(dest, { recursive: true });
    await extractArchive(archive, dest, 'p', 1024, 2);
    expect((await fs.readFile(path.join(dest, 'd1', 'a.txt'))).toString()).toBe('a');
  });
});

describe('readBodyCappedToFile', () => {
  const stream = (...chunks: string[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
        controller.close();
      },
    });

  it('spills a body under the cap to the file byte-for-byte', async () => {
    const dest = path.join(root, 'body.bin');
    await readBodyCappedToFile(stream('ab', 'cd'), 10, 'the archive', dest);
    expect((await fs.readFile(dest)).toString()).toBe('abcd');
  });

  it('refuses AS the cap is crossed — the oversized body is never held', async () => {
    // A pull-based endless stream: the pull count proves the refusal happened
    // at the cap, not after the producer finished.
    let pulls = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(4));
      },
    });
    const dest = path.join(root, 'body.bin');
    await expect(readBodyCappedToFile(endless, 10, 'the archive', dest)).rejects.toThrow(/download limit/);
    expect(pulls).toBeLessThan(10);
  });

  it('treats a missing body as an empty file', async () => {
    const dest = path.join(root, 'body.bin');
    await readBodyCappedToFile(null, 10, 'the archive', dest);
    expect((await fs.readFile(dest)).length).toBe(0);
  });
});

describe('resolveCommand', () => {
  it('passes a bare name through to PATH lookup', async () => {
    expect(await resolveCommand('npx', m)).toBe('npx');
  });

  it('resolves ./ against the plugin root when the target exists', async () => {
    expect(await resolveCommand('./bin/server.js', m)).toBe(
      path.resolve(m.pluginRoot, './bin/server.js'),
    );
  });

  it('refuses escapes, absolute paths, and missing targets', async () => {
    await expect(resolveCommand('./../../etc/passwd', m)).rejects.toThrow(/escapes the plugin root/);
    await expect(resolveCommand('/usr/bin/env', m)).rejects.toThrow(/bare executable name/);
    await expect(resolveCommand('./bin/missing', m)).rejects.toThrow(/does not exist/);
  });
});

describe('prepareStdioSpec', () => {
  it('expands args/env/cwd, adds the two runtime variables, defaults cwd to the root', async () => {
    const prepared = await prepareStdioSpec(
      {
        command: './bin/server.js',
        args: ['--rules', '${PLUGIN_ROOT}/rules.yaml'],
        env: { CACHE: '${PLUGIN_DATA}/cache' },
      },
      m,
    );
    expect(prepared.args).toEqual(['--rules', `${m.pluginRoot}/rules.yaml`]);
    expect(prepared.env).toEqual({
      CACHE: `${m.pluginData}/cache`,
      PLUGIN_ROOT: m.pluginRoot,
      PLUGIN_DATA: m.pluginData,
    });
    expect(prepared.cwd).toBe(m.pluginRoot);
  });

  it('refuses a server env that shadows the runtime variables', async () => {
    await expect(
      prepareStdioSpec({ command: 'npx', env: { PLUGIN_ROOT: '/lie' } }, m),
    ).rejects.toThrow(/must not declare PLUGIN_ROOT/);
  });
});
