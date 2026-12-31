/**
 * The one upload client of the app and of HTML pages: a file
 * lands in three steps, as an agent's does.
 *
 *  1. `request_file_upload` with the branch, the path, the mode and the size:
 *     the server checks the write and says where the file is kept.
 *  2. The parts' addresses are read from the upload address, a page at a
 *     time, and each part is sent with `PUT`: to the object storage itself,
 *     or to Hexis. A part the storage refuses is sent once more, to an
 *     address read again: one in the object storage lasts an hour at most.
 *  3. `apply_file_upload` with the token lands the file.
 *
 * When any step fails, or the apply lands nothing, the token is given up at
 * once, with what was sent (a token the apply already spent is gone anyway).
 */

/** Calls one tool and answers its result, or rejects with its refusal. */
export type CallTool = (name: string, args: Record<string, unknown>) => Promise<unknown>;
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface PartsUpload {
  branch: string;
  /** The workspace path the file lands at. */
  path: string;
  mode?: 'create' | 'overwrite' | 'update';
  /** For a `.zip`: `false` keeps it as a file; by default it lands as its entries. */
  unzip?: boolean;
  file: Blob;
  /** Told how many bytes have arrived, of how many, as parts arrive. */
  onProgress?: (sent: number, total: number) => void;
}

/** What `apply_file_upload` answers. */
export interface AppliedUpload {
  path: string;
  count: number;
  total: number;
  files: Array<{ path: string; outcome: string; error?: string; message?: string }>;
}

interface Issued {
  token: string;
  partBytes: number;
  parts: number;
  uploadUrl: string;
}

interface PartAddress {
  part: number;
  bytes: number;
  url: string;
}

interface AddressPage {
  parts: PartAddress[];
  next?: number;
}

/** How many parts are sent at once. */
const PARALLEL_PARTS = 4;
/**
 * How many part addresses one page is asked for: few enough to be sent well
 * within the hour an address lasts, at the speed that sends 7 GB in the 12
 * hours a token lasts.
 */
const PAGE_SIZE = 20;

/** A refusal from a step of the upload, in words a person reads. */
export class UploadRefusedError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'UploadRefusedError';
    this.code = code;
  }
}

/**
 * Upload `upload.file` to `upload.path` on `upload.branch` in parts.
 * `callTool` runs the two tools as the person; `fetchImpl` reads the part
 * addresses from this app's own origin (with the person's session) and
 * `sendPart` sends a part (no credential of the app: an address carries its
 * own). Resolves with what `apply_file_upload` answers, every path listed.
 */
export async function uploadInParts(
  upload: PartsUpload,
  callTool: CallTool,
  fetchImpl: Fetch,
  sendPart: Fetch = (input, init) => fetch(input, init),
): Promise<AppliedUpload> {
  const { file } = upload;
  // A tool's arguments go in `body`, as every tool of the server takes them.
  const issued = (await callTool('request_file_upload', {
    body: {
      branch: upload.branch,
      path: upload.path,
      size: file.size,
      ...(upload.mode ? { mode: upload.mode } : {}),
      ...(upload.unzip === false ? { unzip: false } : {}),
    },
  })) as Partial<Issued> | null;
  if (typeof issued?.token !== 'string' || typeof issued.uploadUrl !== 'string' || typeof issued.partBytes !== 'number') {
    throw new UploadRefusedError('The upload could not start: the server answered no upload address.');
  }
  const { token, partBytes } = issued;
  const address = headerAddress(issued.uploadUrl);
  const addressesFrom = async (from: number, count: number): Promise<AddressPage> => {
    const res = await fetchImpl(`${address}?from=${from}&count=${count}`, { headers: { 'x-upload-token': token } });
    if (!res.ok) throw new UploadRefusedError(await refusalOf(res));
    return res.json();
  };
  try {
    let sent = 0;
    upload.onProgress?.(0, file.size);
    for (let from: number | undefined = 1; from !== undefined; ) {
      const page: AddressPage = await addressesFrom(from, PAGE_SIZE);
      const queue = [...page.parts];
      await Promise.all(
        Array.from({ length: Math.min(PARALLEL_PARTS, queue.length) }, async () => {
          for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
            const start = (next.part - 1) * partBytes;
            const { part } = next;
            await sendOne(sendPart, next, file.slice(start, start + next.bytes), async () => (await addressesFrom(part, 1)).parts[0]!);
            sent += next.bytes;
            upload.onProgress?.(sent, file.size);
          }
        }),
      );
      from = page.next;
    }
    const answer = (await callTool('apply_file_upload', { body: { token, all: true } })) as AppliedUpload;
    const files = Array.isArray(answer?.files) ? answer.files : [];
    // Nothing written is a refusal, also when no file is named with a reason (an archive with no entries).
    if (answer?.count === 0) throw new UploadRefusedError(files[0]?.message ?? 'Nothing was written.', files[0]?.error);
    return answer;
  } catch (err) {
    await discard(fetchImpl, address, token);
    throw err;
  }
}

/**
 * Send one part, and once more when it is refused or cut, to the address
 * `again` reads: the first may have run out. A browser cannot read why an
 * object storage refused a part (its answer carries no CORS header), so the
 * second refusal says only that it refused.
 */
async function sendOne(sendPart: Fetch, part: PartAddress, bytes: Blob, again: () => Promise<PartAddress>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { url } = attempt === 1 ? part : await again();
      const res = await sendPart(onThisOrigin(url), { method: 'PUT', body: bytes });
      if (res.ok) return;
      if (attempt >= 2) throw new UploadRefusedError(`The storage refused part ${part.part} of the file (HTTP ${res.status}). Nothing was saved.`);
    } catch (err) {
      if (err instanceof UploadRefusedError) throw err;
      if (attempt >= 2) throw new UploadRefusedError(`The storage refused part ${part.part} of the file. Nothing was saved.`);
    }
  }
}

/** Give an unapplied upload up, with what was sent. Best-effort: the token still expires, and its upload with it. */
async function discard(fetchImpl: Fetch, address: string, token: string): Promise<void> {
  try {
    await fetchImpl(address, { method: 'DELETE', headers: { 'x-upload-token': token } });
  } catch {
    // Unreached: the upload is removed when its token expires.
  }
}

/**
 * The upload address's header-token form: without its token segment, on this
 * app's own origin. The server builds the address from its public base URL,
 * which the browser may reach under another name.
 */
function headerAddress(uploadUrl: string): string {
  return new URL(uploadUrl, 'http://app.invalid').pathname.replace(/\/[^/]*$/, '');
}

/** A part address of Hexis itself, on this app's own origin (as `headerAddress`); one of the object storage, as it is. */
function onThisOrigin(url: string): string {
  const { pathname } = new URL(url, 'http://app.invalid');
  return pathname.startsWith('/api/agent/uploads/') ? pathname : url;
}

/** The `{ error }` an HTTP refusal carries, or its status when it carries none. */
async function refusalOf(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === 'string' && body.error !== '') return body.error;
  } catch {
    // Not JSON: say what the status says.
  }
  return `The upload was refused (HTTP ${res.status}).`;
}
