import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  DeploymentSettingsService,
  SettingsValidationError,
  CORE_SETTINGS,
  LEGACY_LAYOUT_ENV_VARS,
  retireMergedBranchesOn,
  parseToolReadOnlyOverrides,
  SETTINGS_CHANGED,
} from '../deployment-settings.service.js';
import { MemorySignalHub } from '../../../__tests__/memory-signal-hub.js';
import type { Database } from '../../database/index.js';
import { ToolReadOnlyHints, ToolRegistry } from '../../tool-registry/index.js';
import { toolDef } from '../../tool-helpers/index.js';

const ENC_KEY = randomBytes(32).toString('base64');

/**
 * An in-memory stand-in for the one table this service owns. Enough of the
 * drizzle surface to exercise load/save round-trips without a live Postgres —
 * the SQL itself is one insert with an upsert target, which the migration
 * covers.
 */
function makeDb() {
  const rows: { key: string; value: string; encrypted: boolean }[] = [];
  const db = {
    // `select … from` is every row; `… where key = ?` (a `reload`) is that key's.
    select: () => ({
      from: () =>
        Object.assign(Promise.resolve(rows.map((r) => ({ ...r }))), {
          where: (predicate: unknown) => {
            const [key] = boundParams(predicate);
            return Promise.resolve(rows.filter((r) => r.key === key).map((r) => ({ ...r })));
          },
        }),
    }),
    insert: () => ({
      values: (v: { key: string; value: string; encrypted: boolean }) => ({
        onConflictDoUpdate: () => {
          const existing = rows.find((r) => r.key === v.key);
          if (existing) Object.assign(existing, v);
          else rows.push({ key: v.key, value: v.value, encrypted: v.encrypted });
          return Promise.resolve();
        },
        onConflictDoNothing: () => ({
          returning: () => {
            if (rows.some((r) => r.key === v.key)) return Promise.resolve([]);
            rows.push({ key: v.key, value: v.value, encrypted: v.encrypted });
            return Promise.resolve([{ key: v.key }]);
          },
        }),
      }),
    }),
    // `delete … where … returning` / `update … set … where … returning`: the
    // conditional swap. The fake applies the one predicate the service sends,
    // key AND value, by reading the bound parameters off the drizzle `where`.
    delete: () => ({
      where: (predicate: unknown) => {
        // `delete … where key = ?` (a clear) removes that key's row. The
        // conditional swap below binds a value too, and removes in `returning`.
        const bound = boundParams(predicate);
        if (bound.length === 1) {
          const at = rows.findIndex((r) => r.key === bound[0]);
          if (at !== -1) rows.splice(at, 1);
        }
        const done = Promise.resolve();
        return Object.assign(done, {
          returning: () => {
            const [key, value] = boundParams(predicate);
            const at = rows.findIndex((r) => r.key === key && r.value === value);
            if (at === -1) return Promise.resolve([]);
            rows.splice(at, 1);
            return Promise.resolve([{ key }]);
          },
        });
      },
    }),
    update: () => ({
      set: (v: { value: string }) => ({
        where: (predicate: unknown) => ({
          returning: () => {
            const [key, value] = boundParams(predicate);
            const row = rows.find((r) => r.key === key && r.value === value);
            if (!row) return Promise.resolve([]);
            row.value = v.value;
            return Promise.resolve([{ key }]);
          },
        }),
      }),
    }),
  } as unknown as Database;
  return { db, rows };
}

/** The parameters a drizzle predicate binds, in order — what the fake table matches on. */
function boundParams(predicate: unknown): unknown[] {
  return new PgDialect().sqlToQuery(predicate as SQL).params;
}

let saved: NodeJS.ProcessEnv;
beforeEach(() => {
  saved = { ...process.env };
  for (const def of CORE_SETTINGS) if (def.envVar) delete process.env[def.envVar];
  // Retired, and so no longer in the catalogue — but a test about the import
  // has to start from a process that is not already carrying one.
  for (const envVar of Object.values(LEGACY_LAYOUT_ENV_VARS)) delete process.env[envVar];
  delete process.env.GITHUB_TOKEN;
});
afterEach(() => {
  process.env = saved;
});

describe('DeploymentSettingsService — precedence', () => {
  /**
   * The rule the whole design rests on: a stored row is a FALLBACK for a
   * variable nobody set, never an override of one they did. It is what lets an
   * existing deployment adopt this table with no behaviour change, and what
   * stops a value typed into a browser outranking the infrastructure config
   * someone is reviewing in a repo.
   */
  it('lets the environment win over a stored value', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ kbRepoUrl: 'https://example.com/stored.git' }, null);

    process.env.KB_REPO_URL = 'https://example.com/from-env.git';
    expect(settings.resolve('kbRepoUrl')).toBe('https://example.com/from-env.git');
    expect(settings.sourceOf('kbRepoUrl')).toBe('env');

    delete process.env.KB_REPO_URL;
    expect(settings.resolve('kbRepoUrl')).toBe('https://example.com/stored.git');
    expect(settings.sourceOf('kbRepoUrl')).toBe('stored');
  });

  /**
   * Refused, not silently accepted. Storing it would write a row that can never
   * take effect, and leave the screen implying it had.
   */
  it('refuses to store a setting the environment already supplies', async () => {
    process.env.KB_REPO_URL = 'https://example.com/from-env.git';
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await expect(
      settings.save({ kbRepoUrl: 'https://example.com/other.git' }, null),
    ).rejects.toBeInstanceOf(SettingsValidationError);
  });
});

