import { describe, expect, it, vi } from 'vitest';
import { UploadRefusedError, uploadInParts, type CallTool } from '../upload-client';

const TOKEN = 'bevel-up_t';
const PART = 16 * 1024 * 1024;

/**
 * The server and the object storage, as the client sees them: two tools, the
 * page of part addresses, and the part addresses themselves (a bucket's, so
 * on another origin). `partAnswers` answers each PUT in turn.
 */
function storage(size: number, partAnswers: Array<number | 'cut'> = []) {
  const parts = Math.max(1, Math.ceil(size / PART));
  const calls: string[] = [];
  const callTool = vi.fn<CallTool>(async (name, args) => {
    calls.push(name);
    if (name === 'request_file_upload') {
      return { token: TOKEN, place: 'bucket', partBytes: PART, parts, uploadUrl: `https://kb.example.com/api/agent/uploads/${TOKEN}`, expiresAt: '', expiresInSeconds: 43200 };
    }
    return { path: (args.body as { path?: string }).path ?? 'p', count: 1, total: 1, files: [{ path: 'p', outcome: 'created' }] };
  });
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    // As the server pages: at most `count` from `from`, and `next` while parts are left.
    const query = new URL(url, 'http://x').searchParams;
    const from = Number(query.get('from'));
    const last = Math.min(parts, from + Number(query.get('count')) - 1);
    const list = Array.from({ length: last - from + 1 }, (_, i) => from + i).map((part) => ({
      part,
      bytes: part < parts ? PART : size - (parts - 1) * PART,
      url: `https://bucket.example.com/k?partNumber=${part}`,
    }));
    return Response.json({ parts: list, ...(last < parts ? { next: last + 1 } : {}) });
  });
  const sent: Array<{ part: number; bytes: number }> = [];
  const sendPart = vi.fn(async (url: string, init?: RequestInit) => {
    const answer = partAnswers.shift() ?? 200;
    if (answer === 'cut') throw new TypeError('Failed to fetch');
    if (answer === 200) sent.push({ part: Number(new URL(url, 'http://app.invalid').searchParams.get('partNumber')), bytes: (init!.body as Blob).size });
    return new Response(null, { status: answer });
  });
  return { callTool, fetchImpl, sendPart, calls, sent };
}

