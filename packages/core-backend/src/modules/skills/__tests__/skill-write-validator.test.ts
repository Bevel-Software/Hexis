import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { SkillReadDeniedError, SkillValidationError, SkillWriteGate, skillMoveRefusal } from '../skill-write-validator.js';

const KB = 'knowledge-base';
const gate = new SkillWriteGate(KB, DEFAULT_KB_LAYOUT);

/** The mover/writer's read verdicts under test: allowed, denied, and a failing permission service. */
const allow = async (): Promise<boolean> => true;
const deny = async (): Promise<boolean> => false;
const resolverDown = async (): Promise<boolean> => {
  throw new Error('access service unreachable');
};

const GOOD = '---\nname: my-skill\ndescription: Does one thing well.\n---\nbody\n';
const BAD = `---\nname: my-skill\ndescription: ${'x'.repeat(1025)}\n---\nbody\n`;
const MISNAMED = '---\nname: other-name\ndescription: Fine text.\n---\nbody\n';

/** Read a skill's current SKILL.md, by workspace-relative path. */
const reader = (files: Record<string, string>) => async (wsRelativePath: string): Promise<string | null> =>
  files[wsRelativePath] ?? null;

/** A temp workspace holding `knowledge-base/Skills/...` files, for disk judgments. */
let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-skill-gate-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
});

/** Write files into the workspace, creating parent folders. */
const seed = async (rel: string, content: string): Promise<void> => {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
};

