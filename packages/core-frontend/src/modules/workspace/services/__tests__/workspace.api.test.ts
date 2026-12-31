import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

// Mock the shared auth fetch so we can drive arbitrary responses without a
// real network call. The module under test binds to this import at load.
vi.mock('../../../../lib/api', () => ({
  authFetch: vi.fn(),
}));

import { uploadFile, createDirectory, moveEntry, openBranch, rawFileUrl, readFile, writeFile, WorkspaceApiError } from '../workspace.api';
import { authFetch } from '../../../../lib/api';

const mockedFetch = vi.mocked(authFetch);

describe('openBranch', () => {
  it('opens the branch without asking for its file tree', async () => {
    const workspace = { id: 'alice%2Fdraft', kbDirName: 'knowledge-base' };
    mockedFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ workspace }) } as unknown as Response);

    expect(await openBranch('alice/draft')).toEqual({ workspace });
    expect(mockedFetch).toHaveBeenCalledWith('/api/workspace?branch=alice%2Fdraft&tree=0');
  });

  it('keeps the status of a branch that cannot be opened', async () => {
    mockedFetch.mockResolvedValueOnce(notOk(410, {}));
    await expect(openBranch('alice/draft')).rejects.toMatchObject({ name: 'WorkspaceApiError', status: 410 });
  });
});

describe('readFile, of a file the object storage keeps', () => {
  const MB = 1024 * 1024;
  const URL = 'https://bucket.test/key?signature=s';
  const storage = vi.fn();
  beforeEach(() => {
    storage.mockReset();
    vi.stubGlobal('fetch', storage);
  });
  afterEach(() => vi.unstubAllGlobals());
  const answers = (bytes: number, text: boolean) =>
    mockedFetch.mockResolvedValueOnce(Response.json({ content: null, stored: { url: URL, bytes, state: 'key@v1', text } }));

  it('reads its text from the signed link, and sends the storage no session', async () => {
    answers(12 * MB, true);
    storage.mockResolvedValueOnce(new Response('{"a":1}'));
    expect(await readFile('ws-1', 'kb/data.json')).toBe('{"a":1}');
    expect(storage.mock.calls).toEqual([[URL, { credentials: 'omit' }]]);
  });

  it.each([
    ['just under', 25 * MB - 1],
    ['of exactly', 25 * MB],
  ])('reads text %s 25 MB', async (_what, bytes) => {
    answers(bytes, true);
    storage.mockResolvedValueOnce(new Response('{"a":1}'));
    expect(await readFile('ws-1', 'kb/data.json')).toBe('{"a":1}');
    expect(storage).toHaveBeenCalledTimes(1);
  });

  // `not-text` is what leaves the file to its viewer; `too-large` leaves it a download.
  it.each([
    ['a file just under 200 MB that is not text', 200 * MB - 1, false, 'not-text'],
    ['a file of exactly 200 MB that is not text', 200 * MB, false, 'not-text'],
    ['a file just over 200 MB that is not text', 200 * MB + 1, false, 'too-large'],
    ['text just over 25 MB', 25 * MB + 1, true, 'too-large'],
  ])('fetches none of %s, and says so', async (_what, bytes, text, reason) => {
    answers(bytes, text);
    await expect(readFile('ws-1', 'kb/master')).rejects.toMatchObject({ name: 'WorkspaceApiError', notShown: { reason, state: 'key@v1' } });
    expect(storage).not.toHaveBeenCalled();
  });

  it("never passes the storage's refusal on as the file being gone or closed to the caller", async () => {
    for (const status of [403, 404]) {
      answers(MB, true);
      storage.mockResolvedValueOnce(new Response('', { status }));
      await expect(readFile('ws-1', 'kb/data.json')).rejects.toMatchObject({ status: 502 });
    }
  });
});

/** Build a minimal `Response`-shaped stub for the not-OK paths. */
function notOk(status: number, body: unknown): Response {
  return {
    ok: false,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('workspace.api write surface error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uploadFile asks request_file_upload as the person, and throws its refusal as a WorkspaceApiError with the server’s sentence', async () => {
    const refusal = 'You don\'t have permission to write to "GTM/foo.pdf". Eligible: Admin.';
    mockedFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: refusal }] } }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    const file = new File(['hi'], 'foo.pdf');
    const err = await uploadFile('target-company-state', 'GTM/foo.pdf', file).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkspaceApiError);
    expect((err as Error).message).toBe(refusal);
    const [url, init] = mockedFetch.mock.calls[0]!;
    expect(url).toBe('/api/mcp');
    expect(JSON.parse(String(init!.body)).params).toEqual({
      name: 'request_file_upload',
      arguments: { body: { branch: 'target-company-state', path: 'GTM/foo.pdf', size: 2, mode: 'overwrite', unzip: false } },
    });
  });

  it('createDirectory also surfaces the backend error body on 403', async () => {
    mockedFetch.mockResolvedValueOnce(
      notOk(403, { error: 'You don\'t have permission to write to "GTM/sub". Eligible: Admin.' }),
    );
    await expect(createDirectory('target-company-state', 'sub')).rejects.toMatchObject({
      status: 403,
      message: 'You don\'t have permission to write to "GTM/sub". Eligible: Admin.',
    });
  });
});

