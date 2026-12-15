import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import * as XLSX from 'xlsx';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * `grep` on a default branch looks inside documents again (a598a8957),
 * through the whole server on Postgres with real git: a Word, PDF,
 * PowerPoint, Excel or email file of a space in a repository is searched by
 * its extraction, the one `read_file` shows and a draft's search reads; one
 * search extracts at most 20 documents it has not extracted before.
 *
 * A personal space refuses documents, so it has none to search: not tested.
 */

const run = promisify(execFile);
const git = async (dir: string, ...args: string[]): Promise<string> => (await run('git', args, { cwd: dir, maxBuffer: 16 * 1024 * 1024 })).stdout;

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
    } catch (err) {
      last = err;
    }
    if (Date.now() > until) throw new Error(`${what} did not happen within ${ms} ms${last ? `: ${String(last)}` : ''}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const ok = (res: Answer, what = ''): Record<string, unknown> => {
  expect(res.status, `${what} ${JSON.stringify(res.body).slice(0, 800)}`).toBe(200);
  return res.body;
};

// ── documents, built as the extractor's own tests build them ──────────────

function docx(...paragraphs: string[]): Buffer {
  const zip = new AdmZip();
  zip.addFile(
    '[Content_Types].xml',
    Buffer.from(
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
  );
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('');
  zip.addFile('word/document.xml', Buffer.from(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`));
  return zip.toBuffer();
}

function pptx(...slides: string[]): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'));
  slides.forEach((text, i) =>
    zip.addFile(
      `ppt/slides/slide${i + 1}.xml`,
      Buffer.from(
        `<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sld>`,
      ),
    ),
  );
  return zip.toBuffer();
}

