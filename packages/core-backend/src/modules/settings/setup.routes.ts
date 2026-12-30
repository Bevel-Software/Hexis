import express from 'express';
import type { IAdminAccessService } from '../admin/index.js';
import { logger } from '../../shared/logging.js';

const log = logger('setup');
import type { DeploymentSettingsService } from './deployment-settings.service.js';
import { SettingsValidationError, objectStorageEnv, type OidcCredentials, type SettingsBatch } from './deployment-settings.service.js';
import { S3ObjectStore, s3ConfigFromEnv, storedFileSizesFromEnv } from '../file-storage/index.js';
import {
  checkOidcConfiguration,
  checkOidcIssuer,
  normalizeIssuerUrl,
  type IssuerCheck,
  type OidcCheck,
  type OidcConfiguration,
} from './oidc-check.js';
import { failureOf, type GitFailure } from '../../shared/git-failure.js';
import '../auth/index.js'; // Express Request augmentation

/*
 * The deployment's settings, as an admin reads and saves them.
 *
 * Nothing here is about a repository (D114): a deployment keeps its first
 * one itself from its first start, and a repository on a host is a space
 * that mirrors it, made and changed in that space's own settings. What is
 * left is the settings that are the deployment's: sign-in, the allowed
 * domains, the folder names, the audit options.
 */

const SECRET_FOR_THAT_PROVIDER =
  'Enter the application secret for that provider — the saved one is only sent to the provider it was saved for.';

/**
 * The slice of a sync record the status endpoint publishes. Declared here
 * rather than imported from `kb-sync` so this module stays free of that one;
 * the composition root hands in something that satisfies it.
 */
export interface LastSyncStatus {
  at: number;
  by: string;
  status: 'synced' | 'partial';
  results: Array<{ branch: string; outcome: string; error?: string }>;
}

/** How long the check of a bucket may take: a service that accepts the connection and never answers must not hold every later save. */
const OBJECT_STORAGE_CHECK_TIMEOUT_MS = 20_000;

/** What is wrong with an object storage setting, and the setting it is said against. */
export interface ObjectStorageProblem {
  key: string;
  message: string;
}

/**
 * What is wrong with the object storage `env` names, found by putting, reading and removing one
 * object; null when it works or no bucket is named. A wrong file size is told whether or not a
 * bucket is named. `folder` is the deployment's folder in the bucket (its tenant id): the check
 * writes there, where its files go. With `appOrigin`, a bucket that works is then given the rules
 * a browser's upload from that address needs (`S3ObjectStore.setUploadRules`): a bucket that
 * refuses them is a problem too, since the app could not upload to it. Once the timeout has
 * answered, the save is refused, and no request for a rule is sent any more; one sent just before may still take effect.
 */
export const objectStorageCheck = (folder: string, appOrigin?: string, timeoutMs = OBJECT_STORAGE_CHECK_TIMEOUT_MS) => async (env: Record<string, string>): Promise<ObjectStorageProblem | null> => {
  try {
    // A size entered on the screen was checked against its own field already; one set in the
    // environment is checked here, as a wrong one keeps the storage off.
    try {
      storedFileSizesFromEnv(env);
    } catch (err) {
      const message = (err as Error).message;
      return { key: message.startsWith('S3_MIN_FILE_MB') ? 'objectStorageMinFileMb' : 'objectStorageMaxFileMb', message };
    }
    const config = s3ConfigFromEnv(env, folder);
    if (config === null) return null;
    const hasKeyId = (env.S3_ACCESS_KEY_ID ?? '') !== '';
    const hasSecret = (env.S3_SECRET_ACCESS_KEY ?? '') !== '';
    if (hasKeyId !== hasSecret) {
      return { key: 'objectStorageAccessKeyId', message: 'Enter the access key ID and the secret access key together, or neither.' };
    }
    let timer: NodeJS.Timeout | undefined;
    const cancel = new AbortController();
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(() => {
        cancel.abort();
        resolve('The service did not answer in time.');
      }, timeoutMs);
    });
    const store = new S3ObjectStore(config);
    const problem = await Promise.race([
      store.problem().then(async (found) => {
        if (found !== null || appOrigin === undefined || cancel.signal.aborted) return found;
        return store.setUploadRules(appOrigin, cancel.signal).then(
          () => null,
          (err: unknown) => `Its upload rules could not be set (the CORS rule and the removal of unfinished uploads): ${(err as Error).message}`,
        );
      }),
      late,
    ]).finally(() => clearTimeout(timer));
    return problem === null ? null : { key: 'objectStorageBucket', message: `The bucket could not be used. ${problem}` };
  } catch (err) {
    return { key: 'objectStorageBucket', message: (err as Error).message };
  }
};

