import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../../shared/components';
import type { AgentConnectionState } from '../state/agent-connection';
import { AgentClientPicker } from './AgentClientPicker';
import { AgentConnectionStatus } from './AgentConnectionStatus';

/**
 * "Connect your agent", whole: the picker, and the answer to "did it work?"
 * under it. The welcome page and External agent access both render this, so
 * two things hold on both by construction:
 *
 *  - The wait starts when the reader acts. "Waiting for your agent…" shows
 *    only after they followed the link or copied something, never from the
 *    moment the page opened: this component holds that, and no page wires it.
 *  - The status is ONE live region at one place in the tree, empty until the
 *    first answer, so the change from waiting to connected is announced in
 *    the region that was already there. The tree below has three fixed
 *    places (the picker, the status, what follows a connection), each left
 *    empty when it has nothing to show, so no state moves the status or
 *    mounts a second one.
 *
 * Takes the connection state rather than reading it: the page decides when
 * to ask (see `useAgentConnection`).
 */
export function ConnectYourAgent({
  mcpUrl,
  agent,
  onCopyFailed,
  summarizeWhenConnected = false,
  className,
}: {
  /** The deployment's own MCP address: see `mcpEndpointUrl`. */
  mcpUrl: string;
  agent: AgentConnectionState;
  onCopyFailed?: () => void;
  /**
   * For a page someone comes back to. Once an agent is connected, the result
   * leads, naming the agent and when it reached the knowledge base, and the
   * picker waits behind "Connect another agent" instead of asking for a job
   * that is done. Without it the picker stays where it is.
   */
  summarizeWhenConnected?: boolean;
  className?: string;
}) {
  const [acted, setActed] = useState(false);
  const [another, setAnother] = useState(false);
  const summarized = summarizeWhenConnected && agent.connected;
  const picker = <AgentClientPicker mcpUrl={mcpUrl} onCopyFailed={onCopyFailed} onAct={() => setActed(true)} />;

  // "Connect another agent" goes away as it is pressed, and focus with it, to
  // the page itself. It lands on the agent the picker has chosen instead, so
  // a keyboard or screen-reader user carries on from where they pressed.
  const anotherRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!another) return;
    anotherRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
  }, [another]);

  return (
    <div className={className}>
      {summarized ? null : picker}
      <AgentConnectionStatus
        agent={agent}
        detail={summarizeWhenConnected}
        waiting={acted}
        className={summarized ? undefined : 'mt-3.5'}
      />
      {!summarized ? null : another ? (
        <div ref={anotherRef} className="mt-3.5">
          {picker}
        </div>
      ) : (
        <Button size="sm" className="mt-3" onClick={() => setAnother(true)}>
          Connect another agent
        </Button>
      )}
    </div>
  );
}
