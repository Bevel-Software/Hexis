import { logger } from '../../shared/logging.js';

const log = logger('agent-instructions');

/** The one reader both the hosted proxy and the agent-facing route call: the deployment's own text, or null when there is none. */
export type AgentPreambleReader = () => Promise<string | null>;

/** The setting the description is kept in, and the one that says an older deployment's file was looked for. */
export const AGENT_DESCRIPTION_SETTING = 'agentDescription';
export const AGENT_DESCRIPTION_IMPORTED_SETTING = 'agentDescriptionImported';

/** What this needs of the deployment's settings. */
export interface AgentDescriptionSettings {
  resolve(key: string): string;
  /** The value as the database holds it now, for a check that must not act on what this process remembers. */
  reload(key: string): Promise<string>;
  record(entries: Record<string, string>, updatedBy: string | null): Promise<void>;
  recordIfAbsent(key: string, value: string, updatedBy: string | null): Promise<boolean>;
  clear(key: string): Promise<void>;
}

/**
 * What an admin tells every connected agent about this deployment.
 *
 * It is sent after the platform's own header at the start of each session,
 * to every agent whatever their access. It belongs to the deployment and to
 * no space, so it is kept in the database, as a deployment setting (D17),
 * and edited on the External agent access page.
 *
 * The text is kept as its author wrote it, HTML comments included: the
 * composer leaves a comment out of what it sends, so an admin's notes to
 * themselves stay with the text.
 */
export class AgentDescription {
  constructor(private readonly settings: AgentDescriptionSettings) {}

  /** The text as saved; `''` when there is none. */
  read(): string {
    return this.settings.resolve(AGENT_DESCRIPTION_SETTING);
  }

  /** For the composer: the text, or null when there is none. */
  readonly reader: AgentPreambleReader = async () => this.read() || null;

  /**
   * Save `source`. With `ifMatch`, only when the saved text is still that
   * one: an editor left open while another admin saves would otherwise put
   * its stale text back. A blank clears the description.
   */
  async save(source: string, by: string | null, ifMatch?: string): Promise<'saved' | 'changed' | 'too-long'> {
    if (ifMatch !== undefined && (await this.settings.reload(AGENT_DESCRIPTION_SETTING)) !== ifMatch.trim()) return 'changed';
    try {
      await this.settings.record({ [AGENT_DESCRIPTION_SETTING]: source }, by);
    } catch (err) {
      if (err instanceof Error && err.name === 'SettingsValidationError') return 'too-long';
      throw err;
    }
    return 'saved';
  }

  /**
   * A deployment from before the description was kept in the database wrote
   * it into `mcp-description.md` at the root of its repository. That text is
   * copied here ONCE, at the first start on this version: the claim is taken
   * first, so of several server-workers one copies, and a description an
   * admin clears later is never put back. `former` reads the file; a file
   * that is not there, or cannot be read, leaves the description empty.
   */
  async importOnce(former: () => Promise<string | null>): Promise<void> {
    if (!(await this.settings.recordIfAbsent(AGENT_DESCRIPTION_IMPORTED_SETTING, 'true', null))) return;
    if (this.read()) return;
    const text = await former().catch((err: unknown) => {
      // A new deployment has no such file, and no branch to look for it on: nothing to say out loud.
      log.info('no description from an earlier version was found (mcp-description.md could not be read); none is set', { err });
      return null;
    });
    if (!text?.trim()) return;
    try {
      await this.settings.record({ [AGENT_DESCRIPTION_SETTING]: text }, null);
    } catch (err) {
      // The claim is given back: the next start tries the copy again.
      await this.settings.clear(AGENT_DESCRIPTION_IMPORTED_SETTING);
      throw err;
    }
    log.info('copied the agent description from mcp-description.md into the deployment settings; the file is no longer read');
  }
}
