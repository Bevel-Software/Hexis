import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { AuthUser, IVersionControlService } from '@bevel-software/platform-shared';
import {
  isGovernedManifest,
  makePackageJsonPinTransform,
  PackageJsonUnpinnedError,
  pinManifest,
} from '../package-json-pin.js';
import { LockingFilesystem } from '../locking-filesystem.js';
import { NodeFs } from '../node-fs.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { WorkspaceService } from '../../workspace/workspace.service.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';

const KB = 'knowledge-base';
const DIR = `${KB}/skills/personal/personal-1/qa/scripts`;
const MANIFEST = `${DIR}/package.json`;
const LOCK = `${DIR}/package-lock.json`;
const USER: AuthUser = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };

const manifest = (deps: Record<string, string>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ dependencies: deps, ...extra }, null, 2) + '\n';

/** A lockfile v3 that installs each `dep` at `version`. */
const lockV3 = (versions: Record<string, string>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': {},
      ...Object.fromEntries(Object.entries(versions).map(([d, v]) => [`node_modules/${d}`, { version: v }])),
    },
  });

describe('pinManifest', () => {
  it('pins a caret range to the version a v3 lockfile installs', () => {
    const { text, pinned, unpinned } = pinManifest(manifest({ exceljs: '^4.4.0' }), lockV3({ exceljs: '4.4.0' }));
    expect(JSON.parse(text!)).toEqual({ dependencies: { exceljs: '4.4.0' } });
    expect(pinned).toEqual([{ field: 'dependencies', dep: 'exceljs', specifier: '^4.4.0', version: '4.4.0' }]);
    expect(unpinned).toEqual([]);
  });

  it('reads a v1 lockfile too', () => {
    const lock = JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: '1.2.3' } } });
    expect(JSON.parse(pinManifest(manifest({ a: '~1.2.0' }), lock).text!).dependencies.a).toBe('1.2.3');
    const scoped = JSON.stringify({ lockfileVersion: 1, dependencies: { '@scope/pkg': { version: '3.0.0' } } });
    expect(JSON.parse(pinManifest(manifest({ '@scope/pkg': '^3.0.0' }), scoped).text!).dependencies['@scope/pkg']).toBe('3.0.0');
  });

  it('refuses a scoped dependency that a v1 lockfile nests under its scope', () => {
    // An old v1 lockfile can hold the package under its scope's own entry,
    // where the lookup does not reach; refusing is the safe direction.
    const lock = JSON.stringify({ lockfileVersion: 1, dependencies: { '@scope': { pkg: { version: '2.3.4' } } } });
    expect(pinManifest(manifest({ '@scope/pkg': '^2.0.0' }), lock).unpinned).toEqual([
      { field: 'dependencies', dep: '@scope/pkg', specifier: '^2.0.0' },
    ]);
  });

  it.each(['^2.0.0', '~2.0.0', '>=2 <3', '2.x', '2.0.0 - 2.9.0', '^2 || ^3', '^oops'])(
    'refuses %s when the lockfile does not resolve it',
    (specifier) => {
      // Given
      const input = manifest({ a: specifier });
      const lock = lockV3({ a: '1.5.0' });

      // When
      const out = pinManifest(input, lock);

      // Then
      expect(out.text).toBeNull();
      expect(out.pinned).toEqual([]);
      expect(out.unpinned).toEqual([{ field: 'dependencies', dep: 'a', specifier }]);
    },
  );

  it('requires an explicit prerelease range for a prerelease lockfile version', () => {
    // Given
    const lock = lockV3({ a: '2.0.0-beta.1' });

    // When
    const stable = pinManifest(manifest({ a: '^2.0.0' }), lock);
    const prerelease = pinManifest(manifest({ a: '^2.0.0-beta.0' }), lock);

    // Then
    expect(stable.unpinned).toEqual([{ field: 'dependencies', dep: 'a', specifier: '^2.0.0' }]);
    expect(JSON.parse(prerelease.text!).dependencies.a).toBe('2.0.0-beta.1');
  });

  it('pins devDependencies and optionalDependencies, and leaves peerDependencies and exact pins alone', () => {
    const text = JSON.stringify({
      dependencies: { exact: '1.0.0' },
      devDependencies: { dev: '^2.0.0' },
      optionalDependencies: { opt: '*' },
      peerDependencies: { peer: '>=3' },
    });
    const out = pinManifest(text, lockV3({ dev: '2.1.0', opt: '0.3.0', peer: '3.1.0', exact: '1.0.0' }));
    expect(JSON.parse(out.text!)).toEqual({
      dependencies: { exact: '1.0.0' },
      devDependencies: { dev: '2.1.0' },
      optionalDependencies: { opt: '0.3.0' },
      peerDependencies: { peer: '>=3' },
    });
  });

  it('keeps a minified manifest minified', () => {
    const text = '{"name":"x","dependencies":{"a":"^1.0.0"}}';
    expect(pinManifest(text, lockV3({ a: '1.0.5' })).text).toBe('{"name":"x","dependencies":{"a":"1.0.5"}}');
  });

  it('refuses a dependency whose specifier is not a string', () => {
    const text = JSON.stringify({ dependencies: { a: null, b: 5, c: '1.0.0' } });
    const out = pinManifest(text, lockV3({ a: '1.0.0', c: '1.0.0' }));
    expect(out.text).toBeNull();
    expect(out.pinned).toEqual([]);
    expect(out.unpinned.map((u) => [u.field, u.dep, u.specifier])).toEqual([
      ['dependencies', 'a', 'null'],
      ['dependencies', 'b', '5'],
    ]);
  });

  it('keeps the indentation, the CRLF line endings and the final newline', () => {
    const text = '{\r\n\t"name": "x",\r\n\t"dependencies": {\r\n\t\t"a": "^1.0.0"\r\n\t}\r\n}\r\n';
    expect(pinManifest(text, lockV3({ a: '1.0.5' })).text).toBe(
      '{\r\n\t"name": "x",\r\n\t"dependencies": {\r\n\t\t"a": "1.0.5"\r\n\t}\r\n}\r\n',
    );
  });

  it('answers no text when nothing needs pinning', () => {
    expect(pinManifest(manifest({ a: '1.0.0' }), null)).toEqual({ text: null, pinned: [], unpinned: [] });
  });

  it('reports a range as unpinned without a lockfile, or when the lockfile does not install it', () => {
    expect(pinManifest(manifest({ a: '^1.0.0' }), null).unpinned).toEqual([
      { field: 'dependencies', dep: 'a', specifier: '^1.0.0' },
    ]);
    expect(pinManifest(manifest({ a: '^1.0.0' }), lockV3({ b: '1.0.0' })).unpinned.map((u) => u.dep)).toEqual(['a']);
  });

  it('never rewrites a source specifier, even when the lockfile has a version for it', () => {
    const specs = { f: 'file:../f', g: 'git+https://example.com/g.git', n: 'npm:other@1.2.3', u: 'user/repo' };
    const out = pinManifest(manifest(specs), lockV3({ f: '1.0.0', g: '1.0.0', n: '1.2.3', u: '1.0.0' }));
    expect(out.text).toBeNull();
    expect(out.unpinned.map((u) => u.dep)).toEqual(['f', 'g', 'n', 'u']);
  });

  it('does not take a lockfile version that is not exact', () => {
    expect(pinManifest(manifest({ a: '^1.0.0' }), lockV3({ a: '^1.0.0' })).unpinned.map((u) => u.dep)).toEqual(['a']);
  });

  it('leaves a manifest that is not a JSON object alone', () => {
    expect(pinManifest('{ not json', null)).toEqual({ text: null, pinned: [], unpinned: [] });
    expect(pinManifest('[]', null)).toEqual({ text: null, pinned: [], unpinned: [] });
  });
});