describe('DeploymentSettingsService — a blank that means the default', () => {
  /**
   * The rule everywhere else: a blank field leaves a setting alone. The Audit
   * log's retention window is the exception that declares itself — its
   * readers already treat "unset" as the default, so clearing the field is
   * the one way back to that default, and a blank saves as a clear.
   */
  it('clears a blank-means-default setting on a blank save and leaves every other blank alone', async () => {
    const { db, rows } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ auditRetentionDays: '30', kbRepoUrl: 'https://example.com/stored.git' }, null);
    expect(settings.resolve('auditRetentionDays')).toBe('30');

    await settings.save({ auditRetentionDays: '', kbRepoUrl: '' }, null);

    expect(settings.resolve('auditRetentionDays')).toBe('');
    expect(settings.sourceOf('auditRetentionDays')).toBe('unset');
    // The repository address was blank too, and blank still means "leave it".
    expect(settings.resolve('kbRepoUrl')).toBe('https://example.com/stored.git');
    expect(rows.some((r) => r.key === 'kbRepoUrl')).toBe(true);
  });

  it('holds the retention window to the same rule on save as the runtime reader does', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    for (const bad of ['1.5', 'lots', 'ten days']) {
      await expect(settings.save({ auditRetentionDays: bad }, null)).rejects.toBeInstanceOf(SettingsValidationError);
    }
    // A number of days, or zero / negative for "forever" — the reader's rule.
    for (const ok of ['3650', '0', '-1', '99999']) {
      await expect(settings.save({ auditRetentionDays: ok }, null)).resolves.toBeDefined();
    }
  });
});

describe('DeploymentSettingsService — the leftover-branch cleanup switch', () => {
  /**
   * On by default; an admin switches it off on the Deployment page, and the
   * environment variable wins over the page, as for every setting.
   */
  it('is on by default, off once saved as false, and on again when cleared — after a reload too', async () => {
    const { db, rows } = makeDb();
    // Clearing deletes the row: the fake does so for real, so a reload proves it.
    (db as unknown as { delete: () => unknown }).delete = () => ({
      where: () => {
        const at = rows.findIndex((r) => r.key === 'retireMergedBranches');
        if (at >= 0) rows.splice(at, 1);
        return Promise.resolve();
      },
    });
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    const on = (s: DeploymentSettingsService) => retireMergedBranchesOn(s.resolve('retireMergedBranches'));
    const reloaded = async () => {
      const fresh = new DeploymentSettingsService(db, ENC_KEY);
      await fresh.load();
      return fresh;
    };
    expect(on(settings)).toBe(true);
    await settings.save({ retireMergedBranches: 'false' }, null);
    expect(on(settings)).toBe(false);
    expect(on(await reloaded())).toBe(false);
    await settings.save({ retireMergedBranches: '' }, null);
    expect(on(settings)).toBe(true);
    expect(rows.some((r) => r.key === 'retireMergedBranches')).toBe(false);
    expect(on(await reloaded())).toBe(true);
  });

  it('lets RETIRE_MERGED_BRANCHES win over the page', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ retireMergedBranches: 'true' }, null);
    process.env.RETIRE_MERGED_BRANCHES = 'false';
    expect(settings.sourceOf('retireMergedBranches')).toBe('env');
    expect(retireMergedBranchesOn(settings.resolve('retireMergedBranches'))).toBe(false);
  });

  it('saves only true or false, and reads the ways a person writes "off" as off', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await expect(settings.save({ retireMergedBranches: 'maybe' }, null)).rejects.toBeInstanceOf(SettingsValidationError);
    for (const off of ['false', 'FALSE', '0', 'off', 'no']) expect(retireMergedBranchesOn(off), off).toBe(false);
    for (const on of ['', 'true', '1', 'yes']) expect(retireMergedBranchesOn(on), on).toBe(true);
  });
});

