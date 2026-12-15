import { agentDisplayName } from '@bevel-software/platform-shared';
import type { AgentClientValue } from '../services/audit.api';

/** "Claude Code 2.1.3" — the harness as the Audit log shows it: the client as a person names it, plus its version when it reported one. */
export function clientDisplayLine(client: AgentClientValue): string {
  const name = agentDisplayName(client.name);
  return client.version ? `${name} ${client.version}` : name;
}
