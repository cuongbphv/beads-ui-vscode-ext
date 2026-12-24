/** Hands an issue to a new agent session: the command waits in a terminal for the user's Enter. */
import { SquareTerminal } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { AGENT_PROVIDERS, type AgentProvider } from '../../shared/protocol';
import { asRpcError, call } from '../bridge/rpc';
import { providerLabel } from '../lib/agent-label';
import { Button } from './primitives';
import { useToast } from './toast';

export function StartAgent({ issueId, label }: { issueId: string; label: string }): ReactNode {
  const { notify } = useToast();
  const [starting, setStarting] = useState(false);

  async function start(agent: AgentProvider): Promise<void> {
    setStarting(true);
    try {
      await call('startAgent', { id: issueId, agent });
      notify('The command is in the terminal. Press Enter there to start.');
    } catch (error) {
      notify(asRpcError(error).message, 'error');
    } finally {
      setStarting(false);
    }
  }

  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5 px-2 py-1.5">
      <span className="text-fg-muted mr-auto text-xs">{label}</span>
      {AGENT_PROVIDERS.map((agent) => (
        <Button
          key={agent}
          disabled={starting}
          title={`Open a terminal with the ${providerLabel(agent)} command for ${issueId}. It does not run until you press Enter.`}
          onClick={() => void start(agent)}
        >
          <SquareTerminal aria-hidden="true" className="size-3.5" />
          {providerLabel(agent)}
        </Button>
      ))}
    </div>
  );
}
