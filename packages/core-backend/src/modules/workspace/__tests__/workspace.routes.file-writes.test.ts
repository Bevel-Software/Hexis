import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { PathTraversalError } from '../../../shared/domain-errors.js';
import { EntryExistsError } from '../workspace.service.js';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import type { IAccessControl } from '../../access/index.js';
import type { ICreatorAccess } from '../../access-model/index.js';
import type { IAdminAccessService } from '../../admin/index.js';
import type { VersionControlEventBus } from '../../version-control/index.js';
import type { AuthService } from '../../auth/index.js';
import { createWorkspaceRoutes } from '../workspace.routes.js';
import type { SkillSaveCheck } from '../workspace.tools.js';
import type { WorkspaceService } from '../workspace.service.js';

/**
 * Contract test for the two file routes an editor that composes a save from a
 * snapshot depends on:
 *
 *   - `PUT /file` carries `ifMatch` through as the service's conditional
 *     write, inside the per-path lock, so a stale save is refused rather than
 *     landing on top of someone else's.
 *   - `GET /file` answers 404 for a MISSING file only. Every other read
 *     failure keeps its own status, because a caller that opens an empty
 *     editor on 404 would otherwise do so over content it could not read.
 */

const USER_ID = 'user-1';
const USER = { id: USER_ID, email: 'alice@example.com', name: 'Alice' };
const WS = 'target-company-state';
const KB = 'knowledge-base';
const FILE = `${KB}/mcp-description.md`;

interface Harness {
  server: Server;
  baseUrl: string;
  writeFileMock: ReturnType<typeof vi.fn>;
  readFileMock: ReturnType<typeof vi.fn>;
  moveEntryMock: ReturnType<typeof vi.fn>;
  assertContentMatchesMock: ReturnType<typeof vi.fn>;
  planForCreate: ReturnType<typeof vi.fn>;
  seedWrites: string[];
  lockedPaths: string[];
  /** Paths released with a discard (reset to HEAD) after a failed op. */
  discardedPaths: string[];
  /** Paths released leaving disk and queue alone after a failed op. */
  untouchedPaths: string[];
  /** The paths turns were taken on, so the third coordinator is checked too. */
  turnPaths: string[];
  /** Per save, every file whose turn it took in its one step. */
  turnsTaken: string[][];
  /** What happened, in order, so the critical section can be asserted. */
  order: string[];
}