describe('isGovernedManifest', () => {
  it('governs a hand-written package.json and nothing under node_modules or dist', () => {
    expect(isGovernedManifest(MANIFEST)).toBe(true);
    expect(isGovernedManifest(`${DIR}/package-lock.json`)).toBe(false);
    expect(isGovernedManifest(`${DIR}/node_modules/a/package.json`)).toBe(false);
    expect(isGovernedManifest(`${KB}/tool/dist/package.json`)).toBe(false);
  });
});

describe('makePackageJsonPinTransform', () => {
  const transform = makePackageJsonPinTransform();
  const nothingOnDisk = async () => null;

  it('takes the lockfile from the same batch before the one on disk', async () => {
    const readCurrent = vi.fn(async () => Buffer.from(lockV3({ a: '1.0.0' })));
    const out = await transform(
      [
        { path: MANIFEST, content: manifest({ a: '^1.0.0' }) },
        { path: LOCK, content: Buffer.from(lockV3({ a: '1.9.0' })) },
      ],
      readCurrent,
    );
    expect(JSON.parse(String(out[0]!.content)).dependencies.a).toBe('1.9.0');
    expect(readCurrent).not.toHaveBeenCalled();
  });

  it('reads the lockfile on disk when the batch has none', async () => {
    const readCurrent = vi.fn(async () => Buffer.from(lockV3({ a: '1.0.0' })));
    const out = await transform([{ path: MANIFEST, content: manifest({ a: '^1.0.0' }) }], readCurrent);
    expect(readCurrent).toHaveBeenCalledWith(LOCK);
    expect(JSON.parse(String(out[0]!.content)).dependencies.a).toBe('1.0.0');
  });

  it('returns every write it does not change as the same object', async () => {
    const other = { path: `${KB}/Notes/a.md`, content: 'x' };
    const pinned = { path: MANIFEST, content: manifest({ a: '1.0.0' }) };
    const out = await transform([other, pinned], nothingOnDisk);
    expect(out[0]).toBe(other);
    expect(out[1]).toBe(pinned);
  });

  it('keeps byte content byte content when it pins it', async () => {
    const out = await transform([{ path: MANIFEST, content: Buffer.from(manifest({ a: '^1.0.0' })) }], async () =>
      Buffer.from(lockV3({ a: '1.0.0' })),
    );
    expect(Buffer.isBuffer(out[0]!.content)).toBe(true);
    expect(JSON.parse(String(out[0]!.content)).dependencies.a).toBe('1.0.0');
  });

  it('refuses a range no lockfile resolves with 422 package-json-unpinned', async () => {
    const err = await transform([{ path: MANIFEST, content: manifest({ a: '^1.0.0' }) }], nothingOnDisk).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PackageJsonUnpinnedError);
    expect((err as PackageJsonUnpinnedError).status).toBe(422);
    expect((err as PackageJsonUnpinnedError).payload).toEqual({
      kind: 'package-json-unpinned',
      path: MANIFEST,
      unpinned: [{ field: 'dependencies', dep: 'a', specifier: '^1.0.0' }],
    });
  });
});