describe('DeploymentSettingsService — secrets', () => {
  it('stores the token as ciphertext and reads it back', async () => {
    const { db, rows } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ gitToken: 'ghp_verysecret' }, null);

    const row = rows.find((r) => r.key === 'gitToken');
    expect(row?.encrypted).toBe(true);
    expect(row?.value).not.toContain('ghp_verysecret');

    // A fresh instance decrypts from the same rows — the round trip, not just
    // the in-memory cache.
    const reloaded = new DeploymentSettingsService(db, ENC_KEY);
    await reloaded.load();
    expect(reloaded.resolve('gitToken')).toBe('ghp_verysecret');
  });

  it('never puts a secret value in what the screen is sent', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ gitToken: 'ghp_verysecret' }, null);

    const described = settings.describe();
    expect(JSON.stringify(described)).not.toContain('ghp_verysecret');
    const token = described.find((s) => s.key === 'gitToken');
    // Configured is all a client learns — enough to render "replace it?".
    expect(token).toMatchObject({ secret: true, configured: true });
    expect(token).not.toHaveProperty('value');
  });

  it('keeps a stored token out of the process environment: git reads it per call', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ gitToken: 'ghp_fromsetup' }, null);
    expect(process.env.GITHUB_TOKEN).toBeUndefined();
    expect(settings.resolve('gitToken')).toBe('ghp_fromsetup');
  });

  it('refuses to store a secret with no encryption key rather than writing plaintext', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, '');
    await expect(settings.save({ gitToken: 'ghp_verysecret' }, null)).rejects.toBeInstanceOf(
      SettingsValidationError,
    );
  });

  /**
   * A rotated or mistyped key must not stop the server booting — the screen
   * where it gets fixed is on the other side of that boot.
   */
  it('survives an undecryptable row instead of failing to start', async () => {
    const { db, rows } = makeDb();
    rows.push({ key: 'gitToken', value: 'not-a-valid-blob', encrypted: true });
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(settings.load()).resolves.toBeUndefined();
    expect(settings.resolve('gitToken')).toBe('');
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('DeploymentSettingsService — KB layout', () => {
  it('resolves the four names to their defaults when nothing names them', () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    expect(settings.resolveKbLayout()).toEqual({
      knowledgeBaseDir: 'KnowledgeBase',
      skillsDir: 'Skills',
      pluginsDir: 'Plugins',
      agentsFile: 'AGENTS.md',
    });
  });

  /**
   * The checkout folder may not be named like a repository root: every path
   * under that root would then read as the checkout itself. Setup applies a
   * saved layout to the running process without a restart, so the collision
   * has to be refused at save time, whichever side of it the operator typed.
   */
  it('refuses a layout root named like the checkout folder, and a checkout folder named like a root', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    // The knowledge root renamed onto the checkout's default name.
    await expect(settings.save({ knowledgeBaseDir: 'knowledge-base' }, null)).rejects.toMatchObject({
      problems: { knowledgeBaseDir: expect.stringContaining('knowledgeBaseDir ("knowledge-base")') },
    });
    // The checkout renamed onto the knowledge root's name, in another case.
    await expect(settings.save({ kbDirName: 'knowledgebase' }, null)).rejects.toMatchObject({
      problems: { kbDirName: expect.stringContaining('knowledgeBaseDir ("KnowledgeBase")') },
    });
    // Nothing was written by either refusal, and an unrelated rename still lands.
    expect(settings.resolveKbLayout().knowledgeBaseDir).toBe('KnowledgeBase');
    await expect(settings.save({ kbDirName: 'checkout' }, null)).resolves.toBeTruthy();
  });

  /**
   * The layout is entered in the app and nowhere else now. A variable still
   * sitting in the environment cannot outrank the saved answer, and cannot
   * lock the field the way an environment-backed setting does.
   */
  it('ignores the environment for the four layout names', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ skillsDir: 'skills', pluginsDir: 'plugins' }, null);
    process.env.KB_SKILLS_DIR = 'capabilities';
    expect(settings.resolveKbLayout()).toMatchObject({ skillsDir: 'skills' });
    expect(settings.sourceOf('skillsDir')).toBe('stored');
    // Not locked: the field stays editable in the app, and a save of it is
    // accepted rather than refused as 'set by the environment'.
    await expect(settings.save({ skillsDir: 'abilities' }, null)).resolves.toBeTruthy();
    expect(settings.resolveKbLayout().skillsDir).toBe('abilities');
    // The catalogue no longer advertises a variable for them at all.
    const described = settings.describe().find((d) => d.key === 'skillsDir');
    expect(described?.envVar).toBeUndefined();
    expect(described?.source).toBe('stored');
  });

  /**
   * The upgrade path for a deployment that set the roots in its environment:
   * one import, then the environment is over.
   */
  describe('the one-time import of the retired layout variables', () => {
    it('saves a still-set variable when nothing is saved, and says the variable can go', async () => {
      const { db, rows } = makeDb();
      const settings = new DeploymentSettingsService(db, ENC_KEY);
      await settings.load();
      process.env.KB_PLUGINS_DIR = 'plugins';
      const noted = vi.spyOn(console, 'log').mockImplementation(() => {});
      await settings.importLegacyLayoutEnv();
      expect(rows).toContainEqual(expect.objectContaining({ key: 'pluginsDir', value: 'plugins' }));
      // The layout is unchanged by the import — that is the whole point.
      expect(settings.resolveKbLayout().pluginsDir).toBe('plugins');
      expect(noted.mock.calls.flat().join(' ')).toMatch(/KB_PLUGINS_DIR[\s\S]*can be removed/);
      noted.mockRestore();
    });

    it('keeps a differing saved value and warns that the variable is ignored', async () => {
      const { db, rows } = makeDb();
      const settings = new DeploymentSettingsService(db, ENC_KEY);
      await settings.save({ pluginsDir: 'Plugins' }, null);
      process.env.KB_PLUGINS_DIR = 'plugins';
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await settings.importLegacyLayoutEnv();
      expect(settings.resolveKbLayout().pluginsDir).toBe('Plugins');
      expect(rows.filter((r) => r.key === 'pluginsDir')).toEqual([
        expect.objectContaining({ value: 'Plugins' }),
      ]);
      expect(warned.mock.calls.flat().join(' ')).toMatch(/KB_PLUGINS_DIR is ignored/);
      warned.mockRestore();
    });

    it('does nothing at all when no variable is set', async () => {
      const { db, rows } = makeDb();
      const settings = new DeploymentSettingsService(db, ENC_KEY);
      await settings.load();
      await settings.importLegacyLayoutEnv();
      expect(rows).toHaveLength(0);
      expect(settings.resolveKbLayout()).toMatchObject({ pluginsDir: 'Plugins', skillsDir: 'Skills' });
    });
  });

  /**
   * The guide's name was a setting while the guide was written to disk. It is
   * gone: the setup screen no longer offers it, a save naming it is refused
   * as unknown, and the guide is read as `AGENTS.md` on every deployment
   * whatever a deployment saved before.
   */
  it('knows no guide name any more: a save naming one is refused, and the layout always says AGENTS.md', async () => {
    const { db, rows } = makeDb();
    // The row a deployment saved while the setting existed is still in its
    // database. It is loaded like any other row, and changes nothing.
    rows.push({ key: 'agentsFile', value: 'HEXIS.md', encrypted: false });
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.load();
    expect(settings.resolveKbLayout().agentsFile).toBe('AGENTS.md');
    await expect(settings.save({ agentsFile: 'HEXIS.md' }, null)).rejects.toMatchObject({
      problems: { agentsFile: 'Unknown setting.' },
    });
    await expect(settings.save({ agentsFile: 'HEXIS.md' }, null, 'deployment')).rejects.toMatchObject({
      problems: { agentsFile: 'Unknown setting.' },
    });
    expect(settings.resolveKbLayout().agentsFile).toBe('AGENTS.md');
    expect(settings.describe().map((s) => s.key)).not.toContain('agentsFile');
  });

  /**
   * A restart is owed for a CHANGE, and saving what a deployment is already
   * running on is not one. A root name means something while unset — the
   * default — so the first save of that same answer changes nothing the
   * process would pick up at a restart.
   */
  it('owes no restart for saving the value an unset setting already meant', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    expect((await settings.save({ skillsDir: 'Skills' }, null)).restartKeys).not.toContain('skillsDir');
    // Renaming it from there IS a change, and still reports one.
    expect((await settings.save({ skillsDir: 'Abilities' }, null)).restartKeys).toContain('skillsDir');
  });

  /**
   * The trio rule is judged on the layout the save WOULD produce: a plugins
   * folder renamed to collide with the skills folder already in effect is a
   * collision even though the batch names only one of them.
   */
  it('refuses two roots that share a name, case-insensitively', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await expect(settings.save({ pluginsDir: 'skills' }, null)).rejects.toBeInstanceOf(
      SettingsValidationError,
    );
    await expect(settings.save({ pluginsDir: 'SKILLS' }, null)).rejects.toBeInstanceOf(
      SettingsValidationError,
    );
    await expect(
      settings.save({ knowledgeBaseDir: 'Content', skillsDir: 'content' }, null),
    ).rejects.toBeInstanceOf(SettingsValidationError);
  });

  it('refuses a root that is not a single plain folder name', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    for (const bad of ['a/b', '..', '.hidden', 'x\\y']) {
      await expect(settings.save({ skillsDir: bad }, null)).rejects.toBeInstanceOf(
        SettingsValidationError,
      );
    }
  });

  it('marks a layout change as restart-to-apply', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    const { restartRequired } = await settings.save({ pluginsDir: 'Bundles' }, null);
    expect(restartRequired).toBe(true);
  });
});

