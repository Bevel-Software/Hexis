import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger } from '../../../shared/logger.contract.js';
import { IdRepair, type IdRepairDeps } from '../index.js';

/**
 * The repair of an id two Markdown files declare, through its injected
 * reads and writes: the later file gets the first free number added to the
 * id, a file that changed or went since is left alone, and one write that
 * fails is logged while the others go on.
 */

/**
 * Files by `<space>:<path>`, ids taken by nodes, and what was written.
 * `heldBy` names the file whose own node has an id (`<space>:<path>`): that
 * file's node does not count as a holder when that file asks (b9c99e07e).
 */
function world(files: Record<string, string>, takenIds: string[], heldBy: Record<string, string> = {}) {
  const store = new Map(Object.entries(files));
  const taken = new Set(takenIds);
  /** Every ask, as `<id> for <space>:<path>`. */
  const asked: string[] = [];
  const writes: Array<{ at: string; text: string }> = [];
  let failWritesOf: string | null = null;
  const deps: IdRepairDeps = {
    taken: async (id, file) => {
      const at = `${file.spaceId}:${file.path}`;
      asked.push(`${id} for ${at}`);
      return taken.has(id) && heldBy[id] !== at;
    },
    read: async (spaceId, path) => store.get(`${spaceId}:${path}`) ?? null,
    write: async (spaceId, path, text) => {
      const at = `${spaceId}:${path}`;
      if (failWritesOf === at) throw new Error('the push gate said no');
      writes.push({ at, text });
      store.set(at, text);
    },
  };
  return {
    repair: new IdRepair(deps),
    asked,
    writes,
    store,
    failWrites: (at: string) => {
      failWritesOf = at;
    },
  };
}

const md = (id: string, body = 'Body.') => `---\nid: ${id}\ntitle: A page\n---\n${body}\n`;

/** A logger that keeps what was warned. */
function capturing(): { logger: ILogger; warned: string[] } {
  const warned: string[] = [];
  const logger: ILogger = {
    debug: () => {},
    info: () => {},
    warn: (message: string) => {
      warned.push(message);
    },
    error: () => {},
    child: () => logger,
  };
  return { logger, warned };
}

describe('IdRepair', () => {
  let previous: ILogger;
  let warned: string[];
  beforeEach(() => {
    const captured = capturing();
    warned = captured.warned;
    previous = setLogger(captured.logger);
  });
  afterEach(() => {
    setLogger(previous);
  });

  it('writes the id with the first free number added, keeping the rest of the file', async () => {
    const w = world({ 's2:Ops/fix.md': md('fix-login', 'Steps.') }, ['fix-login', 'fix-login2', 'fix-login3']);
    await w.repair.repair([{ spaceId: 's2', path: 'Ops/fix.md', id: 'fix-login' }]);
    expect(w.writes).toHaveLength(1);
    expect(w.writes[0]!.at).toBe('s2:Ops/fix.md');
    expect(w.writes[0]!.text).toContain('id: fix-login4');
    expect(w.writes[0]!.text).not.toMatch(/id: fix-login\n/);
    expect(w.writes[0]!.text).toContain('title: A page');
    expect(w.writes[0]!.text).toContain('Steps.');
  });

  it('starts at 2', async () => {
    const w = world({ 's2:a.md': md('note') }, ['note']);
    await w.repair.repair([{ spaceId: 's2', path: 'a.md', id: 'note' }]);
    expect(w.writes[0]!.text).toContain('id: note2');
  });

  it('leaves a file whose id changed since, and one that is gone', async () => {
    const w = world({ 's2:changed.md': md('other') }, ['fix-login']);
    await w.repair.repair([
      { spaceId: 's2', path: 'changed.md', id: 'fix-login' },
      { spaceId: 's2', path: 'gone.md', id: 'fix-login' },
    ]);
    expect(w.writes).toEqual([]);
    expect(w.store.get('s2:changed.md')).toBe(md('other'));
    expect(warned).toEqual([]);
  });

  it('logs a write that fails and repairs the rest', async () => {
    const w = world({ 's1:a.md': md('dup'), 's2:b.md': md('twice') }, ['dup', 'twice']);
    w.failWrites('s1:a.md');
    await w.repair.repair([
      { spaceId: 's1', path: 'a.md', id: 'dup' },
      { spaceId: 's2', path: 'b.md', id: 'twice' },
    ]);
    expect(w.writes.map((x) => x.at)).toEqual(['s2:b.md']);
    expect(w.store.get('s2:b.md')).toContain('id: twice2');
    expect(w.store.get('s1:a.md')).toBe(md('dup'));
    // The log names the file; it is tried again at the next read.
    expect(warned.some((line) => line.includes('a.md'))).toBe(true);
  });

  it('gives two clashes of one id two different numbers when the first write makes its number taken', async () => {
    const files = { 's1:a.md': md('dup'), 's2:b.md': md('dup') };
    const taken = new Set(['dup']);
    const store = new Map(Object.entries(files));
    // The node store learns an id once its file is written and read again; here, at once.
    const repair = new IdRepair({
      taken: async (id) => taken.has(id),
      read: async (spaceId, path) => store.get(`${spaceId}:${path}`) ?? null,
      write: async (spaceId, path, text) => {
        store.set(`${spaceId}:${path}`, text);
        taken.add(/id: (\S+)/.exec(text)![1]!);
      },
    });
    await repair.repair([
      { spaceId: 's1', path: 'a.md', id: 'dup' },
      { spaceId: 's2', path: 'b.md', id: 'dup' },
    ]);
    expect([store.get('s1:a.md'), store.get('s2:b.md')].map((t) => /id: (\S+)/.exec(t!)![1])).toEqual(['dup2', 'dup3']);
  });

  it('gives a file with no id back the id its own node had: that node is no holder of it', async () => {
    const w = world({ 's1:Guide.md': '# Guide\n' }, ['guide'], { guide: 's1:Guide.md' });
    await w.repair.repair([{ spaceId: 's1', path: 'Guide.md', id: 'guide', missing: true }]);
    expect(w.asked).toEqual(['guide for s1:Guide.md']);
    expect(w.store.get('s1:Guide.md')).toBe('---\nid: guide\n---\n# Guide\n');
  });

  it('still numbers the id when another file\'s node holds it, asking with the file it repairs', async () => {
    const w = world({ 's1:Guide.md': '# Guide\n' }, ['guide'], { guide: 's2:Other.md' });
    await w.repair.repair([{ spaceId: 's1', path: 'Guide.md', id: 'guide', missing: true }]);
    expect(w.asked).toEqual(['guide for s1:Guide.md', 'guide2 for s1:Guide.md']);
    expect(w.store.get('s1:Guide.md')).toContain('id: guide2');
  });
});