function makeVersionControl(): IVersionControlService {
  const acquireLock = vi.fn().mockResolvedValue({
    acquired: true,
    lock: {
      branch: 'feat',
      path: MANIFEST,
      holderUserId: 'user-1',
      holderName: 'Alice',
      acquiredAt: '',
      lastHeartbeatAt: '',
      expiresAt: '',
    },
  });
  return {
    acquireLock,
    releaseLock: vi.fn().mockResolvedValue(null),
    releaseLockNoCommit: vi.fn().mockResolvedValue(undefined),
    releaseLockUntouched: vi.fn().mockResolvedValue(undefined),
    heartbeatLock: vi.fn(async (_w: string, _b: string, p: string) => {
      const calls = acquireLock.mock.calls;
      for (let i = calls.length - 1; i >= 0; i--) {
        if (calls[i]![2] === p) return ((await acquireLock.mock.results[i]!.value) as { lock?: unknown }).lock ?? {};
      }
      return {};
    }),
    getLock: vi.fn(),
    commitFileWhileLocked: vi.fn(),
    commitChanges: vi.fn().mockResolvedValue({}),
  } as unknown as IVersionControlService;
}

describe('LockingFilesystem with the pin transform', () => {
  let root: string;
  let versionControl: IVersionControlService;
  let layer: LockingFilesystem;
  const read = (p: string) => fs.readFile(path.join(root, p), 'utf-8');

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'package-json-pin-'));
    await fs.mkdir(path.join(root, DIR), { recursive: true });
    versionControl = makeVersionControl();
    layer = new LockingFilesystem(
      { basePath: root, contained: true },
      {
        versionControl,
        workspaceId: 'ws-feat',
        branch: 'feat',
        user: USER,
        kbDirName: KB,
        transformWrites: makePackageJsonPinTransform(),
      },
    );
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('writeFile lands a range pinned from the lockfile on disk', async () => {
    await fs.writeFile(path.join(root, LOCK), lockV3({ exceljs: '4.4.0' }));
    await layer.writeFile(MANIFEST, manifest({ exceljs: '^4.4.0' }));
    expect(JSON.parse(await read(MANIFEST)).dependencies.exceljs).toBe('4.4.0');
  });

  it('writeFile re-pins under the lock when the lockfile changed since the first pass', async () => {
    await fs.writeFile(path.join(root, LOCK), lockV3({ exceljs: '4.4.0' }));
    (versionControl.acquireLock as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      // A lockfile save that lands while this write waits for its lock.
      await fs.writeFile(path.join(root, LOCK), lockV3({ exceljs: '5.0.0' }));
      return { acquired: true, lock: { holderUserId: USER.id, holderName: USER.name, acquiredAt: '', expiresAt: '' } };
    });
    await layer.writeFile(MANIFEST, manifest({ exceljs: '^4.4.0' }));
    expect(JSON.parse(await read(MANIFEST)).dependencies.exceljs).toBe('5.0.0');
  });

  it('writeFiles re-pins a manifest whose same-batch lockfile lost its lock', async () => {
    // The lockfile on the branch says 4.4.0; the upload carries 4.9.0, whose
    // lock another writer holds. The batch drops the lockfile and keeps the
    // rest, so the manifest must be pinned from what will actually be there.
    await fs.writeFile(path.join(root, LOCK), lockV3({ exceljs: '4.4.0' }));
    (versionControl.acquireLock as ReturnType<typeof vi.fn>).mockImplementation(async (_w: string, _b: string, p: string) => {
      if (p === LOCK) throw new Error('lock store refused this path');
      return { acquired: true, lock: { holderUserId: USER.id, holderName: USER.name, acquiredAt: '', expiresAt: '' } };
    });
    await layer.writeFiles(
      [
        { path: MANIFEST, content: Buffer.from(manifest({ exceljs: '^4.4.0' })) },
        { path: LOCK, content: Buffer.from(lockV3({ exceljs: '4.9.0' })) },
      ],
      'Upload 2 files',
      [],
      undefined,
      () => {},
    );
    expect(JSON.parse(await read(MANIFEST)).dependencies.exceljs).toBe('4.4.0');
  });

  it('writeFiles refuses a manifest whose same-batch lockfile lost its lock and no lockfile resolves the range', async () => {
    (versionControl.acquireLock as ReturnType<typeof vi.fn>).mockImplementation(async (_w: string, _b: string, p: string) => {
      if (p === LOCK) throw new Error('lock store refused this path');
      return { acquired: true, lock: { holderUserId: USER.id, holderName: USER.name, acquiredAt: '', expiresAt: '' } };
    });
    await expect(
      layer.writeFiles(
        [
          { path: MANIFEST, content: Buffer.from(manifest({ exceljs: '^4.4.0' })) },
          { path: LOCK, content: Buffer.from(lockV3({ exceljs: '4.9.0' })) },
        ],
        'Upload 2 files',
        [],
        undefined,
        () => {},
      ),
    ).rejects.toBeInstanceOf(PackageJsonUnpinnedError);
    await expect(fs.access(path.join(root, MANIFEST))).rejects.toThrow();
  });

  it('writeFiles pins a manifest from the lockfile uploaded beside it, in one batch', async () => {
    await layer.writeFiles(
      [
        { path: MANIFEST, content: Buffer.from(manifest({ exceljs: '^4.4.0' })) },
        { path: LOCK, content: Buffer.from(lockV3({ exceljs: '4.4.0' })) },
      ],
      'Upload 2 files',
    );
    expect(JSON.parse(await read(MANIFEST)).dependencies.exceljs).toBe('4.4.0');
  });

  it('writeFiles refuses the whole batch before any lock when a range cannot be pinned', async () => {
    await expect(
      layer.writeFiles(
        [
          { path: `${DIR}/run.js`, content: 'x' },
          { path: MANIFEST, content: manifest({ exceljs: '^4.4.0' }) },
        ],
        'Upload 2 files',
      ),
    ).rejects.toBeInstanceOf(PackageJsonUnpinnedError);
    expect(versionControl.acquireLock).not.toHaveBeenCalled();
    await expect(fs.access(path.join(root, DIR, 'run.js'))).rejects.toThrow();
  });

  it('rewriteFile pins what the edit produces', async () => {
    await fs.writeFile(path.join(root, LOCK), lockV3({ a: '2.0.1' }));
    await fs.writeFile(path.join(root, MANIFEST), manifest({}));
    await layer.rewriteFile(MANIFEST, () => manifest({ a: '^2.0.0' }));
    expect(JSON.parse(await read(MANIFEST)).dependencies.a).toBe('2.0.1');
  });

  // Copies, moves and appends are not whole-file writes: the transform does
  // not run on them, so their bytes land as they are.
  it('copyFile lands the copy with its range, not pinned', async () => {
    await fs.writeFile(path.join(root, MANIFEST), manifest({ exceljs: '^4.4.0' }));
    await fs.mkdir(path.join(root, DIR, 'copy'), { recursive: true });
    await fs.writeFile(path.join(root, DIR, 'copy', 'package-lock.json'), lockV3({ exceljs: '4.4.0' }));
    await layer.copyFile(MANIFEST, `${DIR}/copy/package.json`);
    expect(JSON.parse(await read(`${DIR}/copy/package.json`)).dependencies.exceljs).toBe('^4.4.0');
  });

  it('moveFile lands the moved manifest with its range, not pinned', async () => {
    await fs.writeFile(path.join(root, MANIFEST), manifest({ exceljs: '^4.4.0' }));
    await fs.mkdir(path.join(root, DIR, 'moved'), { recursive: true });
    await fs.writeFile(path.join(root, DIR, 'moved', 'package-lock.json'), lockV3({ exceljs: '4.4.0' }));
    await layer.moveFile(MANIFEST, `${DIR}/moved/package.json`);
    expect(JSON.parse(await read(`${DIR}/moved/package.json`)).dependencies.exceljs).toBe('^4.4.0');
  });

  it('appendFile keeps the range the manifest holds', async () => {
    // No final newline, so the appended bytes leave a whole JSON document: if
    // the transform ran here, it would pin and the range would not survive.
    await fs.writeFile(path.join(root, MANIFEST), JSON.stringify({ dependencies: { exceljs: '^4.4.0' } }, null, 2));
    await fs.writeFile(path.join(root, LOCK), lockV3({ exceljs: '4.4.0' }));
    await layer.appendFile(MANIFEST, '\n');
    const text = await read(MANIFEST);
    expect(text).toContain('"exceljs": "^4.4.0"');
    expect(JSON.parse(text)).toEqual({ dependencies: { exceljs: '^4.4.0' } });
  });
});