async function makeHarness(opts: { canRead?: boolean; skillSaveCheck?: SkillSaveCheck } = {}): Promise<Harness> {
  const lockedPaths: string[] = [];
  const discardedPaths: string[] = [];
  const untouchedPaths: string[] = [];
  const seedWrites: string[] = [];
  const order: string[] = [];
  const readFileMock = vi.fn(async () => 'CONTENT');
  const writeFileMock = vi.fn(async (_id: string, p: string) => {
    if (p.endsWith('/access.md')) {
      seedWrites.push(p);
      order.push('seed');
      return;
    }
    order.push('write');
  });
  // Stands in for the real precondition check: same 409, same "an absent file
  // reads as empty" rule, so the route's ordering is what this exercises.
  const assertContentMatchesMock = vi.fn(async (_id: string, p: string, expected: string) => {
    order.push('precondition');
    let current = '';
    try {
      current = (await readFileMock()) as unknown as string;
    } catch {
      current = '';
    }
    if (current === expected) return;
    const stale: Error & { status?: number } = new Error(`"${p}" changed since you opened it.`);
    stale.status = 409;
    throw stale;
  });
  const turnPaths: string[] = [];
  const withPathTurnMock = vi.fn(async (_id: string, p: string, op: () => Promise<unknown>) => {
    turnPaths.push(p);
    order.push('turn:enter');
    try {
      return await op();
    } finally {
      order.push('turn:exit');
    }
  });
  // Every file whose turn one save took, in the one step it took them.
  const turnsTaken: string[][] = [];
  const withPathTurnsMock = vi.fn(async (id: string, paths: readonly string[], op: () => Promise<unknown>) => {
    turnsTaken.push([...paths]);
    return withPathTurnMock(id, paths[0]!, op);
  });
  const moveEntryMock = vi.fn(async () => undefined);
  const workspaceService = {
    readFile: readFileMock,
    writeFile: writeFileMock,
    assertContentMatches: assertContentMatchesMock,
    withPathTurn: withPathTurnMock,
    withPathTurns: withPathTurnsMock,
    moveEntry: moveEntryMock,
  } as unknown as WorkspaceService;

  const planForCreate = vi.fn(async () => {
    order.push('plan');
    return null;
  });
  const stubCreatorAccess = {
    planForCreate,
    noteAccessFileWritten: () => {},
  } as unknown as ICreatorAccess;

  const versionControlService = {
    getLock: vi.fn(async () => null),
    acquireLock: vi.fn(async (_w: string, _b: string, p: string) => {
      lockedPaths.push(p);
      return { acquired: true, lock: { holderUserId: USER_ID, holderName: 'Alice' } };
    }),
    releaseLock: vi.fn(async () => null),
    releaseLockNoCommit: vi.fn(async (_w: string, _b: string, p: string) => {
      discardedPaths.push(p);
    }),
    releaseLockUntouched: vi.fn(async (_w: string, _b: string, p: string) => {
      untouchedPaths.push(p);
    }),
  } as unknown as IVersionControlService;

  const authService = { getUserById: vi.fn(async () => USER) } as unknown as AuthService;
  const readable = opts.canRead !== false;
  const accessControl = {
    canRead: vi.fn(async () => readable),
    canReadBatch: vi.fn(
      async (_w: string, _e: string, paths: string[]) => new Map(paths.map((p) => [p, readable])),
    ),
  } as unknown as IAccessControl;

  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    (req as unknown as { userId: string }).userId = USER_ID;
    next();
  });
  app.use(
    '/api',
    createWorkspaceRoutes(
      workspaceService,
      authService,
      versionControlService,
      { emit: vi.fn() } as unknown as VersionControlEventBus,
      accessControl,
      testKbContext({ kbDirName: KB }),
      stubCreatorAccess,
      { isAdmin: async () => true } as unknown as IAdminAccessService,
      realDisk(),
      opts.skillSaveCheck,
    ),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    writeFileMock,
    readFileMock,
    moveEntryMock,
    assertContentMatchesMock,
    planForCreate,
    seedWrites,
    lockedPaths,
    discardedPaths,
    untouchedPaths,
    turnPaths,
    turnsTaken,
    order,
  };
}

function close(s: Server): Promise<void> {
  return new Promise((resolve, reject) => s.close((e) => (e ? reject(e) : resolve())));
}