describe('SkillWriteGate : the write validator slot', () => {
  test('accepts a valid SKILL.md under Skills/', async () => {
    const v = gate.writeValidator(root);
    await expect(v(`${KB}/Skills/Sales/my-skill/SKILL.md`, GOOD)).resolves.toBeUndefined();
  });

  test('refuses an invalid SKILL.md with a 422 carrying the diagnostics', async () => {
    const err = await gate
      .writeValidator(root, 'The save')(`${KB}/Skills/Sales/my-skill/SKILL.md`, BAD)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    const refusal = err as SkillValidationError;
    expect(refusal.status).toBe(422);
    expect(refusal.payload).toMatchObject({ kind: 'skill-validation' });
    expect(refusal.diagnostics.map((d) => d.code)).toContain('description.length');
    expect(refusal.message).toContain('The save was blocked');
    expect(refusal.message).toContain('nothing changed');
  });

  test('refuses a name that does not match its folder', async () => {
    const err = await gate
      .writeValidator(root)(`${KB}/Skills/Sales/my-skill/SKILL.md`, MISNAMED)
      .then(() => null, (e: unknown) => e);
    expect((err as SkillValidationError).diagnostics.map((d) => d.code)).toContain('name.directory-mismatch');
  });

  test('refuses bytes that are not UTF-8', async () => {
    const err = await gate
      .writeValidator(root)(`${KB}/Skills/Sales/my-skill/SKILL.md`, new Uint8Array([0x2d, 0xff, 0x0a]))
      .then(() => null, (e: unknown) => e);
    expect((err as SkillValidationError).diagnostics[0]?.code).toBe('frontmatter.utf8');
  });

  test('decode failures name the blocked operation, not a hardcoded save', async () => {
    const bytes = new Uint8Array([0x2d, 0xff, 0x0a]);
    const uploadErr = (await gate
      .writeValidator(root, 'The upload')(`${KB}/Skills/Sales/my-skill/SKILL.md`, bytes)
      .then(() => null, (e: unknown) => e)) as SkillValidationError;
    expect(uploadErr.message).toContain('The upload was blocked');
    // The same threading for a resource write whose DISK skill is not UTF-8.
    // Actual non-UTF-8 bytes on disk (a JS string would encode as UTF-8).
    await fs.mkdir(path.join(root, KB, 'Skills/Sales/my-skill'), { recursive: true });
    await fs.writeFile(path.join(root, KB, 'Skills/Sales/my-skill/SKILL.md'), Buffer.from([0xff, 0xfe, 0x62]));
    const diskErr = (await gate
      .writeValidator(root, 'The agent write')(`${KB}/Skills/Sales/my-skill/scripts/run.sh`, 'echo hi')
      .then(() => null, (e: unknown) => e)) as SkillValidationError;
    expect(diskErr.diagnostics[0]?.code).toBe('frontmatter.utf8');
    expect(diskErr.message).toContain('The agent write was blocked');
  });

  test('gates nothing outside the skills root', async () => {
    const v = gate.writeValidator(root);
    await expect(v(`${KB}/Plugins/P/my-skill/SKILL.md`, BAD)).resolves.toBeUndefined();
    await expect(v(`${KB}/notes.md`, BAD)).resolves.toBeUndefined();
  });

  test('a resource write is judged by the skill it lands inside', async () => {
    await seed(`${KB}/Skills/Sales/my-skill/SKILL.md`, BAD);
    const v = gate.writeValidator(root);
    const err = await v(`${KB}/Skills/Sales/my-skill/scripts/run.sh`, 'echo hi')
      .then(() => null, (e: unknown) => e);
    // The write would leave an invalid skill in place; the resource itself is
    // fine, the SKILL.md it lives beside is not.
    expect(err).toBeInstanceOf(SkillValidationError);
    expect((err as SkillValidationError).diagnostics.map((d) => d.code)).toContain('description.length');
    // The same write beside a valid skill passes.
    await fs.writeFile(path.join(root, KB, 'Skills/Sales/my-skill/SKILL.md'), GOOD);
    await expect(v(`${KB}/Skills/Sales/my-skill/scripts/run.sh`, 'echo hi')).resolves.toBeUndefined();
  });

  test('a resource write next to no skill at all passes', async () => {
    const v = gate.writeValidator(root);
    await expect(v(`${KB}/Skills/Sales/plain/scripts/run.sh`, 'echo hi')).resolves.toBeUndefined();
  });

  test('an unreadable enclosing skill refuses the write (fail closed)', async () => {
    // A DIRECTORY named SKILL.md: reading it fails with EISDIR : an
    // operational failure, never "no skill here".
    await fs.mkdir(path.join(root, KB, 'Skills/Sales/my-skill/SKILL.md'), { recursive: true });
    const err = await gate
      .writeValidator(root)(`${KB}/Skills/Sales/my-skill/scripts/run.sh`, 'echo hi')
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    // `operational.read-failed`, distinct from input-safety (invalid content).
    expect((err as SkillValidationError).diagnostics[0]?.code).toBe('operational.read-failed');
  });

  test('appliesTo claims every path under Skills/ : SKILL.md and resources', () => {
    const v = gate.writeValidator(root);
    expect(v.appliesTo?.(`${KB}/Skills/Sales/my-skill/SKILL.md`)).toBe(true);
    expect(v.appliesTo?.(`${KB}/Skills/SKILL.md`)).toBe(true);
    expect(v.appliesTo?.(`${KB}/Skills/Sales/my-skill/scripts/run.sh`)).toBe(true);
    expect(v.appliesTo?.(`${KB}/Plugins/P/x/SKILL.md`)).toBe(false);
    expect(v.appliesTo?.('roles.yaml')).toBe(false);
  });
});

