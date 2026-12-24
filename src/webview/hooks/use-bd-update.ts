/** Whether a newer bd is out, and the button press that starts the update. */
import { useCallback, useEffect, useState } from 'react';

import type { BdUpdateStatus } from '../../shared/types';
import { call } from '../bridge/rpc';

/** `bdVersion` is the version in the snapshot; the answer is refetched when it moves. */
export function useBdUpdate(bdVersion: string): { status: BdUpdateStatus | undefined; updating: boolean; update: () => void } {
  const [status, setStatus] = useState<BdUpdateStatus>();
  const [updating, setUpdating] = useState(false);
  // After an update the snapshot can stay on the old bd, while the database waits for a migration.
  const [attempts, setAttempts] = useState(0);

  useEffect(() => {
    let current = true;
    // Advisory only: a failed check leaves the plain version on screen.
    call('getBdUpdate', {}).then((next) => { if (current) setStatus(next); }, () => {});
    return () => { current = false; };
  }, [bdVersion, attempts]);

  // The host reports every outcome in its own dialogs, so there is nothing to show here.
  const update = useCallback(() => {
    setUpdating(true);
    call('updateBd', {}).catch(() => {}).finally(() => {
      setUpdating(false);
      setAttempts((count) => count + 1);
    });
  }, []);

  return { status, updating, update };
}
