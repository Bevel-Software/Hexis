import { randomBytes } from 'node:crypto';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CreateBucketCommand, GetBucketCorsCommand, GetBucketLifecycleConfigurationCommand, ListBucketsCommand, S3Client } from '@aws-sdk/client-s3';
import express from 'express';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eventually } from '../../../__tests__/eventually.js';
import type { IAdminAccessService } from '../../admin/index.js';
import type { Database } from '../../database/index.js';
import { DeploymentSettingsService } from '../deployment-settings.service.js';
import { createSetupRoutes, objectStorageCheck } from '../setup.routes.js';

/**
 * Saving the object storage settings, through the settings route, against a
 * real server that speaks S3: the save sets the bucket's CORS rule and the
 * rule that removes unfinished uploads, and a save the timeout refused before
 * either was sent sets neither. CI starts the server; without `S3_TEST_ENDPOINT` these are skipped.
 *
 * versitygw offers no lifecycle rules, so the address the settings name is a
 * front of it: every request passes to versitygw as it came, except the
 * lifecycle configuration, which the front keeps as S3 would (the XML that
 * was put is the XML that is answered). It also writes down what was asked,
 * and can hold a request.
 */
const ENDPOINT = process.env.S3_TEST_ENDPOINT;
const APP = 'https://app.example.com';
const ENC_KEY = 'kToAi8FXWDpDn3A6yQ/60O39bv05N7XzVOIu/0CJrFc=';

/** A database that stores nothing: the service keeps what it saved in memory. */
const memoryDb = () =>
  ({
    select: () => ({ from: () => Object.assign(Promise.resolve([]), { where: () => Promise.resolve([]) }) }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => Promise.resolve(), onConflictDoNothing: () => Promise.resolve() }) }),
    delete: () => ({ where: () => Promise.resolve() }),
    transaction(run: (tx: unknown) => unknown) {
      return run(this);
    },
  }) as unknown as Database;

describe.skipIf(!ENDPOINT)('saving the object storage settings', () => {
  const servers: Server[] = [];
  const clients: S3Client[] = [];
  afterEach(() => {
    for (const client of clients.splice(0)) client.destroy();
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
  });
  const listening = async (server: Server): Promise<string> => {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const clientOf = (endpoint: string): S3Client => {
    const client = new S3Client({
      region: 'us-east-1',
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: process.env.S3_TEST_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_TEST_SECRET_ACCESS_KEY! },
    });
    clients.push(client);
    return client;
  };

  beforeAll(async () => {
    // The server was started a moment ago: a request that changes nothing waits for it.
    await eventually('the S3 server', () => clientOf(ENDPOINT!).send(new ListBucketsCommand({})).then(() => true, () => false));
  }, 120_000);

  /** The front of versitygw. `asked`: each request as `<method> <sub-resource or "object">`. `hold` keeps the requests it names until `release`. */
  const front = async (hold?: string) => {
    const asked: string[] = [];
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let lifecycle: string | null = null;
    const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const query = new URL(req.url!, 'http://front').searchParams;
      const what = `${req.method} ${['cors', 'lifecycle', 'versions'].find((name) => query.has(name)) ?? 'object'}`;
      asked.push(what);
      if (what === hold) await released;
      if (query.has('lifecycle')) {
        if (req.method === 'PUT') {
          lifecycle = '';
          for await (const chunk of req) lifecycle += String(chunk);
          res.writeHead(200).end();
          return;
        }
        res
          .writeHead(lifecycle === null ? 404 : 200, { 'content-type': 'application/xml' })
          .end(lifecycle ?? '<Error><Code>NoSuchLifecycleConfiguration</Code><Message>none</Message></Error>');
        return;
      }
      const to = new URL(ENDPOINT!);
      const passed = request({ host: to.hostname, port: to.port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      });
      passed.on('error', () => res.destroy());
      req.pipe(passed);
    };
    const address = await listening(createServer((req, res) => void handle(req, res)));
    return { address, asked, release };
  };

  /** Save the settings that name `bucket` at `endpoint`, as an admin's screen does. */
  const save = async (endpoint: string, bucket: string, timeoutMs?: number): Promise<{ status: number; body: { problems?: Record<string, string> } }> => {
    const settings = new DeploymentSettingsService(memoryDb(), ENC_KEY, undefined, { env: {} });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.userEmail = 'root@example.com';
      req.userId = 'user-1';
      next();
    });
    const admin = { isAdmin: async () => true } as IAdminAccessService;
    const check = objectStorageCheck('tenant', APP, timeoutMs);
    app.use('/api', createSetupRoutes(settings, admin, {}, undefined, '', undefined, undefined, undefined, check));
    const res = await fetch(`${await listening(createServer(app))}/api/setup/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        settings: {
          objectStorageBucket: bucket,
          objectStorageEndpoint: endpoint,
          objectStorageAccessKeyId: process.env.S3_TEST_ACCESS_KEY_ID,
          objectStorageSecretAccessKey: process.env.S3_TEST_SECRET_ACCESS_KEY,
        },
      }),
    });
    return { status: res.status, body: (await res.json()) as { problems?: Record<string, string> } };
  };

  const newBucket = async (): Promise<string> => {
    const bucket = `hexis-saved-${randomBytes(6).toString('hex')}`;
    await clientOf(ENDPOINT!).send(new CreateBucketCommand({ Bucket: bucket }));
    return bucket;
  };

  it("sets the CORS rule for the app's address and the rule that removes unfinished uploads", async () => {
    const bucket = await newBucket();
    const s3 = await front();
    const saved = await save(s3.address, bucket);
    expect(saved, JSON.stringify(saved.body)).toMatchObject({ status: 200 });
    const { CORSRules } = await clientOf(ENDPOINT!).send(new GetBucketCorsCommand({ Bucket: bucket }));
    expect(CORSRules).toHaveLength(1);
    expect(CORSRules![0]).toMatchObject({ AllowedOrigins: [APP], ExposeHeaders: ['ETag'] });
    expect(CORSRules![0]!.AllowedMethods).toEqual(expect.arrayContaining(['PUT', 'GET']));
    const { Rules } = await clientOf(s3.address).send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }));
    expect(Rules).toEqual([
      expect.objectContaining({ Status: 'Enabled', Filter: { Prefix: 'tenant/' }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 } }),
    ]);
  }, 60_000);

  // Held while the bucket is still being tried, and held at each read of its rules, which both come before the first is set.
  it.each(['GET object', 'GET cors', 'GET lifecycle'])('sets no rule once the timeout has refused the save (%s held)', async (held) => {
    const bucket = await newBucket();
    const s3 = await front(held);
    const refused = await save(s3.address, bucket, 1_000);
    expect(refused.status).toBe(400);
    expect(refused.body.problems?.objectStorageBucket).toContain('did not answer in time');
    // It was refused where the test means it to be, and not before.
    expect(s3.asked).toContain(held);
    s3.release();
    // The check still clears its own object away; what would follow is asked for right after.
    await eventually('the end of the check', async () => s3.asked.includes('DELETE object'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(s3.asked.filter((one) => one.startsWith('PUT ') && one !== 'PUT object')).toEqual([]);
    if (held === 'GET object') expect(s3.asked).not.toContain('GET cors');
    await expect(clientOf(ENDPOINT!).send(new GetBucketCorsCommand({ Bucket: bucket }))).rejects.toMatchObject({ name: 'NoSuchCORSConfiguration' });
  }, 60_000);
});
