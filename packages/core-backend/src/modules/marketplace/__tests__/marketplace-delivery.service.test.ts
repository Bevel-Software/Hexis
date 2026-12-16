import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { MarketplaceDeliveryService, type MarketplaceHeadSource } from '../marketplace-delivery.service.js';
import {
  MARKETPLACE_CONTENT_MAX_DECODED_BYTES,
  MARKETPLACE_CONTENT_MAX_FILES,
  MARKETPLACE_INDEX_MAX_BYTES,
  MarketplaceDeliveryError,
  audienceFor,
} from '../marketplace-delivery.js';
import type { IGitRunner } from '../../../shared/git.contract.js';

/**
 * The response bounds against a stub git runner, not a real repository: the
 * file-count and decoded-bytes bounds are enforced from the `ls-tree -l`
 * LISTING before any blob is read, so a synthetic listing proves them
 * without materialising 20,000 files, and the index bound without a 16 MiB
 * tree on disk. The routes drive this same service end to end over real git
 * (see marketplace-git.test.ts); these tests pin the bounds themselves.
 *
 * Every answer the runner can be asked for on this path is stubbed: the
 * index blob, the listing, single big blobs and `cat-file --batch` (through
 * the shared reader). A request the stub does not know throws, so a test
 * that passes asked the stub for exactly what the code should have asked.
 */

const SHA = 'a'.repeat(40);
const USER = { id: 'user-x', email: 'x@x.io' };

const pluginEntry = {
  name: 'gtm',
  description: 'Go to market',
  digest: `sha256:${'0'.repeat(64)}`,
  extras: [] as string[],
  skills: [{ name: 'deploy', description: 'Ship it.', digest: `sha256:${'0'.repeat(64)}` }],
  mcpServers: {} as Record<string, unknown>,
};

/** The index file the compiler writes, padded inside the name when a test needs it oversized. */
const indexBytes = (pad = 0): Buffer =>
  Buffer.from(JSON.stringify({ version: 1, name: `acme${'p'.repeat(pad)}`, plugins: [pluginEntry] }), 'utf-8');

/** One `ls-tree -l -z` record: mode, type, object id, right-aligned size, tab, path, NUL. */
const listingRecord = (oid: string, size: number, path: string): Buffer =>
  Buffer.from(`100644 blob ${oid} ${size}\t${path}\0`, 'utf-8');

const hexOid = (i: number): string => i.toString(16).padStart(40, '0');

/**
 * A runner that answers only what the delivery service asks for on this path.
 * `reads` counts every CONTENT blob served (never the index blob), so a test
 * can prove git was left untouched, e.g. a refusal raised from the listing
 * alone.
 */
function stubRunner(
  files: Map<string, Buffer>,
  listing: Buffer,
  index: Buffer,
  reads: { blobs: number } = { blobs: 0 },
): IGitRunner {
  return {
    run: async (_cwd: string, args: string[], opts: { input?: string }) => {
      const [cmd, sub, spec] = args as [string, string, string | undefined];
      if (cmd === 'cat-file' && sub === 'blob' && typeof spec === 'string') {
        if (spec.endsWith(':marketplace-index.json')) return { stdout: index, stderr: '' };
        const bytes = files.get(spec);
        if (!bytes) throw new Error(`stub holds no blob ${spec}`);
        reads.blobs += 1;
        return { stdout: bytes, stderr: '' };
      }
      if (cmd === 'cat-file' && sub === '--batch') {
        const parts: Buffer[] = [];
        for (const oid of (opts.input ?? '').split('\n').filter((l) => l !== '')) {
          const bytes = files.get(oid);
          if (!bytes) throw new Error(`stub holds no blob ${oid}`);
          parts.push(Buffer.concat([Buffer.from(`${oid} blob ${bytes.length}\n`, 'utf-8'), bytes, Buffer.from('\n')]));
        }
        reads.blobs += 1;
        return { stdout: Buffer.concat(parts), stderr: '' };
      }
      if (cmd === 'ls-tree' && sub === '-r') return { stdout: listing, stderr: '' };
      throw new Error(`stub does not run: ${args.join(' ')}`);
    },
  } as unknown as IGitRunner;
}

function serviceFor(
  files: Map<string, Buffer>,
  listing: Buffer,
  index: Buffer,
  reads?: { blobs: number },
): MarketplaceDeliveryService {
  const heads: MarketplaceHeadSource = { headFor: async () => ({ namespace: 'u-user-x', sha: SHA }) };
  return new MarketplaceDeliveryService(heads, stubRunner(files, listing, index, reads), '/stub/marketplace.git');
}