function put(h: Harness, body: unknown, file = FILE): Promise<Response> {
  return fetch(`${h.baseUrl}/api/workspace/${WS}/file?path=${encodeURIComponent(file)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function get(h: Harness): Promise<Response> {
  return fetch(`${h.baseUrl}/api/workspace/${WS}/file?path=${encodeURIComponent(FILE)}`);
}

/** An fs error as node throws it: the code is what the route reads. */
function errno(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

describe('PUT /workspace/:id/file — roles.yaml from the editor', () => {
  let h: Harness | null = null;
  afterEach(async () => {
    if (h) await close(h.server);
    h = null;
  });

  it('can still create a role: the agents-never-create-roles rule is not the editor\'s', async () => {
    h = await makeHarness();
    const roles = `${KB}/roles.yaml`;
    const content = 'roles:\n  Admin:\n    - alice@example.com\n  Project Phoenix:\n    - p@example.com\n';

    const res = await put(h, { content }, roles);

    expect(res.status).toBe(200);
    expect(h.writeFileMock).toHaveBeenCalledWith(WS, roles, content, expect.anything());
  });

  it('still refuses an unparseable roles.yaml with the 422', async () => {
    h = await makeHarness();
    const res = await put(h, { content: 'roles: [oops' }, `${KB}/roles.yaml`);
    expect(res.status).toBe(422);
    expect(h.writeFileMock).not.toHaveBeenCalled();
  });
});

describe('PUT /workspace/:id/file — allowed-tools warnings', () => {
  let h: Harness | null = null;
  afterEach(async () => {
    if (h) await close(h.server);
    h = null;
  });

  const warning = { entry: 'hubspot.serch', message: 'not a tool', suggestion: 'hubspot.search' };

  it('writes the skill, then answers with the warnings for the saving user', async () => {
    const checkSave = vi.fn(async () => [warning]);
    h = await makeHarness({ skillSaveCheck: { checkSave, checkSaves: async () => [] } });
    const skill = `${KB}/Plugins/Sales/rfi/SKILL.md`;
    const content = '---\nallowed-tools: Bash hubspot.serch\n---\n';

    const res = await put(h, { content }, skill);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'written', warnings: [warning] });
    // Never a block: the bytes landed before the check was even asked.
    expect(h.writeFileMock).toHaveBeenCalledWith(WS, skill, content, expect.anything());
    expect(checkSave).toHaveBeenCalledWith(USER.email, skill, content);
  });

  it('answers the plain shape when there is nothing to warn about', async () => {
    h = await makeHarness({ skillSaveCheck: { checkSave: async () => [], checkSaves: async () => [] } });
    const res = await put(h, { content: 'Body.' });
    expect(await res.json()).toEqual({ status: 'written' });
  });
});

// The exclusive create a new skill's proposal uses: an existing file on the
// branch is refused with a 409, never replaced.
describe('PUT /workspace/:id/file ifAbsent', () => {
  let h: Harness | null = null;
  afterEach(async () => {
    if (h) await close(h.server);
    h = null;
  });

  it('asks the service for an exclusive create, under the path lock', async () => {
    h = await makeHarness();

    const res = await put(h, { content: 'New.', ifAbsent: true });

    expect(res.status).toBe(200);
    expect(h.writeFileMock).toHaveBeenCalledWith(WS, FILE, 'New.', {
      failIfExists: true,
      expectedContent: undefined,
      author: expect.objectContaining({ email: USER.email }),
    });
    expect(h.lockedPaths).toEqual([FILE]);
  });

  it("sends the write's 409 for an existing file back to the caller", async () => {
    h = await makeHarness();
    const exists: Error & { status?: number } = new Error(`"${FILE}" already exists.`);
    exists.status = 409;
    h.writeFileMock.mockRejectedValue(exists);

    const res = await put(h, { content: 'New.', ifAbsent: true });

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('already exists');
  });
});

describe('PUT /workspace/:id/file — ifMatch', () => {
  let h: Harness | null = null;
  afterEach(async () => {
    if (h) await close(h.server);
    h = null;
  });

  it('passes the precondition to the service, under the path lock', async () => {
    h = await makeHarness();

    // `CONTENT` is what the harness's file holds, so the precondition holds.
    const res = await put(h, { content: 'After.', ifMatch: 'CONTENT' });

    expect(res.status).toBe(200);
    expect(h.writeFileMock).toHaveBeenCalledWith(WS, FILE, 'After.', {
      failIfExists: false,
      expectedContent: 'CONTENT',
      // As the signed-in person: on a draft with no checkout the write is their save.
      author: expect.objectContaining({ email: USER.email }),
    });
    expect(h.lockedPaths).toEqual([FILE]);
    // The plan still runs on a save that is going ahead: once to learn which
    // files the save touches, once inside their turns as the one acted on.
    expect(h.planForCreate).toHaveBeenCalledTimes(2);
  });

  it('leaves the precondition unset when the caller sends none', async () => {
    h = await makeHarness();

    const res = await put(h, { content: 'After.' });

    expect(res.status).toBe(200);
    expect(h.writeFileMock).toHaveBeenCalledWith(WS, FILE, 'After.', {
      failIfExists: false,
      expectedContent: undefined,
      author: expect.objectContaining({ email: USER.email }),
    });
  });

  it("sends the WRITE's own 409 and its reason back to the caller", async () => {
    // `CONTENT` passes the precondition, so the rejection under test is the
    // write's — the compare that happens at the bytes, after the precheck.
    h = await makeHarness();
    const stale: Error & { status?: number } = new Error(`"${FILE}" changed since you opened it.`);
    stale.status = 409;
    h.writeFileMock.mockRejectedValue(stale);

    const res = await put(h, { content: 'After.', ifMatch: 'CONTENT' });

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('changed since you opened it');
    expect(h.writeFileMock).toHaveBeenCalled();
  });

  it('coordinates on one identity: an odd spelling locks and writes the canonical path', async () => {
    // The turn, the lock row and the bytes must be the same file, whichever
    // accepted spelling the caller sent.
    h = await makeHarness();

    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WS}/file?path=${encodeURIComponent(`./${KB}//mcp-description.md`)}`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'After.', ifMatch: 'CONTENT' }),
      },
    );

    expect(res.status).toBe(200);
    // All three coordinators, not two: the turn, the lock row and the bytes.
    expect(h.turnPaths).toEqual([FILE]);
    expect(h.lockedPaths).toEqual([FILE]);
    expect(h.assertContentMatchesMock).toHaveBeenCalledWith(WS, FILE, 'CONTENT');
    expect(h.writeFileMock).toHaveBeenCalledWith(WS, FILE, 'After.', {
      failIfExists: false,
      expectedContent: 'CONTENT',
      // As the signed-in person: on a draft with no checkout the write is their save.
      author: expect.objectContaining({ email: USER.email }),
    });
  });

  it('refuses a repeated ?path as a client error, not a 500', async () => {
    h = await makeHarness();

    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WS}/file?path=${encodeURIComponent(FILE)}&path=other.md`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'After.' }),
      },
    );

    expect(res.status).toBe(400);
    expect(h.writeFileMock).not.toHaveBeenCalled();
  });

  it('refuses the precondition to a caller who may not READ the file', async () => {
    // The answer to a precondition is a fact about content. Write
    // authorisation happens later, at the lock, so without a read gate the
    // 409-versus-403 difference is a content-equality oracle on a file the
    // caller cannot see.
    h = await makeHarness({ canRead: false });

    const res = await put(h, { content: 'After.', ifMatch: 'guess' });

    expect(res.status).toBe(403);
    expect(h.assertContentMatchesMock).not.toHaveBeenCalled();
    expect(h.writeFileMock).not.toHaveBeenCalled();
    expect(h.lockedPaths).toEqual([]);
  });

  it('still lets a caller who may write but not read save WITHOUT a precondition', async () => {
    // The gate is on asking questions, not on writing: this route was never
    // read-gated and must not become so.
    h = await makeHarness({ canRead: false });

    const res = await put(h, { content: 'After.' });

    expect(res.status).toBe(200);
    expect(h.writeFileMock).toHaveBeenCalled();
  });

  it('refuses a non-string precondition instead of dropping it', async () => {
    h = await makeHarness();

    const res = await put(h, { content: 'After.', ifMatch: 42 });

    expect(res.status).toBe(400);
    expect(h.writeFileMock).not.toHaveBeenCalled();
  });

  it('runs the precondition, the plan and the write inside ONE turn for the path', async () => {
    // The decision spans three steps, so nothing may touch the file between
    // the check and the write: a save landing in the middle would leave a
    // committed access grant behind for a write about to be refused.
    h = await makeHarness();
    h.planForCreate.mockImplementation(async () => {
      h!.order.push('plan');
      return { kind: 'seed-access-md', wsRelPath: `${KB}/access.md`, apply: () => 'seed' } as never;
    });

    const res = await put(h, { content: 'After.', ifMatch: 'CONTENT' });

    expect(res.status).toBe(200);
    // The first `plan` is the look that says which files the save touches. It
    // writes nothing; the plan acted on is the one inside the turn.
    expect(h.order).toEqual(['plan', 'turn:enter', 'precondition', 'plan', 'seed', 'write', 'turn:exit']);
    // Both files' turns in ONE step: the grant's file is never asked for
    // while the saved file's turn is held.
    expect(h.turnsTaken).toEqual([[FILE, `${KB}/access.md`]]);
  });

  it('takes the turn of the saved file alone when the save seeds no grant', async () => {
    h = await makeHarness();

    const res = await put(h, { content: 'After.' });

    expect(res.status).toBe(200);
    expect(h.turnsTaken).toEqual([[FILE]]);
  });

  it('goes ahead without a grant when another save started the folder between the look and the turns', async () => {
    // Two people saving into one new folder at once: the second finds the
    // folder there. It holds more turns than it needs, which is harmless.
    h = await makeHarness();
    h.planForCreate
      .mockResolvedValueOnce({ kind: 'seed-access-md', wsRelPath: `${KB}/access.md`, apply: () => 'seed' } as never)
      .mockResolvedValueOnce(null);

    const res = await put(h, { content: 'After.' });

    expect(res.status).toBe(200);
    expect(h.seedWrites).toEqual([]);
    expect(h.writeFileMock).toHaveBeenCalledTimes(1);
  });

  it('refuses, writing nothing, when the grant moved to another file between the look and the turns', async () => {
    // The turn held is for the access.md the look named. A grant that now
    // belongs elsewhere would be written to a file nobody reserved.
    h = await makeHarness();
    h.planForCreate
      .mockResolvedValueOnce({ kind: 'seed-access-md', wsRelPath: `${KB}/access.md`, apply: () => 'seed' } as never)
      .mockResolvedValueOnce({ kind: 'seed-access-md', wsRelPath: `${KB}/Other/access.md`, apply: () => 'seed' } as never);

    const res = await put(h, { content: 'After.' });

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('Save again');
    expect(h.seedWrites).toEqual([]);
    expect(h.writeFileMock).not.toHaveBeenCalled();
  });

  it('checks the precondition BEFORE the creator-access plan, so a refusal seeds no access grant', async () => {
    // The seed commits under its own lock. A precondition that failed after it
    // would leave an authorization grant behind for a save that never landed.
    h = await makeHarness();
    h.planForCreate.mockResolvedValue({
      kind: 'seed-access-md',
      wsRelPath: `${KB}/access.md`,
      apply: () => 'seed',
    } as never);

    const res = await put(h, { content: 'After.', ifMatch: 'Stale.' });

    expect(res.status).toBe(409);
    expect(h.assertContentMatchesMock).toHaveBeenCalledWith(WS, FILE, 'Stale.');
    // Only the look ran (it writes nothing); the plan that is acted on did not.
    expect(h.planForCreate).toHaveBeenCalledTimes(1);
    expect(h.seedWrites).toEqual([]);
    expect(h.writeFileMock).not.toHaveBeenCalled();
    expect(h.lockedPaths).toEqual([]);
  });
});

describe('the mutating verbs share one file identity', () => {
  let h: Harness | null = null;
  afterEach(async () => {
    if (h) await close(h.server);
    h = null;
  });

  it('PATCH locks and moves the canonical paths, whichever spelling was sent', async () => {
    h = await makeHarness();

    const res = await fetch(`${h.baseUrl}/api/workspace/${WS}/file`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oldPath: `./${KB}//old.md`, newPath: `${KB}///new.md` }),
    });

    expect(res.status).toBe(200);
    expect(h.moveEntryMock).toHaveBeenCalledWith(WS, `${KB}/old.md`, `${KB}/new.md`, expect.objectContaining({ email: USER.email }));
    expect(h.lockedPaths.sort()).toEqual([`${KB}/new.md`, `${KB}/old.md`]);
  });

  it('PATCH refuses a move whose two spellings are the same file', async () => {
    h = await makeHarness();

    const res = await fetch(`${h.baseUrl}/api/workspace/${WS}/file`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oldPath: `${KB}/note.md`, newPath: `./${KB}//note.md` }),
    });

    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('must differ');
    expect(h.moveEntryMock).not.toHaveBeenCalled();
    expect(h.lockedPaths).toEqual([]);
  });

  it('PATCH answers a taken destination with 409 and the sentence the sidebar shows', async () => {
    // The refusal is the service's, and it reaches the client whole: the
    // rename box renders `error` verbatim, and a client that switches on the
    // shape has `kind` to switch on.
    h = await makeHarness();
    h.moveEntryMock.mockRejectedValueOnce(new EntryExistsError('file', `${KB}/Sales/Notes.md`));

    const res = await fetch(`${h.baseUrl}/api/workspace/${WS}/file`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oldPath: `${KB}/Sales/Report.docx`, newPath: `${KB}/Sales/Notes.md` }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: 'A file named Notes.md already exists in Sales.',
      kind: 'entry-exists',
      entryKind: 'file',
    });
  });

  /**
   * The refusal must not cost a bystander their file.
   *
   * Two moves racing onto one free name end with the winner's file landed and
   * its commit still queued — commits run out of band in the pending-commits
   * worker — and the loser then holding the very same destination lock, being
   * told the name is taken. A discarding release resets that PATH to HEAD, not
   * "the loser's changes", so it would delete the winner's landed file while
   * reporting the loser's 409. Nothing the refusal does writes, so the lock
   * releases untouched instead: disk and queue exactly as they were.
   */
  it('PATCH releases both locks UNTOUCHED when the destination is taken, discarding nothing', async () => {
    h = await makeHarness();
    h.moveEntryMock.mockRejectedValueOnce(new EntryExistsError('file', `${KB}/Sales/Notes.md`));

    const res = await fetch(`${h.baseUrl}/api/workspace/${WS}/file`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oldPath: `${KB}/Sales/Report.docx`, newPath: `${KB}/Sales/Notes.md` }),
    });

    expect(res.status).toBe(409);
    // The destination is the one that matters — it is where the winner's file
    // is — but the source was not written either, so neither is reset.
    expect(h.discardedPaths).toEqual([]);
    expect(h.untouchedPaths.sort()).toEqual([`${KB}/Sales/Notes.md`, `${KB}/Sales/Report.docx`]);
  });

  it('PATCH still DISCARDS when the move failed for a reason that may have written', async () => {
    // The fail-closed side: an unrecognised failure keeps the reset, so a
    // half-written path cannot be published by the next release on it.
    h = await makeHarness();
    h.moveEntryMock.mockRejectedValueOnce(new Error('EIO: disk fell over mid-rename'));

    const res = await fetch(`${h.baseUrl}/api/workspace/${WS}/file`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oldPath: `${KB}/Sales/Report.docx`, newPath: `${KB}/Sales/Notes.md` }),
    });

    expect(res.status).toBe(500);
    expect(h.untouchedPaths).toEqual([]);
    expect(h.discardedPaths.sort()).toEqual([`${KB}/Sales/Notes.md`, `${KB}/Sales/Report.docx`]);
  });

  it('PATCH refuses a non-string path in the body', async () => {
    h = await makeHarness();

    const res = await fetch(`${h.baseUrl}/api/workspace/${WS}/file`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oldPath: 42, newPath: `${KB}/new.md` }),
    });

    expect(res.status).toBe(400);
    expect(h.moveEntryMock).not.toHaveBeenCalled();
  });
});

