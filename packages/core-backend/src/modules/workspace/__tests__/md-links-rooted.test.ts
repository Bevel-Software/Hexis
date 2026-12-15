import { describe, expect, it } from 'vitest';
import { htmlLinksAffectedByMove, rewriteMdLinks } from '@bevel-software/platform-shared';

/**
 * D31: a root link names a file by its space. `rooted` turns a root link's
 * path into the caller's (a repository's own paths) and back. Modelled here:
 * a draft of the whole-repository space `Sales` (repository root = space root).
 */
const KB = 'knowledge-base';
const SPACE = 'Sales';
const read = (p: string) => (p.startsWith(`${KB}/${SPACE}/`) ? `${KB}/${p.slice(KB.length + SPACE.length + 2)}` : p);
const write = (p: string) => (p.startsWith(`${KB}/`) ? `${KB}/${SPACE}/${p.slice(KB.length + 1)}` : p);
const rooted = { read, write };

const moveOf = (src: string, dest: string) => (p: string) =>
  p === src ? dest : p.startsWith(`${src}/`) ? dest + p.slice(src.length) : null;

// Repository paths of the draft.
const PAGE = `${KB}/Pages/Index.md`;
const OLD = `${KB}/Old/Plan.md`;
const NEW = `${KB}/New/Plan.md`;

function run(text: string, withRooted: boolean, oldPath = PAGE, newPath = oldPath, src = OLD, dest = NEW) {
  return rewriteMdLinks(text, {
    oldPath,
    newPath,
    mapPath: moveOf(src, dest),
    kbDirName: KB,
    branch: 'draft-1',
    ...(withRooted ? { rooted } : {}),
  }).text;
}

describe('rewriteMdLinks with rooted (D31)', () => {
  it('a root link in the space form is followed and stays in the space form', () => {
    expect(run('[p](/knowledge-base/Sales/Old/Plan.md)', true)).toBe('[p](/knowledge-base/Sales/New/Plan.md)');
  });

  it('a root link in the repository form is followed and rewritten into the space form', () => {
    expect(run('[p](/knowledge-base/Old/Plan.md)', true)).toBe('[p](/knowledge-base/Sales/New/Plan.md)');
  });

  it('anchor, encoding and angle brackets survive the space rewrite', () => {
    expect(run('[p](</knowledge-base/Sales/Old/Plan.md#Goal>)', true)).toBe('[p](</knowledge-base/Sales/New/Plan.md#Goal>)');
  });

  it('a root link that does not name the moved file is untouched (both forms)', () => {
    const text = '[a](/knowledge-base/Sales/Other.md) [b](/knowledge-base/Other.md)';
    expect(run(text, true)).toBe(text);
  });

  it('a root link into another space (read leaves it as it came) is untouched', () => {
    const text = '[x](/knowledge-base/Eng/Old/Plan.md)';
    expect(run(text, true)).toBe(text);
  });

  it('a relative link is rewritten as before; rooted plays no part', () => {
    const text = '[p](../Old/Plan.md)';
    expect(run(text, true)).toBe('[p](../New/Plan.md)');
    expect(run(text, false)).toBe('[p](../New/Plan.md)');
  });

  it('a relative link from a page that moves keeps working, a root link in the space form is left as written', () => {
    const text = '[r](../Old/Plan.md) [s](/knowledge-base/Sales/Old/Plan.md)';
    const out = run(text, true, PAGE, `${KB}/Deep/Er/Index.md`, PAGE, `${KB}/Deep/Er/Index.md`);
    expect(out).toBe('[r](../../Old/Plan.md) [s](/knowledge-base/Sales/Old/Plan.md)');
  });

  it('an app-address link is not passed through rooted', () => {
    const text = '[w](/workspace/draft-1/knowledge-base/Old/Plan.md)';
    expect(run(text, true)).toBe('[w](/workspace/draft-1/knowledge-base/New/Plan.md)');
  });

  it('without rooted: the space form is not seen, the repository form stays in the repository form', () => {
    expect(run('[p](/knowledge-base/Sales/Old/Plan.md)', false)).toBe('[p](/knowledge-base/Sales/Old/Plan.md)');
    expect(run('[p](/knowledge-base/Old/Plan.md)', false)).toBe('[p](/knowledge-base/New/Plan.md)');
  });

  it('an image root link in the space form is followed too', () => {
    const out = rewriteMdLinks('![i](/knowledge-base/Sales/img/a.png)', {
      oldPath: PAGE, newPath: PAGE, mapPath: moveOf(`${KB}/img/a.png`, `${KB}/pics/a.png`), kbDirName: KB, branch: 'draft-1', rooted,
    }).text;
    expect(out).toBe('![i](/knowledge-base/Sales/pics/a.png)');
  });

  // Pin: the web app takes `<kb folder>/…` without a leading slash as rooted
  // (kb-routes `resolveKbHref`), the link engine as relative; on a draft such
  // a link in the space form is not seen by the move and goes stale.
  // Still open after ecdb4d1a5: `resolveMdLink` resolves the bare form against
  // the page folder (`knowledge-base/Pages/knowledge-base/Sales/Old/Plan.md`; the
  // junk repair cuts only at a LATER kb segment), so `rooted.read` does not know it.
  it.fails('PIN: a link written `knowledge-base/Sales/…` (no leading slash) is followed on a draft', () => {
    expect(run('[p](knowledge-base/Sales/Old/Plan.md)', true)).not.toBe('[p](knowledge-base/Sales/Old/Plan.md)');
  });
});

describe('htmlLinksAffectedByMove with rooted (D31)', () => {
  const opts = (withRooted: boolean) => ({
    oldPath: `${KB}/Pages/view.html`,
    newPath: `${KB}/Pages/view.html`,
    mapPath: moveOf(OLD, NEW),
    kbDirName: KB,
    branch: 'draft-1',
    ...(withRooted ? { rooted } : {}),
  });
  const html = '<a href="/knowledge-base/Sales/Old/Plan.md">a</a><a href="/knowledge-base/Old/Plan.md">b</a><a href="/knowledge-base/Sales/Other.md">c</a><a href="../Old/Plan.md">d</a>';

  it('reports a space-form and a repository-form root link to the moved file, and the relative one', () => {
    expect(htmlLinksAffectedByMove(html, opts(true)).sort()).toEqual(
      ['/knowledge-base/Old/Plan.md', '/knowledge-base/Sales/Old/Plan.md', '../Old/Plan.md'].sort(),
    );
  });

  it('without rooted the space-form link is not reported', () => {
    expect(htmlLinksAffectedByMove(html, opts(false))).not.toContain('/knowledge-base/Sales/Old/Plan.md');
  });
});