describe('SkillWriteGate : the batch candidate tree', () => {
  const writes = (...list: { path: string; content: string }[]) => list;
  const noop = async (): Promise<string> => 'done';

  test('a resource write sees the SKILL.md the SAME batch writes beside it', async () => {
    // Disk holds an invalid skill; the batch replaces it with a valid one. The
    // batch's resource write is judged by the FINAL state, not the stale disk.
    await seed(`${KB}/Skills/Sales/my-skill/SKILL.md`, BAD);
    const v = gate.writeValidator(root);
    const outcome = await v.runBatch?.(
      writes({ path: `${KB}/Skills/Sales/my-skill/SKILL.md`, content: GOOD }),
      [],
      async () => {
        await expect(v(`${KB}/Skills/Sales/my-skill/scripts/run.sh`, 'echo hi')).resolves.toBeUndefined();
        return 'ran';
      },
    );
    expect(outcome).toBe('ran');
    // The batch scope is spent: the same write now judges against the disk.
    await expect(v(`${KB}/Skills/Sales/my-skill/scripts/run.sh`, 'echo hi')).rejects.toBeInstanceOf(
      SkillValidationError,
    );
  });

  test('the whole tree is judged up front, all independent errors refused together', async () => {
    await seed(`${KB}/Skills/Sales/on-disk/SKILL.md`, MISNAMED);
    const err = await gate
      .writeValidator(root)
      .runBatch?.(
        writes(
          { path: `${KB}/Skills/Sales/a/SKILL.md`, content: BAD },
          { path: `${KB}/Skills/Sales/b/SKILL.md`, content: MISNAMED },
          { path: `${KB}/Skills/Sales/on-disk/scripts/run.sh`, content: 'echo hi' },
        ),
        [],
        noop,
      )
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    const codes = new Set((err as SkillValidationError).diagnostics.map((d) => d.code));
    const paths = new Set((err as SkillValidationError).diagnostics.map((d) => d.path));
    expect(codes).toContain('description.length'); // candidate a
    expect(codes).toContain('name.directory-mismatch'); // candidate b AND the disk skill
    expect(paths).toContain('Skills/Sales/a/SKILL.md');
    expect(paths).toContain('Skills/Sales/b/SKILL.md');
    expect(paths).toContain('Skills/Sales/on-disk/SKILL.md'); // judged from the disk, joined in
  });

  test('a skill the batch deletes is not judged', async () => {
    await seed(`${KB}/Skills/Sales/my-skill/SKILL.md`, BAD);
    const v = gate.writeValidator(root);
    await expect(
      v.runBatch?.(writes({ path: `${KB}/Skills/Sales/my-skill/extra.txt`, content: 'x' }), [
        `${KB}/Skills/Sales/my-skill/SKILL.md`,
      ], noop),
    ).resolves.toBe('done');
  });

  test('repeated combined batches on ONE validator factory all pass (no leaked candidates)', async () => {
    // The regression the batch-context bug pinned: a skill write and a
    // resource write TOGETHER, repeated on the same gate. Every operation
    // must judge its own final state : the second and third must not fall
    // back to the stale disk (empty description) nor inherit a prior batch.
    await fs.mkdir(path.join(root, KB, 'Skills/shared/probe'), { recursive: true });
    await fs.writeFile(path.join(root, KB, 'Skills/shared/probe/SKILL.md'), BAD);
    const probeGood = '---\nname: probe\ndescription: Valid fixture.\n---\nbody\n';
    for (let i = 0; i < 3; i++) {
      const v = gate.writeValidator(root);
      await expect(
        v.runBatch?.(
          writes(
            { path: `${KB}/Skills/shared/probe/SKILL.md`, content: probeGood },
            { path: `${KB}/Skills/shared/probe/extra.txt`, content: 'resource' },
          ),
          [],
          async () => {
            await expect(v(`${KB}/Skills/shared/probe/extra.txt`, 'resource')).resolves.toBeUndefined();
            return 'ran';
          },
        ),
      ).resolves.toBe('ran');
    }
    // A later batch WITHOUT the SKILL.md write must not see a leaked
    // candidate: its resource write is judged against the invalid disk.
    const v = gate.writeValidator(root);
    await expect(
      v.runBatch?.(writes({ path: `${KB}/Skills/shared/probe/other.txt`, content: 'resource' }), [], noop),
    ).rejects.toBeInstanceOf(SkillValidationError);
  });

  test('concurrent operations never see each other\'s candidates', async () => {
    // Operation A replaces the invalid skill in folder `a` with a valid one;
    // operation B, running at the same time, writes a resource into `a` too.
    // Each operation runs inside its own batch scope: B does not share A's
    // candidates, so B's write is judged against the disk and refused, while
    // A's own resource write passes. B judges only once A is inside its
    // batch, so a candidate store shared across operations cannot hide here.
    await seed(`${KB}/Skills/Sales/a/SKILL.md`, BAD);
    let markAEntered: (() => void) | undefined;
    const aEntered = new Promise<void>((resolve) => {
      markAEntered = resolve;
    });
    const runA = (async () => {
      const v = gate.writeValidator(root);
      await v.runBatch?.(
        writes({ path: `${KB}/Skills/Sales/a/SKILL.md`, content: '---\nname: a\ndescription: Does one thing well.\n---\nbody\n' }),
        [],
        async () => {
          markAEntered?.();
          await expect(v(`${KB}/Skills/Sales/a/scripts/a.sh`, 'echo a')).resolves.toBeUndefined();
          return 'a';
        },
      );
    })();
    const runB = (async () => {
      await aEntered;
      const v = gate.writeValidator(root);
      await expect(v(`${KB}/Skills/Sales/a/scripts/b.sh`, 'echo b')).rejects.toBeInstanceOf(
        SkillValidationError,
      );
    })();
    await Promise.all([runA, runB]);
  });

  test('a candidate that cannot be decoded joins the aggregate instead of crashing it', async () => {
    const err = await gate
      .writeValidator(root)
      .runBatch?.(
        writes(
          { path: `${KB}/Skills/Sales/a/SKILL.md`, content: new Uint8Array([0x2d, 0xff, 0x0a]) },
          { path: `${KB}/Skills/Sales/b/SKILL.md`, content: BAD },
        ),
        [],
        noop,
      )
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    const codes = (err as SkillValidationError).diagnostics.map((d) => d.code);
    expect(codes).toContain('frontmatter.utf8');
    expect(codes).toContain('description.length');
  });
});

