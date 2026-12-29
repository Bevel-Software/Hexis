import { createHash } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { PART_BYTES, S3ObjectStore, type S3Config } from '../index.js';

/**
 * How a file is put in parts, against a stand-in for the service that
 * records what it was sent. The same against a real server that speaks S3 is
 * in `s3-object-store.s3.test.ts`.
 */
const CONFIG: S3Config = { bucket: 'files', prefix: 'tenant/', region: 'us-east-1', forcePathStyle: true };
const MB = 1024 * 1024;

interface Sent {
  name: string;
  input: Record<string, unknown>;
}

/** A service that takes every command, and answers each part with a name of its own. `refuse`: the command it fails. */
const service = (refuse?: (sent: Sent) => boolean) => {
  const sent: Sent[] = [];
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const one = { name: command.constructor.name, input: command.input };
      // What a part held when it was sent: the store may reuse nothing of it afterwards.
      if (one.name === 'UploadPartCommand') one.input = { ...one.input, Body: Buffer.from(one.input.Body as Buffer) };
      sent.push(one);
      if (refuse?.(one)) throw new Error(`the service refused ${one.name}`);
      if (one.name === 'CreateMultipartUploadCommand') return { UploadId: 'upload-1' };
      if (one.name === 'UploadPartCommand') return { ETag: `"part-${String(one.input.PartNumber)}"` };
      if (one.name === 'CompleteMultipartUploadCommand') return { VersionId: 'v-joined' };
      if (one.name === 'PutObjectCommand') return { VersionId: 'v-put' };
      return {};
    },
  };
  return { sent, store: new S3ObjectStore(CONFIG, client as unknown as S3Client) };
};

/** `total` bytes in pieces of `piece`, each piece filled with its own number; `failAfter`: the body breaks once that many came. */
async function* pieces(total: number, piece: number, failAfter?: number): AsyncGenerator<Buffer> {
  for (let at = 0, n = 0; at < total; at += piece, n++) {
    if (failAfter !== undefined && at >= failAfter) throw new Error('the connection broke');
    yield Buffer.alloc(Math.min(piece, total - at), n % 251);
  }
}

const hashOf = async (body: AsyncIterable<Buffer>): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of body) hash.update(chunk);
  return hash.digest('hex');
};

describe('a file put as it arrives', () => {
  it('is sent in parts of 16 MB, each once and in order, and joined when the last one arrived', async () => {
    const { sent, store } = service();
    const size = 40 * MB + 5;
    // Pieces that do not line up with the parts: a part is cut out of several, and one piece goes into two.
    expect(await store.putFrom('space/file/state', pieces(size, 3 * MB + 7), size)).toEqual({ version: 'v-joined' });
    expect(sent.map((one) => one.name)).toEqual([
      'CreateMultipartUploadCommand',
      'UploadPartCommand',
      'UploadPartCommand',
      'UploadPartCommand',
      'CompleteMultipartUploadCommand',
    ]);
    expect(sent[0]!.input).toMatchObject({ Bucket: 'files', Key: 'tenant/space/file/state' });
    const parts = sent.filter((one) => one.name === 'UploadPartCommand');
    expect(parts.map((one) => one.input.PartNumber)).toEqual([1, 2, 3]);
    expect(parts.map((one) => (one.input.Body as Buffer).byteLength)).toEqual([PART_BYTES, PART_BYTES, size - 2 * PART_BYTES]);
    expect(parts.every((one) => one.input.UploadId === 'upload-1' && one.input.ContentLength === (one.input.Body as Buffer).byteLength)).toBe(true);
    // The parts, end to end, are the file.
    const joined = createHash('sha256');
    for (const one of parts) joined.update(one.input.Body as Buffer);
    expect(joined.digest('hex')).toBe(await hashOf(pieces(size, 3 * MB + 7)));
    expect(sent[4]!.input).toMatchObject({
      UploadId: 'upload-1',
      MultipartUpload: { Parts: [1, 2, 3].map((n) => ({ ETag: `"part-${n}"`, PartNumber: n })) },
    });
  });

  it('is one plain put when it is one part or less, and when it is empty', async () => {
    const small = service();
    expect(await small.store.putFrom('space/small', pieces(PART_BYTES, MB), PART_BYTES)).toEqual({ version: 'v-put' });
    expect(small.sent.map((one) => one.name)).toEqual(['PutObjectCommand']);
    expect((small.sent[0]!.input.Body as Buffer).byteLength).toBe(PART_BYTES);
    const empty = service();
    await empty.store.putFrom('space/empty', pieces(0, MB), 0);
    expect(empty.sent.map((one) => [one.name, (one.input.Body as Buffer).byteLength])).toEqual([['PutObjectCommand', 0]]);
  });

  it('takes larger parts for a file that would need more parts than a service takes', async () => {
    const { sent, store } = service();
    // Announced as 320 GB: 10,000 parts of 16 MB would not hold it, so a part is 32 MB.
    const announced = 20_000 * PART_BYTES;
    await store.putFrom('space/huge', pieces(70 * MB, 8 * MB), announced);
    const parts = sent.filter((one) => one.name === 'UploadPartCommand');
    expect(parts.map((one) => (one.input.Body as Buffer).byteLength)).toEqual([32 * MB, 32 * MB, 6 * MB]);
  });

  it('is no object when its bytes stop coming: the parts sent are dropped, and the failure is the sender’s', async () => {
    const { sent, store } = service();
    await expect(store.putFrom('space/broken', pieces(60 * MB, MB, 40 * MB), 60 * MB)).rejects.toThrow('the connection broke');
    expect(sent.map((one) => one.name)).toEqual([
      'CreateMultipartUploadCommand',
      'UploadPartCommand',
      'UploadPartCommand',
      'AbortMultipartUploadCommand',
    ]);
    expect(sent[3]!.input).toMatchObject({ Key: 'tenant/space/broken', UploadId: 'upload-1' });
  });

  it('is no object when the service refuses a part or the joining, and nothing is put when the bytes fail before a part is full', async () => {
    const part = service((one) => one.name === 'UploadPartCommand' && one.input.PartNumber === 2);
    await expect(part.store.putFrom('space/refused', pieces(40 * MB, MB), 40 * MB)).rejects.toThrow('refused UploadPartCommand');
    expect(part.sent.at(-1)!.name).toBe('AbortMultipartUploadCommand');
    expect(part.sent.some((one) => one.name === 'CompleteMultipartUploadCommand')).toBe(false);
    const joining = service((one) => one.name === 'CompleteMultipartUploadCommand');
    await expect(joining.store.putFrom('space/unjoined', pieces(20 * MB, MB), 20 * MB)).rejects.toThrow('refused CompleteMultipartUploadCommand');
    expect(joining.sent.at(-1)!.name).toBe('AbortMultipartUploadCommand');
    const early = service();
    await expect(early.store.putFrom('space/early', pieces(40 * MB, MB, 2 * MB), 40 * MB)).rejects.toThrow('the connection broke');
    expect(early.sent).toEqual([]);
  });

  it('removes one version for good when told which', async () => {
    const { sent, store } = service();
    await store.remove('space/file/state', 'v7');
    await store.remove('space/file/state');
    expect(sent.map((one) => [one.name, one.input.VersionId])).toEqual([
      ['DeleteObjectCommand', 'v7'],
      ['DeleteObjectCommand', undefined],
    ]);
  });
});