describe('DeploymentSettingsService — validation', () => {
  it('rejects the whole batch when one field is wrong', async () => {
    const { db, rows } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await expect(
      settings.save({ kbRepoUrl: 'not-a-url', gitToken: 'ghp_ok' }, null),
    ).rejects.toBeInstanceOf(SettingsValidationError);
    // Nothing written: a URL saved without its token is a deployment that
    // fails at the first clone.
    expect(rows).toHaveLength(0);
  });

  it('rejects a non-https remote', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await expect(
      settings.save({ kbRepoUrl: 'git@github.com:acme/kb.git' }, null),
    ).rejects.toThrow(/Invalid settings/);
  });

  it('rejects a directory name that could escape the workspace', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await expect(settings.save({ kbDirName: '../elsewhere' }, null)).rejects.toThrow(
      /Invalid settings/,
    );
  });

  it('rejects a directory name carrying a line break, which every path is prefixed with', async () => {
    // The name is joined onto every workspace-relative path, and a line break
    // in a path is a separator to git's `cat-file --batch` — so a name
    // carrying one would make the normaliser emit a path it refuses from a
    // caller. Refused where the name is SET, which is here and at boot.
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    for (const bad of ['kb\nname', 'kb\rname', 'kb\u0000name', 'kb\u007Fname']) {
      await expect(settings.save({ kbDirName: bad }, null), bad).rejects.toThrow(
        /Invalid settings/,
      );
    }
    // The ordinary name beside them, so the rule is not simply refusing both.
    await expect(settings.save({ kbDirName: 'company-brain' }, null)).resolves.toBeTruthy();
  });

  it('rejects a username that would break out of the credential-helper snippet', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await expect(settings.save({ gitUsername: 'x"; rm -rf /; #' }, null)).rejects.toThrow(
      /Invalid settings/,
    );
  });

  /**
   * A blank field means "leave it alone". Treating it as a delete would let a
   * stray Enter on a half-filled form unconfigure a running deployment.
   */
  it('treats a blank field as no change, not as an erase', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ gitToken: 'ghp_keepme' }, null);
    await settings.save({ gitToken: '   ' }, null);
    expect(settings.resolve('gitToken')).toBe('ghp_keepme');
  });

  /**
   * The branch pair is the one rule no per-field check can express: the default
   * has to appear in the protected list, so each name is only valid in the
   * other's company. If it were not checked, the pair would be rejected far
   * later — by `configureBranchModel` at the NEXT BOOT, which is a deployment
   * that saved successfully and then would not start.
   */
  it('refuses a default branch that is not in the protected list', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await expect(
      settings.save({ defaultBranch: 'main', protectedBranches: 'release' }, null),
    ).rejects.toBeInstanceOf(SettingsValidationError);
  });

  it('accepts a pair that agrees', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ defaultBranch: 'main', protectedBranches: 'main, release' }, null);
    expect(settings.resolve('defaultBranch')).toBe('main');
  });

  /**
   * Judged on the model the save WOULD produce, not on the input: setting one
   * half against an existing other half has to be checked against the result.
   */
  it('checks a half-save against what is already in effect', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ defaultBranch: 'main', protectedBranches: 'main' }, null);
    // Narrowing the protected list to one that excludes the standing default.
    await expect(settings.save({ protectedBranches: 'release' }, null)).rejects.toBeInstanceOf(
      SettingsValidationError,
    );
    // …and the other way: a default that the standing list does cover.
    await settings.save({ protectedBranches: 'main, release' }, null);
    await expect(settings.save({ defaultBranch: 'release' }, null)).resolves.toBeTruthy();
  });

  it('seals the SSO client secret like the git token', async () => {
    const { db, rows } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.save({ oidcClientSecret: 'sso-very-secret' }, null);
    expect(rows.find((r) => r.key === 'oidcClientSecret')?.encrypted).toBe(true);
    expect(JSON.stringify(settings.describe())).not.toContain('sso-very-secret');
  });

  it('reports a restart only for a setting a running server cannot pick up', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    const live = await settings.save({ kbRepoUrl: 'https://example.com/kb.git' }, null);
    expect(live.restartRequired).toBe(false);
    const staged = await settings.save({ kbDirName: 'company-brain' }, null);
    expect(staged.restartRequired).toBe(true);
  });

  /** The OIDC provider reads these on every sign-in, so saving them owes no restart. */
  it('never asks for a restart for the single sign-on settings', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    const sso = await settings.save(
      {
        oidcIssuerUrl: 'https://idp.example.com',
        oidcClientId: 'hexis',
        oidcClientSecret: 'sso-very-secret',
        oidcScopes: 'openid email',
        oidcProviderLabel: 'Company SSO',
      },
      null,
    );
    expect(sso).toEqual({ restartRequired: false, restartKeys: [] });
    const changed = await settings.save(
      { oidcIssuerUrl: 'https://other-idp.example.com', oidcProviderLabel: 'Acme login' },
      null,
    );
    expect(changed.restartRequired).toBe(false);
    // …while one that genuinely needs it, saved alongside, still says so.
    const mixed = await settings.save(
      { oidcClientId: 'hexis-2', allowedEmailDomains: 'example.com' },
      null,
    );
    expect(mixed.restartKeys).toEqual(['allowedEmailDomains']);
    expect(
      settings.describe().filter((s) => s.key.startsWith('oidc') && s.restartToApply),
    ).toEqual([]);
  });
});