describe('WorkspaceService with the pin transform', () => {
  let root: string;
  let service: WorkspaceService;
  const workspaceId = workspaceIdForBranch('feature-pin');
  const read = (p: string) => fs.readFile(path.join(root, workspaceId, p), 'utf-8');

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'package-json-pin-ws-'));
    // The inner `.git` lets the service accept the workspace without cloning.
    await fs.mkdir(path.join(root, workspaceId, KB, '.git'), { recursive: true });
    await fs.mkdir(path.join(root, workspaceId, DIR), { recursive: true });
    await fs.writeFile(path.join(root, workspaceId, LOCK), lockV3({ a: '1.2.3' }));
    service = newWorkspaceService(root, 'https://example.invalid/kb.git', testKbContext({ kbDirName: KB }), new NodeFs());
    service.setWriteTransform(makePackageJsonPinTransform());
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('writeFile (an editor save) lands the pinned manifest', async () => {
    await service.writeFile(workspaceId, MANIFEST, manifest({ a: '^1.0.0' }));
    expect(JSON.parse(await read(MANIFEST)).dependencies.a).toBe('1.2.3');
  });

  it('writeFileBinary (an upload) lands the pinned manifest', async () => {
    await service.writeFileBinary(workspaceId, MANIFEST, Buffer.from(manifest({ a: '~1.2.0' })));
    expect(JSON.parse(await read(MANIFEST)).dependencies.a).toBe('1.2.3');
  });

  it('refuses an unresolvable range and writes nothing', async () => {
    await expect(service.writeFile(workspaceId, MANIFEST, manifest({ b: '^1.0.0' }))).rejects.toBeInstanceOf(
      PackageJsonUnpinnedError,
    );
    await expect(fs.access(path.join(root, workspaceId, MANIFEST))).rejects.toThrow();
  });

  it('re-pins in the write turn when the lockfile changed since the first pass', async () => {
    const realTransform = service.transformWrite.bind(service);
    let passes = 0;
    vi.spyOn(service, 'transformWrite').mockImplementation(async (id, p, content) => {
      const out = await realTransform(id, p, content);
      // A lockfile save that lands between the first pass and the write turn.
      if (++passes === 1) await fs.writeFile(path.join(root, workspaceId, LOCK), lockV3({ a: '9.9.9' }));
      return out;
    });
    await service.writeFile(workspaceId, MANIFEST, manifest({ a: '^1.0.0' }));
    expect(JSON.parse(await read(MANIFEST)).dependencies.a).toBe('9.9.9');
  });

  it('lands bytes as written without a transform', async () => {
    const plain = newWorkspaceService(root, 'https://example.invalid/kb.git', testKbContext({ kbDirName: KB }), new NodeFs());
    await plain.writeFile(workspaceId, MANIFEST, manifest({ b: '^1.0.0' }));
    expect(JSON.parse(await read(MANIFEST)).dependencies.b).toBe('^1.0.0');
  });
});
