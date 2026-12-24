/**
 * Shown when the database schema and the installed bd do not match. bd refuses
 * even reads in that state, so this is the whole dashboard until it is fixed.
 *
 * The migration is one-way and locks out older bd binaries, so this only copies
 * the command: running it stays the user's decision, in their own terminal.
 */
import { ArrowUpCircle, Copy, DatabaseZap, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { call } from '../bridge/rpc';
import { Button } from './primitives';
import { useToast } from './toast';

export const MIGRATE_COMMAND = 'bd migrate schema';
const GUIDE_URL = 'https://github.com/gastownhall/beads/blob/main/docs/getting-started/upgrading.md';

export function SchemaNotice({
  schema,
  loading,
  onRetry,
}: {
  schema: { database: number; required: number };
  loading: boolean;
  onRetry: () => void;
}): ReactNode {
  const { notify } = useToast();
  const [updating, setUpdating] = useState(false);
  const behind = schema.database < schema.required;

  async function copyCommand(): Promise<void> {
    try {
      await call('copyText', { text: MIGRATE_COMMAND });
      notify('Command copied');
    } catch {
      notify('Could not copy the command', 'error');
    }
  }

  // The host confirms first and reports the outcome in its own dialogs.
  async function updateBd(): Promise<void> {
    setUpdating(true);
    try {
      await call('updateBd', {});
    } catch {
      notify('Could not start the update', 'error');
    } finally {
      setUpdating(false);
    }
  }

  return (
    <section
      role="alert"
      aria-labelledby="schema-notice-title"
      className="border-warning/50 m-3 max-w-2xl rounded-md border p-3 text-sm"
    >
      <h2 id="schema-notice-title" className="text-fg-strong flex items-start gap-2 font-medium">
        <DatabaseZap aria-hidden="true" className="text-warning mt-0.5 size-4 shrink-0" />
        {behind ? 'This database needs a schema migration' : 'This database is newer than your bd'}
      </h2>
      <p className="text-fg mt-1">
        The database is at schema v{schema.database}; the installed bd{' '}
        {behind ? 'needs' : 'only understands up to'} v{schema.required}.
      </p>

      {behind ? (
        <>
          <p className="text-fg mt-2">
            The migration is one-way: older bd versions cannot use the database afterwards. Before you run it:
          </p>
          <ol className="text-fg mt-1 list-decimal space-y-1 pl-5">
            <li>Stop agents and other programs that use bd, then copy the .beads folder to a place outside the project.</li>
            <li>Upgrade every bd that uses this database, including those run by agents, CI and other machines.</li>
            <li>If the database syncs with a remote, migrate from one clone only. The guide has the order.</li>
          </ol>
          <code className="bg-input-bg border-input-border text-fg mt-3 block overflow-x-auto rounded-md border px-2 py-1 font-mono">
            {MIGRATE_COMMAND}
          </code>
          <p className="text-fg-muted mt-2">
            Then run <code>bd recompute-blocked</code> once, so the Ready and Blocked lists are correct.
          </p>
        </>
      ) : (
        <p className="text-fg mt-2">
          Update bd to the version that migrated it, or point <code>beadsDashboard.bdPath</code> at that version.
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {behind ? (
          <Button variant="primary" onClick={() => void copyCommand()}>
            <Copy aria-hidden="true" className="size-3.5" />
            Copy command
          </Button>
        ) : (
          <Button variant="primary" disabled={updating} onClick={() => void updateBd()}>
            <ArrowUpCircle aria-hidden="true" className="size-3.5" />
            Update bd
          </Button>
        )}
        <Button variant="secondary" disabled={loading} onClick={onRetry}>
          <RefreshCw aria-hidden="true" className="size-3.5" />
          Check again
        </Button>
        <a href={GUIDE_URL} className="text-accent underline">
          Read the upgrade guide
        </a>
      </div>
    </section>
  );
}