describe('DeploymentSettingsService — an environment of its own', () => {
  it('resolves the env-first layer from the environment it was given, not the process\'s', async () => {
    process.env.KB_REPO_URL = 'https://host.example/leaks-into-every-tenant.git';
    const { db } = makeDb();
    const own = new DeploymentSettingsService(db, ENC_KEY, undefined, {
      env: { KB_REPO_URL: 'https://github.com/acme/kb.git', GIT_USERNAME: 'oauth2' },
    });
    await own.load();
    expect(own.resolve('kbRepoUrl')).toBe('https://github.com/acme/kb.git');
    expect(own.sourceOf('kbRepoUrl')).toBe('env');
    expect(own.resolve('gitUsername')).toBe('oauth2');
    // What the given environment leaves out is not taken from the process either.
    expect(own.resolve('gitToken')).toBe('');
    expect(own.sourceOf('gitToken')).toBe('unset');
    // A service built without one keeps reading the process, as before.
    const shared = new DeploymentSettingsService(db, ENC_KEY);
    await shared.load();
    expect(shared.resolve('kbRepoUrl')).toBe('https://host.example/leaks-into-every-tenant.git');
  });
});

describe('DeploymentSettingsService — recordIfAbsent', () => {
  /**
   * The claim a once-only flow rests on: the row is the lock, and the
   * database — shared by every replica — lets exactly one insert through.
   */
  it('claims a setting once, and tells the second caller it was not theirs', async () => {
    const { db, rows } = makeDb();
    const one = new DeploymentSettingsService(db, ENC_KEY);
    const two = new DeploymentSettingsService(db, ENC_KEY);
    await one.load();
    await two.load();

    expect(await one.recordIfAbsent('starterPack', 'sales', 'u-ada')).toBe(true);
    expect(await two.recordIfAbsent('starterPack', 'none', 'u-bo')).toBe(false);

    expect(rows.filter((r) => r.key === 'starterPack')).toEqual([{ key: 'starterPack', value: 'sales', encrypted: false }]);
    expect(one.resolve('starterPack')).toBe('sales');
    // The loser's cache was not touched: it reads the winner's row on its next `reload`.
    expect(two.resolve('starterPack')).toBe('');
  });

  it('is no claim at all with a blank value, which would be a clear', async () => {
    const { db, rows } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.load();
    expect(await settings.recordIfAbsent('starterPack', '', null)).toBe(false);
    expect(rows).toEqual([]);
  });

  /**
   * The conditional swap the claim flows rest on: a value is replaced, or
   * removed, only while it still reads what the caller saw — so two
   * replicas acting on one read cannot both succeed.
   */
  it('swaps a value only while it still reads what was expected, and removes it the same way', async () => {
    const { db, rows } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.load();
    expect(await settings.recordIfAbsent('starterPackClaim', 'u-a 1', 'u-a')).toBe(true);

    // The value moved under the second caller: refused, untouched.
    expect(await settings.swapIfValue('starterPackClaim', 'u-z 0', 'u-b 2', 'u-b')).toBe(false);
    expect(await settings.swapIfValue('starterPackClaim', 'u-a 1', 'u-b 2', 'u-b')).toBe(true);
    expect(rows.find((r) => r.key === 'starterPackClaim')?.value).toBe('u-b 2');
    expect(settings.resolve('starterPackClaim')).toBe('u-b 2');

    // A release names its own claim: the holder's row stays for a stale one.
    expect(await settings.swapIfValue('starterPackClaim', 'u-a 1', null, null)).toBe(false);
    expect(rows.find((r) => r.key === 'starterPackClaim')?.value).toBe('u-b 2');
    expect(await settings.swapIfValue('starterPackClaim', 'u-b 2', null, null)).toBe(true);
    expect(rows.find((r) => r.key === 'starterPackClaim')).toBeUndefined();
    expect(settings.resolve('starterPackClaim')).toBe('');
  });
});