describe('SkillWriteGate : the move gate', () => {
  test('refuses a move that lands a SKILL.md under a folder its name does not match', async () => {
    const folder = path.join(root, KB, 'Skills/Sales/my-skill');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'SKILL.md'), GOOD);
    const err = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/my-skill`, `${KB}/Skills/Sales/proposals`)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    expect((err as SkillValidationError).diagnostics[0]?.code).toBe('name.directory-mismatch');
    expect((err as SkillValidationError).message).toContain('The move was blocked');
  });

  test('allows a move whose every carried SKILL.md matches its new folder name', async () => {
    const folder = path.join(root, KB, 'Skills/Sales/other-name');
    await fs.mkdir(folder, { recursive: true });
    // Declared `proposals`: judged under its NEW parent, which matches : the
    // OLD folder's name is irrelevant to the move verdict.
    await fs.writeFile(path.join(folder, 'SKILL.md'), '---\nname: proposals\ndescription: Fine text.\n---\nbody\n');
    await expect(
      gate.assertMoveAllowed(root, `${KB}/Skills/Sales/other-name`, `${KB}/Skills/Sales/proposals`),
    ).resolves.toBeUndefined();
  });

  test('judges every SKILL.md a folder move carries, by its own new parent', async () => {
    const base = path.join(root, KB, 'Skills/Sales/other-name');
    await fs.mkdir(path.join(base, 'nested'), { recursive: true });
    await fs.writeFile(path.join(base, 'SKILL.md'), MISNAMED);
    // The nested skill is VALID for its own folder: only the outer one can
    // fail, so the first diagnostic cannot depend on directory order.
    await fs.writeFile(path.join(base, 'nested', 'SKILL.md'), '---\nname: nested\ndescription: Fine text.\n---\nbody\n');
    const err = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/other-name`, `${KB}/Skills/Sales/proposals`)
      .then(() => null, (e: unknown) => e);
    // The nested skill (`name: nested`) now sits in `proposals/nested`, which
    // matches; the outer one does not. Paths are KB-relative, like the catalog's.
    expect((err as SkillValidationError | null)?.diagnostics[0]?.path).toBe('Skills/Sales/proposals/SKILL.md');
  });

  test('judges a SKILL.md the move carries as a FILE, not only folder moves', async () => {
    // Moving the SKILL.md file itself under a folder its `name` does not
    // match is refused like the folder move is.
    const folder = path.join(root, KB, 'Skills/Sales/my-skill');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'SKILL.md'), MISNAMED);
    const err = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/my-skill/SKILL.md`, `${KB}/Skills/Sales/proposals/SKILL.md`)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    expect((err as SkillValidationError).diagnostics[0]?.code).toBe('name.directory-mismatch');
    // A file move whose destination matches passes.
    await fs.writeFile(path.join(folder, 'SKILL.md'), '---\nname: proposals\ndescription: Fine text.\n---\nbody\n');
    await expect(
      gate.assertMoveAllowed(root, `${KB}/Skills/Sales/my-skill/SKILL.md`, `${KB}/Skills/Sales/proposals/SKILL.md`),
    ).resolves.toBeUndefined();
  });

  test('a move whose carried skill cannot be read stays generic for a denied caller', async () => {
    // A directory named SKILL.md cannot be read: with the read verdict asked
    // first, a denied caller gets the generic 403, never the path.
    await fs.mkdir(path.join(root, KB, 'Skills/Sales/hidden/SKILL.md'), { recursive: true });
    const denied = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/hidden`, `${KB}/Skills/Sales/renamed`, deny)
      .then(() => null, (e: unknown) => e);
    expect(denied).toBeInstanceOf(SkillReadDeniedError);
    expect(JSON.stringify((denied as SkillReadDeniedError).payload)).not.toContain('operational.read-failed');
  });

  test('gates nothing outside the skills root', async () => {
    await expect(gate.assertMoveAllowed(root, 'notes', 'archive/notes')).resolves.toBeUndefined();
  });

  test('an unreadable carried skill refuses the move (fail closed)', async () => {
    await fs.mkdir(path.join(root, KB, 'Skills/Sales/my-skill/SKILL.md'), { recursive: true });
    const err = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/my-skill`, `${KB}/Skills/Sales/proposals`)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    // A directory named SKILL.md cannot be read: an operational refusal.
    expect((err as SkillValidationError).diagnostics[0]?.code).toBe('operational.read-failed');
  });

  test('a mover denied read on a carried skill gets the generic 403, not its diagnostics', async () => {
    // The carried skill is INVALID: a leak would name its faults (and path).
    await seed(`${KB}/Skills/Sales/hidden/SKILL.md`, BAD);
    const err = await gate
      .assertMoveAllowed(
        root,
        `${KB}/Skills/Sales/hidden`,
        `${KB}/Skills/Sales/renamed`,
        deny,
      )
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillReadDeniedError);
    expect((err as SkillReadDeniedError).status).toBe(403);
    expect((err as SkillReadDeniedError).message).toContain('cannot be read by you');
    expect(JSON.stringify((err as SkillReadDeniedError).payload)).not.toContain('skillValidation');
    expect(JSON.stringify((err as SkillReadDeniedError).payload)).not.toContain('1025');
  });

  test('a mover with read keeps the real repair diagnostics for the carried skill', async () => {
    await seed(`${KB}/Skills/Sales/hidden/SKILL.md`, BAD);
    const err = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/hidden`, `${KB}/Skills/Sales/renamed`, allow)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    expect((err as SkillValidationError).diagnostics.map((d) => d.code)).toContain('description.length');
  });

  test('a failing permission service refuses the move generically', async () => {
    await seed(`${KB}/Skills/Sales/hidden/SKILL.md`, GOOD);
    const failed = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/hidden`, `${KB}/Skills/Sales/renamed`, resolverDown)
      .then(() => null, (e: unknown) => e);
    expect(failed).toBeInstanceOf(SkillReadDeniedError);
    expect((failed as SkillReadDeniedError).message).toContain('permission service could not be reached');
  });

  test('an unreadable carried skill: denied read refuses generically, authorized read keeps the operational diagnostic', async () => {
    // A DIRECTORY named SKILL.md: reading it fails with EISDIR.
    await fs.mkdir(path.join(root, KB, 'Skills/Sales/hidden/SKILL.md'), { recursive: true });
    const denied = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/hidden`, `${KB}/Skills/Sales/renamed`, deny)
      .then(() => null, (e: unknown) => e);
    expect(denied).toBeInstanceOf(SkillReadDeniedError);
    expect(JSON.stringify((denied as SkillReadDeniedError).payload)).not.toContain('operational.read-failed');
    const authorized = await gate
      .assertMoveAllowed(root, `${KB}/Skills/Sales/hidden`, `${KB}/Skills/Sales/renamed`, allow)
      .then(() => null, (e: unknown) => e);
    expect(authorized).toBeInstanceOf(SkillValidationError);
    expect((authorized as SkillValidationError).diagnostics[0]?.code).toBe('operational.read-failed');
  });

  test('a resource write beside an UNREADABLE hidden skill refuses generically for a denied caller', async () => {
    // The judgeDiskSkill ordering: the operational diagnostic (with the
    // hidden path) must not outrun the read verdict.
    await fs.mkdir(path.join(root, KB, 'Skills/Sales/hidden/SKILL.md'), { recursive: true });
    const denied = await gate
      .writeValidator(root, 'The save', deny)(`${KB}/Skills/Sales/hidden/note.md`, 'x')
      .then(() => null, (e: unknown) => e);
    expect(denied).toBeInstanceOf(SkillReadDeniedError);
    expect(JSON.stringify((denied as SkillReadDeniedError).payload)).not.toContain('operational.read-failed');
    const authorized = await gate
      .writeValidator(root, 'The save', allow)(`${KB}/Skills/Sales/hidden/note.md`, 'x')
      .then(() => null, (e: unknown) => e);
    expect((authorized as SkillValidationError).diagnostics[0]?.code).toBe('operational.read-failed');
    expect((authorized as SkillValidationError).diagnostics[0]?.path).toContain('hidden/SKILL.md');
  });

  test('skillMoveRefusal honours the moved-file list over the direct-SKILL.md default', async () => {
    // The listed move carries only a non-SKILL.md file, and the reader holds
    // INVALID bytes for the direct SKILL.md path: judged by the list, the
    // move passes. A reader-fallback to the direct path would read those
    // bytes and refuse, so the test pins the list, not the default.
    expect(
      await skillMoveRefusal(KB, DEFAULT_KB_LAYOUT, reader({ 'knowledge-base/Skills/Sales/my-skill/SKILL.md': MISNAMED }), 'Skills/Sales/my-skill/SKILL.md', 'Skills/Sales/proposals/SKILL.md', [
        'Skills/Sales/my-skill/notes.md',
      ]),
    ).toBeNull();
  });

  test('skillMoveRefusal refuses when the reader says the carried bytes are not UTF-8', async () => {
    const err = await skillMoveRefusal(
      KB,
      DEFAULT_KB_LAYOUT,
      async () => {
        throw new SkillValidationError([{ field: 'frontmatter', code: 'frontmatter.utf8', message: 'not UTF-8', correction: 're-save as UTF-8' }], 'The move');
      },
      'Skills/Sales/my-skill',
      'Skills/Sales/proposals',
      ['Skills/Sales/my-skill/SKILL.md'],
    ).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
  });
});

