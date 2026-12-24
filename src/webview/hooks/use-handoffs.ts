/**
 * The workspace's session handoffs, fetched while an issue is open and again
 * whenever the issue list refreshes. Handoffs are an extra on the issue pane,
 * so a failed read leaves the last list in place instead of raising an error.
 */
import { useEffect, useState } from 'react';

import type { Handoff } from '../../shared/handoff';
import { call } from '../bridge/rpc';

const NONE: Handoff[] = [];

export function useHandoffs(enabled: boolean, refreshKey: unknown): Handoff[] {
  const [handoffs, setHandoffs] = useState(NONE);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void call('listHandoffs', {})
      .then((next) => {
        if (live) setHandoffs(next);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [enabled, refreshKey]);

  return handoffs;
}