describe('DeploymentSettingsService — the read-only overrides', () => {
  /** A registry with one reader and one writer, as the Tools page would show them. */
  function registry(): ToolRegistry {
    const r = new ToolRegistry();
    const inputs = { type: 'object', properties: {} } as const;
    r.registerExternalTool(toolDef({ name: 'read_file', description: 'r', path: '/api/agent/tools/read_file', inputs }));
    r.registerExternalTool(
      toolDef({ name: 'write_file', description: 'w', path: '/api/agent/tools/write_file', inputs, tags: ['write'] }),
    );
    return r;
  }

  it('survives a restart: a new process over the same table reads the override back', async () => {
    const { db, rows } = makeDb();
    const before = new DeploymentSettingsService(db, ENC_KEY);
    await before.load();
    await new ToolReadOnlyHints(registry(), before).set('write_file', true, '00000000-0000-4000-8000-00000000000a');
    expect(rows.find((r) => r.key === 'toolReadOnlyOverrides')?.value).toBe('{"write_file":true}');

    const after = new DeploymentSettingsService(db, ENC_KEY);
    await after.load();
    const hints = new ToolReadOnlyHints(registry(), after);
    expect((await hints.describe()).find((e) => e.name === 'write_file')).toMatchObject({ override: true, readOnly: true });

    // And the reset removes the row, every tool back on its built-in value.
    await hints.set('write_file', null, '00000000-0000-4000-8000-00000000000a');
    expect(rows.find((r) => r.key === 'toolReadOnlyOverrides')).toBeUndefined();
  });

  it('is read per use, so a change written by another replica is in the next answer', async () => {
    const { db } = makeDb();
    const one = new DeploymentSettingsService(db, ENC_KEY);
    const two = new DeploymentSettingsService(db, ENC_KEY);
    await one.load();
    await two.load();
    await new ToolReadOnlyHints(registry(), one).set('read_file', false, null);
    expect(await new ToolReadOnlyHints(registry(), two).overrides()).toEqual({ read_file: false });
  });

  it('is not a field of the setup screen: a save naming it is refused, and the screen is not told of it', async () => {
    const { db, rows } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.load();
    await expect(settings.save({ toolReadOnlyOverrides: '{"write_file":true}' }, null)).rejects.toBeInstanceOf(
      SettingsValidationError,
    );
    expect(rows).toEqual([]);
    expect(settings.describe().some((s) => s.key === 'toolReadOnlyOverrides')).toBe(false);
  });

  it('refuses a stored value that is not a map of tool names to booleans', async () => {
    const { db } = makeDb();
    const settings = new DeploymentSettingsService(db, ENC_KEY);
    await settings.load();
    await expect(settings.recordIfAbsent('toolReadOnlyOverrides', '{"write_file":"yes"}', null)).rejects.toBeInstanceOf(
      SettingsValidationError,
    );
  });
});

describe('the read-only overrides setting holds only a map of tool names to booleans', () => {
  it('accepts a map, and blank as no override', () => {
    expect(parseToolReadOnlyOverrides('{"read_file":false,"call_tool_chain":true}')).toEqual({
      read_file: false,
      call_tool_chain: true,
    });
    expect(parseToolReadOnlyOverrides('')).toEqual({});
    expect(Object.hasOwn(parseToolReadOnlyOverrides('{"__proto__":true}')!, '__proto__')).toBe(true);
  });

  it.each(['[]', 'true', '{"read_file":"false"}', '{"bad name":true}', 'not json'])('refuses %s', (raw) => {
    expect(parseToolReadOnlyOverrides(raw)).toBeNull();
  });
});

/**
 * Each server-worker keeps its own copy of the rows. A write on one is told
 * to the others, which read the rows again. Two workers here are two services
 * over one table and one hub.
 */