function xlsx(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** A one-page PDF; `binary` adds the comment line of high bytes real PDFs carry after the header. */
function pdf(text: string, binary = true): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = binary ? '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n' : '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const eml = (subject: string, body: string) =>
  Buffer.from(
    `From: Ann <ann@example.com>\r\nTo: Bob <bob@example.com>\r\nSubject: ${subject}\r\nDate: Mon, 14 Dec 2026 10:00:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`,
  );

/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const WES = { email: 'wes@example.com', name: 'Wes Writer' };

interface RepoSpace {
  name: string;
  id: string;
  workspaceId: string;
  remote: string;
  prefix: string;
  spaceArg: Record<string, string>;
}
type Setup = (p: PersonalPlatform) => Promise<RepoSpace>;
const names = (res: Answer): string[] => ((res.body.entries as Array<{ name: string }> | undefined) ?? []).map((e) => e.name);

const folderOfFirst: Setup = async (p) => {
  const spaces = (await p.admin.call('GET', '/spaces')).body.spaces as Array<{ id: string; name: string; defaultBranch: string }>;
  const space = spaces.find((s) => s.name === 'KnowledgeBase')!;
  await eventually('the seeded page as a node', () => p.core.spaces.files.at(space.id, 'Guide.md'));
  return { name: 'KnowledgeBase', id: space.id, workspaceId: space.defaultBranch, remote: p.repository, prefix: 'KnowledgeBase/', spaceArg: {} };
};
const keptByHexis: Setup = async (p) => {
  const made = await p.admin.call('POST', '/spaces', { app: 'knowledge', name: 'Hand Book' });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const space = made.body.space as { id: string; defaultBranch: string };
  await eventually('the space at the root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes('Hand Book'));
  return {
    name: 'Hand Book',
    id: space.id,
    workspaceId: space.defaultBranch,
    remote: join(p.backupsRoot, 'managed-repositories', 'hand-book', 'knowledge-base.git'),
    prefix: '',
    spaceArg: { space: 'Hand Book' },
  };
};

type Match = { path: string; line: number; text: string };

describe.skipIf(!PG_ADMIN_URL).each([
  ['a folder of the first repository', folderOfFirst],
  ['kept by Hexis in a repository of its own', keptByHexis],
] as Array<[string, Setup]>)('grep on a default branch searches documents, in a space %s', (label, setup) => {
  let p: PersonalPlatform;
  let s: RepoSpace;
  let wes: Person;
  let top: string;
  const tag = label.startsWith('a folder') ? 'first' : 'kept';
  const at = (rel: string) => `${top}/${rel}`;
  const committed = (rel: string) => git(s.remote, 'cat-file', '-e', `main:${s.prefix}${rel}`).then(() => true, () => false);
  /** Upload bytes to the default branch through the app, and wait for git to hold them. */
  const land = async (files: Record<string, Buffer>, as: Person = p.admin) => {
    for (const [rel, bytes] of Object.entries(files)) {
      const res = await as.raw('POST', `/workspace/${encodeURIComponent(s.workspaceId)}/upload?path=${encodeURIComponent(`${KB}/${s.prefix}${rel}`)}`, bytes);
      expect(res.status, `${rel}: ${res.bytes.toString().slice(0, 300)}`).toBe(200);
    }
    for (const rel of Object.keys(files)) await eventually(`${rel} in git`, () => committed(rel));
  };
  const grep = async (args: Record<string, unknown>, as: Person = p.admin) => ok(await as.tool('grep', { branch: 'main', ...args }), `grep ${JSON.stringify(args)}`) as { matches: Match[]; truncated: boolean; note?: string };
  const lines = async (path: string, branch = 'main') => String(ok(await p.admin.tool('read_file', { branch, path }), `read ${path}`).content).split('\n');
  const grant = async (rel: string, verb: string, action = 'grant') =>
    eventually(`${action} ${verb} on ${rel}`, async () => {
      const got = await p.admin.tool('set_access', { path: at(rel), action, verb, principal: `${WES.name} <${WES.email}>` });
      return got.status === 200 ? got : null;
    });

  beforeAll(async () => {
    p = await startPersonalPlatform();
    s = await setup(p);
    top = `${KB}/${s.name}`;
    wes = await p.person(WES.email, WES.name);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const DOCS: Record<string, Buffer> = {
    'C1/memo.docx': docx('Intro of the memo', 'The zanzibar clause'),
    'C1/paper.pdf': pdf('Page about zanzibar'),
    'C1/deck.pptx': pptx('Opening slide', 'zanzibar on slide two'),
    'C1/book.xlsx': xlsx({ Intro: [['nothing here']], Budget: [['item', 'zanzibar row']] }),
  };

  it('C1 finds a word inside a docx, pdf, pptx and xlsx by the file, its folder, the space and no path; lines and markers are as read_file shows them and as a draft answers', async () => {
    await land(DOCS);
    const files = Object.keys(DOCS);
    const expectedFor = async (rel: string): Promise<Match[]> =>
      (await lines(at(rel))).flatMap((text, i) => (/zanzibar/.test(text) ? [{ path: at(rel), line: i + 1, text }] : []));
    const expected: Match[] = [];
    for (const rel of files) {
      const want = await expectedFor(rel);
      expect(want.length, `read_file of ${rel} shows the word`).toBeGreaterThan(0);
      expected.push(...want);
      // By the file.
      expect((await grep({ path: at(rel), pattern: 'zanzibar' })).matches, `by the file ${rel}`).toEqual(want);
    }
    const sorted = (m: Match[]) => [...m].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
    const byFolder = await grep({ path: at('C1'), pattern: 'zanzibar' });
    expect(sorted(byFolder.matches)).toEqual(sorted(expected));
    expect(byFolder.note).toBeUndefined();
    const bySpace = await grep({ path: top, pattern: 'zanzibar' });
    expect(sorted(bySpace.matches.filter((m) => m.path.startsWith(at('C1/'))))).toEqual(sorted(expected));
    const noPath = await grep({ pattern: 'zanzibar' });
    expect(sorted(noPath.matches.filter((m) => m.path.startsWith(at('C1/'))))).toEqual(sorted(expected));

    // The marker lines, as read_file shows them.
    const markers = await grep({ path: at('C1'), pattern: '^\\[(subject|page \\d+|slide \\d+|sheet: [^\\]]+)\\]' });
    const shown: Match[] = [];
    for (const rel of files) {
      for (const [i, text] of (await lines(at(rel))).entries()) {
        if (/^\[(subject|page \d+|slide \d+|sheet: [^\]]+)\]/.test(text)) shown.push({ path: at(rel), line: i + 1, text });
      }
    }
    expect(shown.map((m) => m.text)).toEqual(expect.arrayContaining(['[page 1]', '[slide 1]', '[slide 2]', '[sheet: Budget]']));
    expect(sorted(markers.matches)).toEqual(sorted(shown));

    // A draft answers the same.
    const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/grep-docs-${tag}`, ...s.spaceArg }), 'create_branch').branch as { name: string }).name;
    const onDraft = ok(await p.admin.tool('grep', { branch: draft, path: at('C1'), pattern: 'zanzibar' }), 'grep on the draft') as { matches: Match[] };
    expect(sorted(onDraft.matches)).toEqual(sorted(expected));
    const markersOnDraft = ok(await p.admin.tool('grep', { branch: draft, path: at('C1'), pattern: '^\\[(subject|page \\d+|slide \\d+|sheet: [^\\]]+)\\]' }), 'markers on the draft') as { matches: Match[] };
    expect(sorted(markersOnDraft.matches)).toEqual(sorted(markers.matches));
  }, PG_TEST_TIMEOUT * 2);

  // Pinned: an email file is text, so its node keeps the raw message, and read_file on a default branch shows it
  // raw (`Subject: About zanzibar`, line 3) while grep searches the extraction (`[subject] About zanzibar`, line 4).
  it.fails('C1 eml: grep finds the word by the file, folder, space and no path, at the lines and markers read_file shows, and as a draft answers', async () => {
    await land({ 'C1e/mail.eml': eml('About zanzibar', 'Body line with zanzibar too') });
    const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/grep-eml-${tag}`, ...s.spaceArg }), 'create_branch').branch as { name: string }).name;
    const onMain = await lines(at('C1e/mail.eml'));
    const onDraft = await lines(at('C1e/mail.eml'), draft);
    console.info(`C1e ${tag} read_file main: ${JSON.stringify(onMain.slice(0, 8))} draft: ${JSON.stringify(onDraft.slice(0, 8))}`);
    const want = onMain.flatMap((text, i) => (/zanzibar/.test(text) ? [{ path: at('C1e/mail.eml'), line: i + 1, text }] : []));
    for (const path of [at('C1e/mail.eml'), at('C1e'), top, undefined]) {
      const found = await grep({ ...(path ? { path } : {}), pattern: 'zanzibar' });
      expect(found.matches.filter((m) => m.path.startsWith(at('C1e/'))), String(path)).toEqual(want);
    }
    const draftFound = ok(await p.admin.tool('grep', { branch: draft, path: at('C1e'), pattern: 'zanzibar' }), 'grep on the draft') as { matches: Match[] };
    expect(draftFound.matches).toEqual(want);
    expect(onMain).toEqual(onDraft);
  }, PG_TEST_TIMEOUT);

  it('C2 25 documents never read: the first search answers 20 and a note naming 5, the second covers all with no note', async () => {
    const files: Record<string, Buffer> = {};
    for (let i = 0; i < 25; i++) files[`C2/d${String(i).padStart(2, '0')}.docx`] = docx(`quokka number ${i}`);
    await land(files);
    const first = await grep({ path: at('C2'), pattern: 'quokka' });
    expect(first.matches).toHaveLength(20);
    expect(first.truncated).toBe(false);
    expect(first.note).toBe('5 documents were not searched: their text is not extracted yet, and one search extracts at most 20. Run the search again to cover them.');
    const second = await grep({ path: at('C2'), pattern: 'quokka' });
    expect(second.matches).toHaveLength(25);
    expect(second.note).toBeUndefined();
  }, PG_TEST_TIMEOUT * 2);

  it('C3 a document the caller may not read is not searched and not counted', async () => {
    const files: Record<string, Buffer> = {};
    for (let i = 0; i < 20; i++) files[`C3/open${String(i).padStart(2, '0')}.docx`] = docx(`numbat ${i}`);
    files['C3/secret.docx'] = docx('numbat secret');
    await land(files);
    await grant('C3', 'read');
    await grant('C3/secret.docx', 'read', 'deny');
    expect((await wes.tool('read_file', { branch: 'main', path: at('C3/secret.docx') })).status).toBe(403);
    const found = await grep({ path: at('C3'), pattern: 'numbat' }, wes);
    expect(found.matches).toHaveLength(20);
    expect(JSON.stringify(found)).not.toContain('secret');
    // 21 documents never read, one of them not the caller's: the 20 the caller may read fit, and nothing is left to say.
    expect(found.note).toBeUndefined();
  }, PG_TEST_TIMEOUT * 2);

  it('C4 a damaged document: no match, no error, the other files still searched; C5 an image and another binary file: not searched, no error', async () => {
    await land({
      'C4/broken.docx': Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from([0xff, 0xfe, 0x00, 0x9c]), Buffer.from(' wombat cut short')]),
      'C4/broken.pdf': Buffer.from('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n wombat and nothing else', 'latin1'),
      'C4/good.docx': docx('a good wombat'),
      'C4/pic.png': Buffer.concat([PNG, Buffer.from('wombat')]),
      'C4/blob.bin': Buffer.from([0, 1, 2, ...Buffer.from('wombat'), 255, 0]),
    });
    ok(await p.admin.tool('write_file', { branch: 'main', path: at('C4/note.txt'), content: 'a text wombat\n' }));
    const found = await grep({ path: at('C4'), pattern: 'wombat' });
    expect(found.matches.map((m) => m.path).sort()).toEqual([at('C4/good.docx'), at('C4/note.txt')]);
    expect(found.note).toBeUndefined();
    for (const rel of ['C4/broken.docx', 'C4/broken.pdf', 'C4/pic.png', 'C4/blob.bin']) {
      expect((await grep({ path: at(rel), pattern: 'wombat' })).matches, rel).toEqual([]);
    }
  }, PG_TEST_TIMEOUT);

  // Pinned: a document whose bytes happen to be valid UTF-8 (a PDF of ASCII only; a damaged docx of text) is kept
  // as text in its node. read_file on the default branch then shows the raw bytes while grep searches the
  // extraction, and a damaged one falls back to its raw text (database-space-tools.ts grepInto: `documentText`
  // answers null for a document it cannot read, and the node text is searched in its place).
  it.fails('C4b a document whose bytes are text: grep and read_file agree, and a damaged one is not searched as raw text', async () => {
    await land({ 'C4b/ascii.pdf': pdf('ascii zebu', false), 'C4b/broken.docx': Buffer.from('PK\u0003\u0004 not a zip, zebu inside') });
    const node = await p.core.spaces.files.at(s.id, 'C4b/ascii.pdf');
    console.info(`C4b ${tag} node of ascii.pdf keeps text: ${node?.content !== null}`);
    const found = await grep({ path: at('C4b'), pattern: 'zebu' });
    console.info(`C4b ${tag} grep: ${JSON.stringify(found.matches)}`);
    const shown = (await lines(at('C4b/ascii.pdf'))).flatMap((text, i) => (/zebu/.test(text) ? [{ path: at('C4b/ascii.pdf'), line: i + 1, text }] : []));
    console.info(`C4b ${tag} read_file: ${JSON.stringify(shown)}`);
    expect(found.matches).toEqual(shown);
  }, PG_TEST_TIMEOUT);

  it('C7 max_results reached inside a document: truncated', async () => {
    await land({ 'C7/many.docx': docx('kiwi one', 'kiwi two', 'kiwi three', 'kiwi four', 'kiwi five') });
    const found = await grep({ path: at('C7'), pattern: 'kiwi', max_results: 3 });
    expect(found.matches).toHaveLength(3);
    expect(found.truncated).toBe(true);
    const all = await grep({ path: at('C7'), pattern: 'kiwi', max_results: 5 });
    expect(all.matches).toHaveLength(5);
  }, PG_TEST_TIMEOUT);
});