describe('SkillWriteGate : the read scope keeps hidden skills out of the refusal', () => {
  /** The refusal, or a marker error when the write unexpectedly went ahead. */
  const refusalOf = (p: Promise<unknown>): Promise<Error> =>
    p.then(
      () => new Error('expected the write to be refused'),
      (e: unknown) => e as SkillValidationError,
    );

  /** A generic refusal is a 403 that names no path, no fault, no diagnostics, no count. */
  const expectGeneric = (err: Error, messagePart: string): void => {
    expect(err).toBeInstanceOf(SkillReadDeniedError);
    const refusal = err as SkillReadDeniedError;
    expect(refusal.status).toBe(403);
    expect(refusal.payload).toEqual({ kind: 'skill-read-denied' });
    expect(refusal.message).toContain(messagePart);
    const leak = JSON.stringify(refusal.payload);
    expect(leak).not.toContain('skillValidation');
    expect(leak).not.toContain('hidden');
    expect(leak).not.toContain('1025');
  };

  test('a writer without read on the enclosing skill is refused generically', async () => {
    await seed(`${KB}/Skills/Sales/hidden/SKILL.md`, BAD);
    const err = await refusalOf(
      gate.writeValidator(root, 'The save', deny)(`${KB}/Skills/Sales/hidden/note.md`, 'x'),
    );
    expectGeneric(err, 'cannot be read by you');
  });

  test('a direct SKILL.md save is judged from its own bytes even without read', async () => {
    // The caller supplies the whole new content, so nothing is disclosed:
    // no read verdict is consulted, and their own invalid bytes are named.
    const v = gate.writeValidator(root, 'The save', deny);
    await expect(v(`${KB}/Skills/Sales/hidden/SKILL.md`, '---\nname: hidden\ndescription: Does one thing well.\n---\nbody\n')).resolves.toBeUndefined();
    const err = await refusalOf(v(`${KB}/Skills/Sales/hidden/SKILL.md`, BAD));
    expect((err as SkillValidationError).diagnostics.map((d) => d.code)).toContain('description.length');
  });

  test('nested skills are authorized separately, one refusal at the first denied level', async () => {
    await seed(`${KB}/Skills/Sales/outer/SKILL.md`, GOOD);
    await seed(`${KB}/Skills/Sales/outer/inner/SKILL.md`, BAD);
    const seen: string[] = [];
    const denyInnerOnly = async (p: string): Promise<boolean> => {
      seen.push(p);
      return !p.includes('inner');
    };
    const err = await refusalOf(
      gate.writeValidator(root, 'The save', denyInnerOnly)(`${KB}/Skills/Sales/outer/inner/note.md`, 'x'),
    );
    expectGeneric(err, 'cannot be read by you');
    // Nearest first: the denied inner skill is asked before the outer, and
    // the walk stops there : the readable outer skill is never judged, so
    // its faults (if any) could not leak either.
    expect(seen).toEqual(['Skills/Sales/outer/inner/SKILL.md']);

    // Same walk when only the OUTER skill is hidden: the readable inner
    // skill is judged (valid here), and the denied outer level refuses
    // generically : including when the outer skill holds faults.
    await fs.writeFile(
      path.join(root, KB, 'Skills/Sales/outer/inner/SKILL.md'),
      '---\nname: inner\ndescription: Does one thing well.\n---\nbody\n',
    );
    await fs.writeFile(path.join(root, KB, 'Skills/Sales/outer/SKILL.md'), BAD);
    const denyOuterOnly = async (p: string): Promise<boolean> => p.includes('inner');
    const outerErr = await refusalOf(
      gate.writeValidator(root, 'The save', denyOuterOnly)(`${KB}/Skills/Sales/outer/inner/note.md`, 'x'),
    );
    expectGeneric(outerErr, 'cannot be read by you');
  });

  test('an authorized caller keeps the real repair diagnostics', async () => {
    await seed(`${KB}/Skills/Sales/hidden/SKILL.md`, BAD);
    const err = await refusalOf(
      gate.writeValidator(root, 'The save', allow)(`${KB}/Skills/Sales/hidden/note.md`, 'x'),
    );
    expect((err as SkillValidationError).diagnostics.map((d) => d.code)).toContain('description.length');
    expect((err as SkillValidationError).diagnostics[0]?.path).toContain('hidden/SKILL.md');
  });

  test('a failing permission service refuses generically instead of authorizing the check', async () => {
    await seed(`${KB}/Skills/Sales/hidden/SKILL.md`, BAD);
    const err = await refusalOf(
      gate.writeValidator(root, 'The save', resolverDown)(`${KB}/Skills/Sales/hidden/note.md`, 'x'),
    );
    expectGeneric(err, 'permission service could not be reached');
  });

  test('a batch resource write is refused generically when the disk skill is hidden', async () => {
    await seed(`${KB}/Skills/Sales/hidden/SKILL.md`, BAD);
    const v = gate.writeValidator(root, 'The upload', deny);
    const err = await refusalOf(v.runBatch!(
      [{ path: `${KB}/Skills/Sales/hidden/note.md`, content: 'x' }],
      [],
      async () => 'committed',
    ));
    expectGeneric(err, 'cannot be read by you');
    // The batch's own bytes stay the caller's own fault: a candidate SKILL.md
    // is judged without a read verdict.
    const own = await refusalOf(
      v.runBatch!(
        [
          { path: `${KB}/Skills/Sales/own/SKILL.md`, content: BAD },
          { path: `${KB}/Skills/Sales/own/note.md`, content: 'x' },
        ],
        [],
        async () => 'committed',
      ),
    );
    expect((own as SkillValidationError).diagnostics.map((d) => d.code)).toContain('description.length');
  });
});
