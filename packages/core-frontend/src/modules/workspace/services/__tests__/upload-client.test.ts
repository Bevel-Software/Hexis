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
    const from = Number(new URL(url, 'http://x').searchParams.get('from'));
    const list = Array.from({ length: parts }, (_, i) => ({ part: i + 1, bytes: i + 1 < parts ? PART : size - (parts - 1) * PART, url: `https://bucket.example.com/k?partNumber=${i + 1}` }));
    return Response.json({ parts: list.filter((p) => p.part >= from).slice(0, 100) });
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
    expect(s.fetchImpl.mock.calls[0]![0]).toBe('/api/agent/uploads?from=1&count=100');
    expect(new Headers(s.fetchImpl.mock.calls[0]![1]!.headers).get('x-upload-token')).toBe(TOKEN);
    expect(s.sent.sort((a, b) => a.part - b.part)).toEqual([
      { part: 1, bytes: PART },
      { part: 2, bytes: PART },
      { part: 3, bytes: 10 },
    ]);
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBe(size);
  });

  it('sends a part the storage refused once more, and goes on', async () => {
    const s = storage(10, [403]);
    await uploadInParts({ branch: 'main', path: 'a.png', file: new Blob([new Uint8Array(10)]) }, s.callTool, s.fetchImpl, s.sendPart);
    expect(s.sendPart).toHaveBeenCalledTimes(2);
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