/** The one builder every raw-route consumer shares, so its shape is pinned once. */
describe('rawFileUrl', () => {
  it('encodes the path as one query value, so spaces, # and ? in a name round-trip', () => {
    expect(rawFileUrl('ws-1', 'Knowledge/Some File #1?.png')).toBe(
      '/api/workspace/ws-1/file/raw?path=Knowledge%2FSome%20File%20%231%3F.png',
    );
  });

  it('uses the workspace id verbatim: it is already the encoded branch', () => {
    expect(rawFileUrl('alice%2Fdraft', 'a.png')).toBe('/api/workspace/alice%2Fdraft/file/raw?path=a.png');
  });

  it('adds the download flag on request', () => {
    expect(rawFileUrl('ws-1', 'a.png', { download: true })).toBe(
      '/api/workspace/ws-1/file/raw?path=a.png&download=1',
    );
  });

  it('adds a version only once there is one, so an unchanged file keeps a cacheable URL', () => {
    expect(rawFileUrl('ws-1', 'a.png', { version: 0 })).toBe('/api/workspace/ws-1/file/raw?path=a.png');
    expect(rawFileUrl('ws-1', 'a.png', { version: 3 })).toBe('/api/workspace/ws-1/file/raw?path=a.png&v=3');
  });
});

describe('writeFile', () => {
  beforeEach(() => mockedFetch.mockReset());

  it('hands back the save-time skill warnings, and nothing when there are none', async () => {
    const warning = { entry: 'hubspot.serch', message: 'not a tool', suggestion: 'hubspot.search' };
    mockedFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ status: 'written', warnings: [warning] }),
    } as unknown as Response);
    await expect(writeFile('ws', 'kb/Plugins/a/SKILL.md', 'x')).resolves.toEqual({ warnings: [warning] });

    // The usual answer: a body with no `warnings` key at all.
    mockedFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ status: 'written' }),
    } as unknown as Response);
    await expect(writeFile('ws', 'kb/Plugins/a/SKILL.md', 'x')).resolves.toEqual({});

    // A backend built before the check existed answers with no body worth reading.
    mockedFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('no body');
      },
    } as unknown as Response);
    await expect(writeFile('ws', 'kb/notes.md', 'x')).resolves.toEqual({});
  });
});

/**
 * The refusal a rename or a drag shows is the SERVER's sentence, and this is
 * the layer it has to survive to reach the sidebar intact.
 *
 * The explorer renders whatever `moveEntry` rejects with — the rename box puts
 * it under the name you typed, a refused drop puts it under the row. Those
 * components are tested against a stubbed `moveEntry`, so nothing there can
 * tell whether a real 409 becomes that message or becomes "HTTP 409". This
 * closes that half: the body the backend actually sends, through the real
 * client, out as the message the UI renders.
 */
describe('moveEntry carries the destination-taken refusal through unchanged', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const SENTENCE = 'A file named Notes.md already exists in Sales.';

  it('rejects with the sentence itself, not with the HTTP status', async () => {
    mockedFetch.mockResolvedValueOnce(
      // The WHOLE body `EntryExistsError` puts on the wire, not a convenient
      // slice of it: the backend's `domainErrorBody` spreads the payload
      // (`kind`, `entryKind`, `destination`) and then writes `error` last, so
      // these four keys are what a client actually receives. The client here
      // reads only `error`; the rest are present so this fixture cannot drift
      // into testing a body the server never sends.
      notOk(409, {
        kind: 'entry-exists',
        entryKind: 'file',
        destination: 'kb/Sales/Notes.md',
        error: SENTENCE,
      }),
    );

    const err = await moveEntry('ws-1', 'kb/Sales/Report.docx', 'kb/Sales/Notes.md').catch((e) => e);

    expect(err).toBeInstanceOf(WorkspaceApiError);
    expect(err.status).toBe(409);
    expect(err.message).toBe(SENTENCE);
  });

  it('says so for a folder in the way too, and sends the move as a PATCH of both paths', async () => {
    const folder = 'A folder named Q4 already exists in Sales.';
    mockedFetch.mockResolvedValueOnce(
      notOk(409, {
        kind: 'entry-exists',
        entryKind: 'folder',
        destination: 'kb/Sales/Q4',
        error: folder,
      }),
    );

    await expect(moveEntry('ws-1', 'kb/Archive/Q4', 'kb/Sales/Q4')).rejects.toMatchObject({
      status: 409,
      message: folder,
    });

    const [url, init] = mockedFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/workspace/ws-1/file');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({
      oldPath: 'kb/Archive/Q4',
      newPath: 'kb/Sales/Q4',
    });
  });

  it('resolves silently when the move lands, so the explorer closes its box', async () => {
    mockedFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ status: 'moved' }),
    } as unknown as Response);

    await expect(moveEntry('ws-1', 'kb/a.md', 'kb/b.md')).resolves.toBeUndefined();
  });
});