export function createSetupRoutes(
  settings: DeploymentSettingsService,
  adminAccess: IAdminAccessService,
  /**
   * The start-up phase's state: the app stays shut while a start could not
   * bring the deployment's repositories up, or while another server-worker
   * is still at it.
   */
  kbStartupRunner: {
    /** Why the runner's most recent run failed, if it did. Absent reads as never having failed. */
    lastFailure?(): string | null;
    /** That failure classified, for the screen; absent, the message is read instead. */
    lastFailureKind?(): GitFailure | null;
    /** Whether another server-worker is running the phase right now. Absent (one process), never. */
    runningElsewhere?(): boolean;
  },
  /**
   * The remote-sync facts the Deployment page shows beside the sync secret:
   * the address a webhook or pipeline must call, and what the last call did.
   * Optional so a minimal mount simply omits them from the status.
   */
  sync?: {
    /** `<PUBLIC_BACKEND_URL>/api/sync` — the reader appends `/<branch>`. */
    url: string;
    lastSync(): LastSyncStatus | null;
  },
  oidcRedirectUri = '',
  checkOidc: (config: OidcConfiguration) => Promise<OidcCheck> = checkOidcConfiguration,
  checkIssuer: (issuerUrl: string) => Promise<IssuerCheck> = (url) => checkOidcIssuer(url),
  /** Run one save at a time across the server-workers. Absent: one at a time in this process only. */
  oneSaveAtATime?: <T>(work: () => Promise<T>) => Promise<T>,
  /** Whether the object storage these settings name can be used: null, or what is wrong. */
  checkObjectStorage: (env: Record<string, string>) => Promise<ObjectStorageProblem | null> = objectStorageCheck(''),
): express.Router {
  const router = express.Router();

  const bootFailure = () => kbStartupRunner.lastFailure?.() ?? null;
  const bootFailureKind = (): GitFailure | null => {
    const message = bootFailure();
    if (message === null) return null;
    return kbStartupRunner.lastFailureKind?.() ?? failureOf(message);
  };
  /** Whether this process can serve: its start brought the repositories up, and no other worker is still starting. */
  const kbReady = () => bootFailure() === null && kbStartupRunner.runningElsewhere?.() !== true;

  const requireAdmin: express.RequestHandler = async (req, res, next) => {
    if (!(await adminAccess.isAdmin(req.userEmail))) {
      res.status(403).json({ error: 'Admins only' });
      return;
    }
    next();
  };

  router.get('/setup/status', async (req, res) => {
    // `kbReady()` is read fresh AFTER the admin check, immediately before
    // building each response: the check awaits, and a snapshot taken before
    // it could be out of date.
    if (!(await adminAccess.isAdmin(req.userEmail))) {
      res.json({ complete: kbReady(), isAdmin: false });
      return;
    }
    res.json({
      complete: kbReady(),
      isAdmin: true,
      settings: settings.describe(),
      oidcVerification: await settings.oidcVerification(),
      ...(bootFailure() !== null ? { kbInit: bootFailureKind() } : {}),
      ...(sync ? { sync: { url: sync.url, last: sync.lastSync() } } : {}),
    });
  });

  /**
   * Saves run strictly ONE AT A TIME: a save checks what it would put in
   * effect against the settings in effect when it starts, and another
   * landing in between could leave that check about a configuration that
   * never takes effect. A plain promise chain is enough here, and
   * `oneSaveAtATime` holds it across the server-workers.
   */
  let saveTurn: Promise<unknown> = Promise.resolve();

  /** Save settings. Validated and written as ONE batch, or not at all. */
  router.post('/setup/settings', requireAdmin, async (req, res) => {
    const turn = saveTurn.then(() => (oneSaveAtATime ? oneSaveAtATime(() => handleSave(req, res)) : handleSave(req, res)));
    saveTurn = turn.catch(() => {});
    await turn;
  });

  async function handleSave(req: express.Request, res: express.Response): Promise<void> {
    const body = (req.body ?? {}) as { settings?: Record<string, unknown> };
    const entries: SettingsBatch = {};
    for (const [key, value] of Object.entries(body.settings ?? {})) {
      if (typeof value !== 'string' && value !== null) {
        res.status(400).json({ error: `"${key}" must be a string, or null to remove it.` });
        return;
      }
      entries[key] = value;
    }
    try {
      const oidc = await signInHoldsFor(entries, res);
      if (!oidc) return;
      // A SAVED OBJECT STORAGE IS ONE THAT TOOK A FILE. Checked on what the save would put in
      // effect, when it changes one of those settings and a bucket is named: a wrong key or
      // address is told here, against the bucket's field, and not by the first upload that fails.
      if (Object.keys(entries).some((key) => key.startsWith('objectStorage'))) {
        const problem = await checkObjectStorage(objectStorageEnv(settings.resolveAfter(entries)));
        if (problem) {
          res.status(400).json({ error: problem.message, problems: { [problem.key]: problem.message } });
          return;
        }
      }
      if (oidc.record) await settings.recordOidcVerification(oidc.record.state, oidc.record.credentials);
      const saved = await settings.save(entries, req.userId ?? null);
      res.json({
        ok: true,
        restartRequired: saved.restartKeys.length > 0,
        complete: kbReady(),
        settings: settings.describe(),
        oidcVerification: await settings.oidcVerification(),
      });
    } catch (err) {
      if (err instanceof SettingsValidationError) {
        res.status(400).json({ error: 'Some settings need fixing.', problems: err.problems });
        return;
      }
      log.error('save failed:', { err });
      res.status(500).json({ error: 'Could not save these settings.' });
    }
  }

  /**
   * A SAVED SIGN-IN CONFIGURATION IS ONE THE PROVIDER HAS NOT TURNED DOWN.
   *
   * Without this an issuer that is not one, or a secret with a typo, saves as
   * well as a working configuration, and the first news of it is the sign-in
   * button failing for someone else after the restart.
   *
   * Checked on the values the save WOULD put in effect, and only when the
   * save changes the issuer, the application id or the secret. Scopes, the
   * button label, the allowed domains and everything outside single sign-on
   * are never probed.
   *
   * A definitive refusal answers 400 with the problem on its field and returns
   * null. Otherwise it returns what the save should record — verified, or
   * unverified when the provider's answer said nothing definite — or no record
   * when nothing about the configuration was proven.
   */
  async function signInHoldsFor(
    entries: SettingsBatch,
    res: express.Response,
  ): Promise<{
    record?: { state: 'verified' | 'unverified'; credentials: OidcCredentials };
  } | null> {
    const after = settings.resolveAfter(entries);
    const now = settings.resolveOidcCredentials();
    const next: OidcCredentials = {
      issuerUrl: normalizeIssuerUrl(after('oidcIssuerUrl')),
      clientId: after('oidcClientId'),
      clientSecret: after('oidcClientSecret'),
    };
    const refuse = (problems: Record<string, string>) => {
      res.status(400).json({ error: Object.values(problems)[0], problems });
      return null;
    };
    const changes =
      next.issuerUrl !== now.issuerUrl ||
      next.clientId !== now.clientId ||
      next.clientSecret !== now.clientSecret;
    if (!changes) return {};

    // THE CONFIGURED SECRET ONLY EVER GOES TO THE CONFIGURED PROVIDER: probing
    // a new issuer with it would hand it to whoever runs that one. Until an
    // issuer is configured there is no provider it was set for — the save
    // that first names one (beside an OIDC_CLIENT_SECRET the form cannot
    // edit) pairs them.
    //
    // REMOVING the issuer is the same case: the secret left behind would be
    // paired with whichever issuer is saved next, and sent there. So it goes
    // with the provider, or a new one comes in the same save.
    const secretSupplied = Boolean(entries.oidcClientSecret?.trim());
    if (now.issuerUrl && next.issuerUrl !== now.issuerUrl && next.clientSecret && !secretSupplied) {
      return settings.sourceOf('oidcClientSecret') === 'env'
        ? refuse({
            oidcIssuerUrl:
              'The application secret is set by the OIDC_CLIENT_SECRET environment variable and is only sent to the provider it was set for — change both there.',
          })
        : refuse({
            oidcClientSecret: next.issuerUrl
              ? SECRET_FOR_THAT_PROVIDER
              : 'Remove the application secret along with the provider address.',
          });
    }

    // Nothing to prove until all three are there; the save that completes
    // them is the one probed.
    if (!next.issuerUrl || !next.clientId || !next.clientSecret) return {};

    const check = await checkOidc({ ...next, redirectUri: oidcRedirectUri });
    if (check.outcome === 'rejected') return refuse({ [check.field]: check.error });
    return { record: { state: check.outcome, credentials: next } };
  }

  /**
   * "Test sign-in configuration": the same check the save runs, BEFORE
   * anything is saved, on the values typed — falling back to those in effect.
   *
   * Answers 200 with `outcome` whenever the check ran: `verified`,
   * `unverified` (the issuer is fine, the credentials could not be judged),
   * `issuer-verified` (no application id or secret to try yet) or `rejected`
   * with the field it is about. A 400 is a request that never got as far as
   * asking. Never returns or logs the secret.
   */
  router.post('/setup/test-oidc', requireAdmin, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const supplied = (key: string): string | null => {
      const value = body[key];
      return typeof value === 'string' && value.trim() ? value.trim() : null;
    };
    const current = settings.resolveOidcCredentials();
    const issuerUrl = normalizeIssuerUrl(supplied('oidcIssuerUrl') ?? current.issuerUrl);
    if (!issuerUrl) {
      res.status(400).json({ ok: false, error: 'Enter the provider address first.' });
      return;
    }
    const issuerProblem = settings.definitions.find((d) => d.key === 'oidcIssuerUrl')?.validate?.(issuerUrl);
    if (issuerProblem) {
      res.status(400).json({ ok: false, outcome: 'rejected', field: 'oidcIssuerUrl', error: issuerProblem });
      return;
    }
    const clientId = supplied('oidcClientId') ?? current.clientId;
    const suppliedSecret = supplied('oidcClientSecret');
    // The stored secret is sent only to the issuer it was saved for; testing
    // another one brings its own. With no issuer configured yet it was set for
    // none, so it may be tried with the first. Without a secret, only the
    // issuer is checked.
    const forAnotherIssuer = Boolean(current.issuerUrl) && issuerUrl !== current.issuerUrl;
    const clientSecret = suppliedSecret ?? (forAnotherIssuer ? '' : current.clientSecret);
    if (!suppliedSecret && forAnotherIssuer && current.clientSecret && clientId) {
      res.status(400).json({
        ok: false,
        outcome: 'rejected',
        field: 'oidcClientSecret',
        error: SECRET_FOR_THAT_PROVIDER,
      });
      return;
    }

    try {
      if (!clientId || !clientSecret) {
        const issuer = await checkIssuer(issuerUrl);
        if (issuer.outcome !== 'verified') {
          res.json({ ok: false, outcome: 'rejected', field: issuer.field, error: issuer.error });
          return;
        }
        res.json({ ok: true, outcome: 'issuer-verified' });
        return;
      }
      const tested: OidcCredentials = { issuerUrl, clientId, clientSecret };
      const check = await checkOidc({ ...tested, redirectUri: oidcRedirectUri });
      if (check.outcome === 'rejected') {
        res.json({ ok: false, outcome: check.outcome, field: check.field, error: check.error });
        return;
      }
      // Proving the configuration in effect is as good as signing in with it.
      // A save landing while this check ran is harmless: the record is keyed
      // by the values tested, so it never speaks for the ones saved since.
      const testsCurrent =
        tested.issuerUrl === current.issuerUrl &&
        tested.clientId === current.clientId &&
        tested.clientSecret === current.clientSecret;
      if (check.outcome === 'verified' && testsCurrent) {
        await settings.recordOidcVerification('verified', tested);
      }
      res.json({
        ok: check.outcome === 'verified',
        outcome: check.outcome,
        ...(check.outcome === 'unverified' ? { error: check.error } : {}),
        oidcVerification: await settings.oidcVerification(),
      });
    } catch (err) {
      log.error('sign-in check failed:', { err: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ ok: false, error: 'Could not run the sign-in check.' });
    }
  });

  return router;
}