describe('DeploymentSettingsService — with several server-workers', () => {
  function twoWorkers(opts: { reloadRetryMs?: number } = {}) {
    const table = makeDb();
    const hub = new MemorySignalHub();
    const signalA = hub.join('a');
    const announced = { count: 0 };
    signalA.on(SETTINGS_CHANGED, 'origin-worker', () => void announced.count++);
    const a = new DeploymentSettingsService(table.db, ENC_KEY, CORE_SETTINGS, { signal: signalA });
    const b = new DeploymentSettingsService(table.db, ENC_KEY, CORE_SETTINGS, { signal: hub.join('b'), ...opts });
    const settled = async () => {
      await hub.settled();
      await b.reloaded();
    };
    return { a, b, table, announced, settled };
  }

  it('a save through one worker is in effect on the other once it has read the rows again', async () => {
    const { a, b, settled } = twoWorkers();
    await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
    expect(a.resolve('kbRepoUrl')).toBe('https://example.com/one.git');
    await settled();
    expect(b.resolve('kbRepoUrl')).toBe('https://example.com/one.git');
  });

  /**
   * A worker reading in the middle of a save would take half of it for a
   * configuration: the new address with the old token. So a save says it
   * once, at its end, however many rows it wrote and removed.
   */
  it('a save of several settings, one of them removed, is told to the others once', async () => {
    const { a, b, announced, settled } = twoWorkers();
    await a.save({ auditRetentionDays: '30', kbRepoUrl: 'https://example.com/one.git' }, null);
    await settled();
    announced.count = 0;
    await a.save({ auditRetentionDays: '', kbRepoUrl: 'https://example.com/two.git', gitUsername: 'x-access-token' }, null);
    expect(announced.count).toBe(1);
    await settled();
    expect(b.resolve('kbRepoUrl')).toBe('https://example.com/two.git');
    expect(b.resolve('auditRetentionDays')).toBe('');
  });

  /**
   * The rows a failed save did write are in the database, and in the copy of
   * the worker that wrote them. Said only on success, the other workers would
   * never read them and the two would disagree until something else was saved.
   */
  it('a save that fails part-way is still told to the others, which read what it did write', async () => {
    const { a, b, table, announced, settled } = twoWorkers();
    const insert = table.db.insert.bind(table.db);
    (table.db as unknown as { insert: unknown }).insert = (...args: unknown[]) => {
      const builder = (insert as (...a: unknown[]) => { values(v: { key: string }): unknown })(...args);
      return {
        values: (v: { key: string }) => {
          if (v.key === 'gitUsername') throw new Error('the database went away');
          return builder.values(v);
        },
      };
    };
    await expect(
      a.save({ kbRepoUrl: 'https://example.com/one.git', gitUsername: 'x-access-token' }, null),
    ).rejects.toThrow('the database went away');
    expect(announced.count).toBe(1);
    await settled();
    expect(b.resolve('kbRepoUrl')).toBe(a.resolve('kbRepoUrl'));
    expect(b.resolve('kbRepoUrl')).toBe('https://example.com/one.git');
  });

  /**
   * The announcement is spent by the read it started. A worker whose read
   * failed knows its copy is behind and that nothing will say so again, so
   * it reads again until it can.
   */
  /**
   * A worker reads the rows again because another saved, and the read takes
   * a moment. A save of its OWN that finishes in that moment is in its copy,
   * and may not be in what the read brings back (the read can be from before
   * it). Put in the copy's place, the read would undo the worker's own save
   * until something else was saved.
   */
  it('a read begun before this worker\'s own save does not undo that save when it is answered', async () => {
    const { a, b, table, settled } = twoWorkers();
    await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
    // b's next read of the rows is answered when the test says so, with what it found when it was made.
    const select = table.db.select.bind(table.db) as (...args: unknown[]) => { from: (...from: unknown[]) => Promise<unknown[]> };
    let answer: (() => void) | undefined;
    let hold = true;
    (table.db as unknown as { select: unknown }).select = (...args: unknown[]) => {
      const real = select(...args);
      if (!hold) return real;
      hold = false;
      return {
        from: (...from: unknown[]) => {
          const found = real.from(...from);
          return found.then(
            (rows) =>
              new Promise<unknown[]>((resolve) => {
                answer = () => resolve(rows);
              }),
          );
        },
      };
    };
    // a's save reaches b, which starts reading.
    await vi.waitFor(() => expect(answer).toBeDefined());
    // b saves something of its own while that read is out.
    await b.save({ kbDirName: 'company-brain' }, null);
    expect(b.resolve('kbDirName')).toBe('company-brain');
    // The old read is answered: it knows a's save and not b's.
    answer!();
    await settled();
    expect(b.resolve('kbRepoUrl')).toBe('https://example.com/one.git');
    expect(b.resolve('kbDirName')).toBe('company-brain');
  });

  /**
   * A worker listens from the moment it is built, and reads the rows for the
   * first time just after. A save elsewhere during that first read is read
   * again at once; the first read, answered later with what it found before
   * the save, must not be put over it.
   */
  it('the first read of a starting worker does not undo a save it has already read again', async () => {
    const { a, b, table, settled } = twoWorkers();
    const select = table.db.select.bind(table.db) as (...args: unknown[]) => { from: (...from: unknown[]) => Promise<unknown[]> };
    let answer: (() => void) | undefined;
    let hold = true;
    (table.db as unknown as { select: unknown }).select = (...args: unknown[]) => {
      const real = select(...args);
      if (!hold) return real;
      hold = false;
      return {
        from: (...from: unknown[]) => {
          const found = real.from(...from);
          return found.then(
            (rows) =>
              new Promise<unknown[]>((resolve) => {
                answer = () => resolve(rows);
              }),
          );
        },
      };
    };
    // b's first read is out, with the rows as they were: none.
    const loaded = b.load();
    await vi.waitFor(() => expect(answer).toBeDefined());
    // a saves; b hears of it and reads the rows again.
    await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
    await settled();
    expect(b.resolve('kbRepoUrl')).toBe('https://example.com/one.git');
    // The first read is answered now.
    answer!();
    await loaded;
    expect(b.resolve('kbRepoUrl')).toBe('https://example.com/one.git');
  });

  /**
   * Reloads are one at a time. A read that is never answered (a query hung
   * on a connection that never says it is gone) would keep every later save
   * elsewhere from being read on this worker, for the life of the process.
   */
  it('a re-read that is never answered is given up on, and the rows are read again', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { a, b, table, settled } = twoWorkers({ reloadRetryMs: 10, reloadReadMs: 30 });
      const select = table.db.select.bind(table.db);
      let hang = true;
      const hung: Array<(err: Error) => void> = [];
      (table.db as unknown as { select: unknown }).select = (...args: unknown[]) => {
        if (hang) {
          return { from: () => new Promise<never>((_resolve, reject) => void hung.push(reject)) };
        }
        return (select as (...a: unknown[]) => unknown)(...args);
      };
      await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
      await settled();
      // The first read hung and was given up on; so was the one made after it.
      await vi.waitFor(() => expect(hung.length).toBe(2), { timeout: 2000 });
      expect(b.resolve('kbRepoUrl')).toBe('');
      // Giving up on a read does not end its query, which still holds a
      // connection. With two of them out, no third is started, however often
      // the retry comes round: the pool is not handed over one retry at a time.
      await new Promise((r) => setTimeout(r, 150));
      expect(hung.length).toBe(2);
      // The database answers again, and one of the old queries ends: the next retry reads.
      hang = false;
      hung[0]!(new Error('connection terminated'));
      await vi.waitFor(() => expect(b.resolve('kbRepoUrl')).toBe('https://example.com/one.git'), { timeout: 2000 });
    } finally {
      quiet.mockRestore();
    }
  });

  it('a worker that could not read the rows again tries until it can', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { a, b, table, settled } = twoWorkers({ reloadRetryMs: 15 });
      const select = table.db.select.bind(table.db);
      let failures = 2;
      (table.db as unknown as { select: unknown }).select = (...args: unknown[]) => {
        if (failures > 0) {
          failures--;
          return { from: () => Promise.reject(new Error('connection refused')) };
        }
        return (select as (...a: unknown[]) => unknown)(...args);
      };
      await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
      await settled();
      expect(b.resolve('kbRepoUrl')).toBe('');
      await vi.waitFor(() => expect(b.resolve('kbRepoUrl')).toBe('https://example.com/one.git'), { timeout: 2000 });
    } finally {
      // Whatever happened above: the next test's warnings are its own to show.
      quiet.mockRestore();
    }
  });

  /**
   * A graph that is stopped has its pool ended. A retry still waiting would
   * ask that pool every few seconds for the life of the process, once per
   * graph a tenant host has evicted.
   */
  it('a stopped worker drops the retry it was waiting on and reads nothing again', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { a, b, table, settled } = twoWorkers({ reloadRetryMs: 15 });
      const select = table.db.select.bind(table.db);
      let reads = 0;
      (table.db as unknown as { select: unknown }).select = (...args: unknown[]) => {
        reads++;
        if (reads === 1) return { from: () => Promise.reject(new Error('connection refused')) };
        return (select as (...a: unknown[]) => unknown)(...args);
      };
      await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
      await settled();
      expect(reads).toBe(1);
      await b.stopReloading();
      // Well past the retry's time, and past a further save elsewhere.
      await a.save({ kbRepoUrl: 'https://example.com/two.git' }, null);
      await settled();
      await new Promise((r) => setTimeout(r, 80));
      expect(reads).toBe(1);
      expect(b.resolve('kbRepoUrl')).toBe('');
    } finally {
      quiet.mockRestore();
    }
  });

  /**
   * For whoever acts on the rows after announcements may have been missed
   * (the repository mode in effect): the first try being over is not the rows
   * having been read. Acting then would act on the old copy, and the retry
   * that later succeeds would tell it nothing.
   */
  it('is caught up only once a failed read has been made again and answered', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { a, b, table, settled } = twoWorkers({ reloadRetryMs: 10 });
      const select = table.db.select.bind(table.db);
      // The database is away until the test says it is back, however many times it is asked.
      let away = true;
      let refused = 0;
      (table.db as unknown as { select: unknown }).select = (...args: unknown[]) => {
        if (away) {
          refused++;
          return { from: () => Promise.reject(new Error('connection refused')) };
        }
        return (select as (...a: unknown[]) => unknown)(...args);
      };
      await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
      await settled();
      let seen: string | undefined;
      let answered = false;
      const caughtUp = b.caughtUp().then((read) => {
        answered = true;
        seen = b.resolve('kbRepoUrl');
        return read;
      });
      // Tried, and tried again, and failed each time: not caught up, the copy still the old one.
      await vi.waitFor(() => expect(refused).toBeGreaterThanOrEqual(3));
      expect(answered).toBe(false);
      expect(b.resolve('kbRepoUrl')).toBe('');
      away = false;
      await expect(caughtUp).resolves.toBe(true);
      expect(seen).toBe('https://example.com/one.git');
    } finally {
      quiet.mockRestore();
    }
  });

  it('a worker stopped while it waits to read again is never caught up, and says so', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { a, b, table, settled } = twoWorkers({ reloadRetryMs: 60_000 });
      (table.db as unknown as { select: unknown }).select = () => ({
        from: () => Promise.reject(new Error('connection refused')),
      });
      await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
      await settled();
      const caughtUp = b.caughtUp();
      await b.stopReloading();
      await expect(caughtUp).resolves.toBe(false);
    } finally {
      quiet.mockRestore();
    }
  });

  it('a stop waits for the read in flight, whose answer changes nothing and is told to nobody', async () => {
    const { a, b, table } = twoWorkers();
    const select = table.db.select.bind(table.db) as (...args: unknown[]) => { from: (...from: unknown[]) => Promise<unknown[]> };
    let answer: (() => void) | undefined;
    (table.db as unknown as { select: unknown }).select = (...args: unknown[]) => {
      const real = select(...args);
      return {
        from: (...from: unknown[]) =>
          real.from(...from).then(
            (rows) =>
              new Promise<unknown[]>((resolve) => {
                answer = () => resolve(rows);
              }),
          ),
      };
    };
    let told = 0;
    b.onReloaded(() => void told++);
    await a.save({ kbRepoUrl: 'https://example.com/one.git' }, null);
    await vi.waitFor(() => expect(answer).toBeDefined());
    let stopped = false;
    const stop = b.stopReloading().then(() => void (stopped = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(stopped).toBe(false);
    answer!();
    await stop;
    expect(b.resolve('kbRepoUrl')).toBe('');
    expect(told).toBe(0);
  });
});
