import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { DeploymentSettingsService } from '../../settings/deployment-settings.service.js';
import { AgentDescription } from '../index.js';

/**
 * What an admin tells every connected agent, kept as a deployment setting:
 * `AgentDescription` against the REAL settings service on a scratch
 * Postgres database. Two services on one database stand for two
 * server-workers.
 */
describe.skipIf(!PG_ADMIN_URL)('AgentDescription on the deployment settings', () => {
  let close: (() => Promise<void>) | undefined;
  let settings: DeploymentSettingsService;
  let second: DeploymentSettingsService;
  const key = randomBytes(32).toString('base64');

  beforeEach(async () => {
    const opened = await openMigratedScratchDb('hexis_agent_description');
    close = opened.close;
    settings = new DeploymentSettingsService(opened.db, key, undefined, { env: {} });
    second = new DeploymentSettingsService(opened.db, key, undefined, { env: {} });
    await settings.load();
    await second.load();
  }, PG_TEST_TIMEOUT);
  afterEach(async () => {
    await close?.();
    close = undefined;
  });
  afterAll(() => dropScratchDatabases(), PG_TEST_TIMEOUT);

  it('reads nothing when none is saved; the composer\'s reader answers null', async () => {
    const d = new AgentDescription(settings);
    expect(d.read()).toBe('');
    expect(await d.reader()).toBeNull();
  });

  it('saves the text as written, HTML comments included, and another worker reads it from the database', async () => {
    const d = new AgentDescription(settings);
    const text = 'Acme runs on Hexis.\n<!-- note to self: ask Ana -->\nAsk the sales team first.';
    expect(await d.save(text, null)).toBe('saved');
    expect(d.read()).toBe(text);
    expect(await d.reader()).toBe(text);
    expect(await second.reload('agentDescription')).toBe(text);
    expect(new AgentDescription(second).read()).toBe(text);
  });

  it('with ifMatch: saves when the saved text is still it (trimmed), and answers changed when it is not, writing nothing', async () => {
    const d = new AgentDescription(settings);
    await d.save('First.', null);
    expect(await d.save('Second.', null, '  First.\n')).toBe('saved');
    expect(d.read()).toBe('Second.');
    // Another worker saves meanwhile; this one's editor still holds "Second.".
    expect(await new AgentDescription(second).save('Third.', null, 'Second.')).toBe('saved');
    expect(await d.save('Stale edit.', null, 'Second.')).toBe('changed');
    expect(await second.reload('agentDescription')).toBe('Third.');
    // An editor opened on an empty description, after somebody saved one.
    expect(await d.save('x', null, '')).toBe('changed');
  });

  it('a blank clears the description, with or without ifMatch', async () => {
    const d = new AgentDescription(settings);
    await d.save('Something.', null);
    expect(await d.save('   \n', null, 'Something.')).toBe('saved');
    expect(d.read()).toBe('');
    expect(await d.reader()).toBeNull();
    expect(await second.reload('agentDescription')).toBe('');
  });

  it('over 100,000 characters is too long and saves nothing; exactly 100,000 saves', async () => {
    const d = new AgentDescription(settings);
    await d.save('Kept.', null);
    expect(await d.save('x'.repeat(100_001), null)).toBe('too-long');
    expect(d.read()).toBe('Kept.');
    expect(await d.save('x'.repeat(100_000), null)).toBe('saved');
    expect(d.read()).toHaveLength(100_000);
  });

  describe('importOnce', () => {
    it('copies the former text when nothing is saved, once; a second call never copies, also after a clear', async () => {
      const d = new AgentDescription(settings);
      let asked = 0;
      await d.importOnce(async () => {
        asked += 1;
        return 'From the file.\n';
      });
      expect(asked).toBe(1);
      expect(d.read()).toBe('From the file.');
      expect(await second.reload('agentDescriptionImported')).toBe('true');
      await d.save('', null);
      await d.importOnce(async () => {
        asked += 1;
        return 'Again.';
      });
      expect(asked).toBe(1);
      expect(d.read()).toBe('');
    });

    it('does not replace a description already saved, and takes the claim', async () => {
      const d = new AgentDescription(settings);
      await d.save('Saved already.', null);
      await d.importOnce(async () => 'From the file.');
      expect(d.read()).toBe('Saved already.');
      expect(await second.reload('agentDescriptionImported')).toBe('true');
    });

    it.each([
      ['answers null', async () => null],
      ['answers a blank', async () => '  \n'],
      ['throws', async () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); }],
    ] as Array<[string, () => Promise<string | null>]>)('a former file that %s leaves the description empty and the claim taken', async (_label, former) => {
      const d = new AgentDescription(settings);
      await expect(d.importOnce(former)).resolves.toBeUndefined();
      expect(d.read()).toBe('');
      expect(await second.reload('agentDescriptionImported')).toBe('true');
      let asked = 0;
      await d.importOnce(async () => {
        asked += 1;
        return 'Later.';
      });
      expect(asked).toBe(0);
      expect(d.read()).toBe('');
    });

    it('two workers at once copy once', async () => {
      const asked: string[] = [];
      const former = (who: string) => async () => {
        asked.push(who);
        return `From ${who}.`;
      };
      await Promise.all([
        new AgentDescription(settings).importOnce(former('one')),
        new AgentDescription(second).importOnce(former('two')),
      ]);
      expect(asked).toHaveLength(1);
      expect(await settings.reload('agentDescription')).toBe(`From ${asked[0]}.`);
      expect(await second.reload('agentDescription')).toBe(`From ${asked[0]}.`);
    });
  });

  // Two admins whose editors were opened on the same text save at once: the
  // check (`reload`) and the write (`record`) are two statements, so both pass
  // the check and the later write wins. Accepted by the lead as it is (rare,
  // and closing it would take a compare-and-swap on the raw stored value).
  it('two saves at once with the same ifMatch both answer saved, and the saved text is one of the two', async () => {
    await new AgentDescription(settings).save('Base.', null);
    await second.reload('agentDescription');
    const results = await Promise.all([
      new AgentDescription(settings).save('From one.', null, 'Base.'),
      new AgentDescription(second).save('From two.', null, 'Base.'),
    ]);
    expect(results).toEqual(['saved', 'saved']);
    expect(['From one.', 'From two.']).toContain(await settings.reload('agentDescription'));
  });
});