describe('uploadInParts', () => {
  it('requests, sends every part of its length, then applies, and tells the progress', async () => {
    const size = PART * 2 + 10;
    const s = storage(size);
    const progress: number[] = [];
    const answer = await uploadInParts(
      { branch: 'main', path: 'Masters/cover.psd', file: new Blob([new Uint8Array(size)]), onProgress: (sent) => progress.push(sent) },
      s.callTool,
      s.fetchImpl,
      s.sendPart,
    );
    expect(answer.count).toBe(1);
    expect(s.callTool.mock.calls.map(([name, args]) => [name, args])).toEqual([
      ['request_file_upload', { body: { branch: 'main', path: 'Masters/cover.psd', size } }],
      ['apply_file_upload', { body: { token: TOKEN, all: true } }],
    ]);
    // The page of addresses on the app's own origin, the token in a header and never in the address.
    expect(s.fetchImpl.mock.calls[0]![0]).toBe('/api/agent/uploads?from=1&count=20');
    expect(new Headers(s.fetchImpl.mock.calls[0]![1]!.headers).get('x-upload-token')).toBe(TOKEN);
    expect(s.sent.sort((a, b) => a.part - b.part)).toEqual([
      { part: 1, bytes: PART },
      { part: 2, bytes: PART },
      { part: 3, bytes: 10 },
    ]);
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBe(size);
  });

  it('reads a page of addresses once the parts of the one before are sent, and sends every part once', async () => {
    const size = PART * 50 + 1;
    const s = storage(size);
    // A Blob that only says its size: 4 GB of bytes are not needed to count the parts.
    const file = { size, slice: (start: number, end: number) => ({ size: Math.min(end, size) - start }) } as unknown as Blob;
    const sentBeforePage: number[] = [];
    const pages = s.fetchImpl.getMockImplementation()!;
    s.fetchImpl.mockImplementation(async (url, init) => {
      sentBeforePage.push(s.sent.length);
      return pages(url, init);
    });
    s.sendPart.mockImplementation(async (url: string, init?: RequestInit) => {
      s.sent.push({ part: Number(new URL(url).searchParams.get('partNumber')), bytes: (init!.body as Blob).size });
      return new Response(null, { status: 200 });
    });
    await uploadInParts({ branch: 'main', path: 'big.psd', file }, s.callTool, s.fetchImpl, s.sendPart);
    expect(s.fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      '/api/agent/uploads?from=1&count=20',
      '/api/agent/uploads?from=21&count=20',
      '/api/agent/uploads?from=41&count=20',
    ]);
    expect(sentBeforePage).toEqual([0, 20, 40]);
    expect(s.sent.map((p) => p.part).sort((a, b) => a - b)).toEqual(Array.from({ length: 51 }, (_, i) => i + 1));
    expect(s.sent.find((p) => p.part === 51)!.bytes).toBe(1);
  });

  it('gives the token up when the apply fails, or lands nothing', async () => {
    const failing = storage(1);
    failing.callTool.mockImplementation(async (name) => {
      if (name === 'request_file_upload') return { token: TOKEN, place: 'space', partBytes: PART, parts: 1, uploadUrl: `https://kb.example.com/api/agent/uploads/${TOKEN}` };
      throw new Error('the network dropped');
    });
    await expect(uploadInParts({ branch: 'main', path: 'a.md', file: new Blob(['a']) }, failing.callTool, failing.fetchImpl, failing.sendPart)).rejects.toThrow('the network dropped');
    expect(failing.calls.at(-1)).toBe('DELETE /api/agent/uploads');

    const refused = storage(1);
    refused.callTool.mockImplementation(async (name) =>
      name === 'request_file_upload'
        ? { token: TOKEN, place: 'space', partBytes: PART, parts: 1, uploadUrl: `https://kb.example.com/api/agent/uploads/${TOKEN}` }
        : { path: 'a.md', count: 0, total: 1, files: [{ path: 'a.md', outcome: 'refused', error: 'exists', message: '"a.md" exists.' }] },
    );
    await expect(uploadInParts({ branch: 'main', path: 'a.md', file: new Blob(['a']) }, refused.callTool, refused.fetchImpl, refused.sendPart)).rejects.toThrow('exists');
    expect(refused.calls.at(-1)).toBe('DELETE /api/agent/uploads');
  });

  it('sends a part the storage refused once more, to an address read again, and goes on', async () => {
    const s = storage(PART + 10, [200, 403]);
    await uploadInParts({ branch: 'main', path: 'a.png', file: new Blob([new Uint8Array(PART + 10)]) }, s.callTool, s.fetchImpl, s.sendPart);
    expect(s.sendPart).toHaveBeenCalledTimes(3);
    // The address of the refused part alone: the first may have run out.
    expect(s.fetchImpl.mock.calls.map(([url]) => url)).toEqual(['/api/agent/uploads?from=1&count=20', '/api/agent/uploads?from=2&count=1']);
    expect(s.sent.map((p) => p.part).sort()).toEqual([1, 2]);
    expect(s.calls.at(-1)).toBe('apply_file_upload');
  });

  it('says the storage refused a part refused twice, applies nothing, and gives the token up', async () => {
    const s = storage(10, ['cut', 403]);
    const upload = uploadInParts({ branch: 'main', path: 'a.png', file: new Blob([new Uint8Array(10)]) }, s.callTool, s.fetchImpl, s.sendPart);
    await expect(upload).rejects.toBeInstanceOf(UploadRefusedError);
    await expect(upload).rejects.toThrow('The storage refused part 1 of the file');
    expect(s.calls).not.toContain('apply_file_upload');
    expect(s.calls.at(-1)).toBe('DELETE /api/agent/uploads');
  });

  it('sends a part of Hexis to the app\'s own origin', async () => {
    const s = storage(5);
    s.fetchImpl.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      return Response.json({ parts: [{ part: 1, bytes: 5, url: `https://kb.example.com/api/agent/uploads/${TOKEN}/parts/1` }] });
    });
    await uploadInParts({ branch: 'main', path: 'a.md', file: new Blob(['hello']) }, s.callTool, s.fetchImpl, s.sendPart);
    expect(s.sendPart.mock.calls[0]![0]).toBe(`/api/agent/uploads/${TOKEN}/parts/1`);
  });

  it("rejects with the first path's refusal and its code when nothing landed", async () => {
    const s = storage(1);
    s.callTool.mockImplementation(async (name) =>
      name === 'request_file_upload'
        ? { token: TOKEN, place: 'space', partBytes: PART, parts: 1, uploadUrl: `https://kb.example.com/api/agent/uploads/${TOKEN}` }
        : { path: 'a.md', count: 0, total: 1, files: [{ path: 'a.md', outcome: 'refused', error: 'exists', message: '"a.md" exists.' }] },
    );
    await expect(uploadInParts({ branch: 'main', path: 'a.md', file: new Blob(['a']) }, s.callTool, s.fetchImpl, s.sendPart)).rejects.toMatchObject({
      message: '"a.md" exists.',
      code: 'exists',
    });
  });
});