/** The refusal the service must raise, read back field by field. */
async function refusalOf(run: Promise<unknown>): Promise<MarketplaceDeliveryError> {
  const outcome = await run.then(
    (value) => value,
    (err) => err,
  );
  expect(outcome).toBeInstanceOf(MarketplaceDeliveryError);
  return outcome as MarketplaceDeliveryError;
}

describe('marketplace delivery bounds', () => {
  it('serves the files the listing names, with the audience and a digest over the served bytes', async () => {
    const files = new Map([
      ['b'.repeat(40), Buffer.from('hi')],
      ['c'.repeat(40), Buffer.from('yo')],
    ]);
    const listing = Buffer.concat([
      listingRecord('b'.repeat(40), 2, 'plugins/gtm/a.txt'),
      listingRecord('c'.repeat(40), 2, 'plugins/gtm/b/c.txt'),
    ]);
    const out = await serviceFor(files, listing, indexBytes()).content(USER, { commit: SHA, path: 'plugins/gtm' });
    expect(out.commit).toBe(SHA);
    expect(out.audience).toBe(audienceFor('user-x'));
    expect(out.files).toEqual([
      { path: 'a.txt', content: Buffer.from('hi').toString('base64') },
      { path: 'b/c.txt', content: Buffer.from('yo').toString('base64') },
    ]);
    // The digest, recomputed here from the wire contract rather than from the
    // implementation under test.
    const hash = createHash('sha256');
    for (const f of [...out.files].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))) {
      hash.update(`${f.path}\0${createHash('sha256').update(Buffer.from(f.content, 'base64')).digest('hex')}\n`, 'utf-8');
    }
    expect(out.digest).toBe(`sha256:${hash.digest('hex')}`);
  });

  it('names the folder as a literal pathspec, so a git that expands plain pathspecs cannot over-match', async () => {
    // A folder name comes from the compiled index and may carry `*`, `?` or
    // `[` (only separators and dot segments are refused). The listing must
    // ask for that name LITERALLY: a git that expanded the path argument as
    // a pathspec would list a sibling folder into the answer, and the served
    // digest would cover the wrong file set. The end-to-end suite pins what a
    // real git answers (see marketplace-git.test.ts); this pins the request.
    const seen: string[][] = [];
    const listing = Buffer.concat([listingRecord('b'.repeat(40), 2, 'plugins/gtm/a.txt')]);
    const runner: IGitRunner = {
      run: async (_cwd: string, args: string[], opts: { input?: string }) => {
        seen.push(args);
        if (args[0] === 'ls-tree') return { stdout: listing, stderr: '' };
        if (args[0] === 'cat-file' && args[1] === 'blob' && String(args[2]).endsWith(':marketplace-index.json')) {
          return { stdout: indexBytes(), stderr: '' };
        }
        if (args[0] === 'cat-file' && args[1] === '--batch') {
          const oid = 'b'.repeat(40);
          if ((opts.input ?? '').split('\n').includes(oid)) {
            return { stdout: Buffer.from(`${oid} blob 2\nhi\n`), stderr: '' };
          }
        }
        throw new Error(`stub does not run: ${args.join(' ')}`);
      },
    } as unknown as IGitRunner;
    const heads: MarketplaceHeadSource = { headFor: async () => ({ namespace: 'u-user-x', sha: SHA }) };
    const service = new MarketplaceDeliveryService(heads, runner, '/stub/marketplace.git');
    await service.content(USER, { commit: SHA, path: 'plugins/gtm' });
    const listingArgs = seen.find((a) => a[0] === 'ls-tree')!;
    // The folder rides as one literal pathspec, behind the `--` separator
    // that keeps an option-looking name from reading as a flag.
    expect(listingArgs.slice(-1)).toEqual([':(literal)plugins/gtm']);
  });

  it('refuses a folder past the file bound, from the listing, before any blob is read', async () => {
    const files = new Map<string, Buffer>();
    const records: Buffer[] = [];
    for (let i = 0; i <= MARKETPLACE_CONTENT_MAX_FILES; i++) {
      const oid = hexOid(i);
      files.set(oid, Buffer.from('x'));
      records.push(listingRecord(oid, 1, `plugins/gtm/f${i}.txt`));
    }
    const reads = { blobs: 0 };
    const err = await refusalOf(
      serviceFor(files, Buffer.concat(records), indexBytes(), reads).content(USER, { commit: SHA, path: 'plugins/gtm' }),
    );
    expect(err.status).toBe(500);
    expect(err.message).toMatch(new RegExp(`${MARKETPLACE_CONTENT_MAX_FILES}-file bound`));
    // The refusal was settled from the listing alone: no blob was read.
    expect(reads.blobs).toBe(0);
  });

  it('refuses a folder past the decoded-bytes bound, from the listing, before any blob is read', async () => {
    // One blob at the whole content bound, one byte more in a second file:
    // the listing alone settles the refusal.
    const files = new Map([
      ['b'.repeat(40), Buffer.alloc(MARKETPLACE_CONTENT_MAX_DECODED_BYTES, 120)],
      ['c'.repeat(40), Buffer.from('x')],
    ]);
    const listing = Buffer.concat([
      listingRecord('b'.repeat(40), MARKETPLACE_CONTENT_MAX_DECODED_BYTES, 'plugins/gtm/big.bin'),
      listingRecord('c'.repeat(40), 1, 'plugins/gtm/tail.txt'),
    ]);
    const reads = { blobs: 0 };
    const err = await refusalOf(
      serviceFor(files, listing, indexBytes(), reads).content(USER, { commit: SHA, path: 'plugins/gtm' }),
    );
    expect(err.status).toBe(500);
    expect(err.message).toMatch(new RegExp(`${MARKETPLACE_CONTENT_MAX_DECODED_BYTES}-byte content bound`));
    // The refusal was settled from the listing alone: no blob was read.
    expect(reads.blobs).toBe(0);
  });

  it('refuses an index file past its byte bound, before parsing it', async () => {
    const files = new Map([['b'.repeat(40), Buffer.from('hi')]]);
    const listing = listingRecord('b'.repeat(40), 2, 'plugins/gtm/a.txt');
    // Valid JSON of the v1 shape, one byte of name padding past the bound:
    // only the size refuses it.
    const err = await refusalOf(
      serviceFor(files, listing, indexBytes(MARKETPLACE_INDEX_MAX_BYTES)).content(USER, {
        commit: SHA,
        path: 'plugins/gtm',
      }),
    );
    expect(err.status).toBe(500);
    expect(err.message).toMatch(new RegExp(`${MARKETPLACE_INDEX_MAX_BYTES}-byte bound`));
  });

  it('refuses an index whose skill fields or extras entries are not the contract types', async () => {
    // A malformed index is refused, not served: a client that verifies folder
    // digests would reject good content against a shape-broken entry.
    const files = new Map([['b'.repeat(40), Buffer.from('hi')]]);
    const listing = listingRecord('b'.repeat(40), 2, 'plugins/gtm/a.txt');
    const bad = (plugins: unknown[]): Buffer =>
      Buffer.from(JSON.stringify({ version: 1, name: 'acme', plugins }), 'utf-8');
    const skill = { name: 'deploy', description: 'Ship it.', digest: `sha256:${'0'.repeat(64)}` };
    const cases: Array<[string, unknown[]]> = [
      ['skill description not a string', [{ ...pluginEntry, skills: [{ ...skill, description: 5 }] }]],
      ['skill digest not a string', [{ ...pluginEntry, skills: [{ ...skill, digest: 7 }] }]],
      ['skill missing digest', [{ ...pluginEntry, skills: [{ name: 'deploy', description: 'Ship it.' }] }]],
      ['extras entry not a string', [{ ...pluginEntry, extras: ['commands', 3] }]],
    ];
    for (const [label, plugins] of cases) {
      const err = await refusalOf(
        serviceFor(files, listing, bad(plugins)).content(USER, { commit: SHA, path: 'plugins/gtm' }),
      );
      expect(err.status, label).toBe(500);
      expect(err.message, label).toMatch(/v1 shape/);
    }
  });

  it('refuses a truncated listing: an unterminated record would silently hide files', async () => {
    // git terminates every `ls-tree -z` record with NUL. If the listing ever
    // ends without one, a record was truncated or corrupted, and parsing it
    // as-is would serve the folder with files missing.
    const files = new Map([
      ['b'.repeat(40), Buffer.from('hi')],
      ['c'.repeat(40), Buffer.from('yo')],
    ]);
    const listing = Buffer.concat([
      listingRecord('b'.repeat(40), 2, 'plugins/gtm/a.txt'),
      listingRecord('c'.repeat(40), 2, 'plugins/gtm/b.txt'),
    ]).subarray(0, -1); // drop the final NUL: the last record is now unterminated
    const err = await refusalOf(
      serviceFor(files, listing, indexBytes()).content(USER, { commit: SHA, path: 'plugins/gtm' }),
    );
    expect(err.status).toBe(500);
    expect(err.message).toMatch(/truncated|unterminated|record/i);
  });
});
