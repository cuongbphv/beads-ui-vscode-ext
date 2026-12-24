/**
 * Agent sessions: one snapshot, pushed by the host while this hook is mounted
 * and `enabled`.
 *
 * `enabled` turning on calls `subscribeFleet`, turning off or unmounting calls
 * `unsubscribeFleet`, so the extension host's discovery loop (`FleetService`)
 * runs only while something that shows agents is on screen. The last snapshot
 * is kept in between, so coming back shows it at once. Same shape as `use-beads.ts`, except the host is never asked to poll —
 * there is no `refresh()` here, only whatever `fleetChanged` last delivered.
 */
import { useEffect, useState } from 'react';

import type { FleetSnapshot } from '../../shared/fleet';
import type { RpcError } from '../../shared/protocol';
import { asRpcError, call, onHostEvent } from '../bridge/rpc';

export interface FleetState {
  snapshot: FleetSnapshot | undefined;
  /** True until the current `subscribeFleet` attempt settles. */
  loading: boolean;
  error: RpcError | undefined;
  retry: () => void;
}

export function useFleet({
  enabled = true,
  worktrees = true,
}: {
  enabled?: boolean;
  /** Whether worktree git status is shown; measuring it costs the host a process per worktree. */
  worktrees?: boolean;
} = {}): FleetState {
  const [snapshot, setSnapshot] = useState<FleetSnapshot>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<RpcError>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const unsubscribeEvents = onHostEvent((event) => {
      if (event.name === 'fleetChanged') {
        setSnapshot(event.fleet);
        setError(undefined);
        setLoading(false);
      } else if (event.name === 'fleetError') {
        setError(event.message ? { kind: 'unknown', message: event.message } : undefined);
        setLoading(false);
      }
    });

    let live = true;
    void call('subscribeFleet', worktrees ? undefined : { worktrees })
      .catch((cause: unknown) => {
        if (live) setError(asRpcError(cause));
      })
      .finally(() => {
        // The first `fleetChanged` may already have landed by the time this
        // settles; either way there is nothing more to wait on.
        if (live) setLoading(false);
      });

    return () => {
      live = false;
      unsubscribeEvents();
      void call('unsubscribeFleet', undefined).catch(() => {
        // Nothing to recover: the panel is going away (or the tab changed)
        // regardless of whether the host heard the goodbye.
      });
    };
  }, [attempt, enabled, worktrees]);

  const retry = (): void => {
    setError(undefined);
    setLoading(true);
    setAttempt((previous) => previous + 1);
  };

  return { snapshot, loading, error, retry };
}