describe('GET /workspace/:id/file — read failures', () => {
  let h: Harness | null = null;
  afterEach(async () => {
    if (h) await close(h.server);
    h = null;
  });

  it.each(['ENOENT', 'ENOTDIR', 'EISDIR'])('answers 404 when there is no file to read (%s)', async (code) => {
    h = await makeHarness();
    h.readFileMock.mockRejectedValue(errno(code, 'no such file'));

    const res = await get(h);

    expect(res.status).toBe(404);
  });

  it('answers 500 for a file that exists but cannot be read, without quoting itself', async () => {
    // An errno message carries absolute workspace paths; a bootstrap failure
    // carries git's stderr. The status makes the distinction this route
    // exists to make; the body does not narrate it.
    h = await makeHarness();
    h.readFileMock.mockRejectedValue(errno('EACCES', "permission denied, open '/srv/workspaces/x/secret.md'"));

    const res = await get(h);

    expect(res.status).toBe(500);
    const { error } = (await res.json()) as { error: string };
    expect(error).toBe("Couldn't read the file.");
    expect(error).not.toContain('/srv/workspaces');
  });

  it('keeps a non-errno failure out of the body too', async () => {
    h = await makeHarness();
    h.readFileMock.mockRejectedValue(new Error('Invalid workspace ID "x": fatal: could not read from remote'));

    const res = await get(h);

    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe("Couldn't read the file.");
  });

  it('refuses a repeated ?path on the read route as well', async () => {
    h = await makeHarness();

    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WS}/file?path=${encodeURIComponent(FILE)}&path=other.md`,
    );

    expect(res.status).toBe(400);
    expect(h.readFileMock).not.toHaveBeenCalled();
  });

  it('reads the canonical path, whichever accepted spelling was sent', async () => {
    h = await makeHarness();

    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WS}/file?path=${encodeURIComponent(`./${KB}//mcp-description.md`)}`,
    );

    expect(res.status).toBe(200);
    expect(h.readFileMock).toHaveBeenCalledWith(WS, FILE);
  });

  it('keeps a traversal refusal a 403 — by its TYPE, not by its wording', async () => {
    h = await makeHarness();
    h.readFileMock.mockRejectedValue(new PathTraversalError());

    const res = await get(h);

    expect(res.status).toBe(403);
  });

  it('a read failure that merely SAYS "Path traversal detected" is not one', async () => {
    // The wording used to be the check, so any error carrying it — an
    // upstream tool quoting our own refusal back at us — answered 403 and
    // read as a blocked traversal in the log. Only the type decides now.
    h = await makeHarness();
    h.readFileMock.mockRejectedValue(new Error('Path traversal detected'));

    // 500, the route's contract for a read failure that is neither an absence
    // nor a domain refusal — pinned exactly, so a regression to 404 (or a
    // silent 200) fails here rather than passing a "not 403" check.
    expect((await get(h)).status).toBe(500);
  });
});
