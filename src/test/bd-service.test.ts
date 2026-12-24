import { promisify } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `execFile` carries a `util.promisify.custom` implementation, which is why
 * `promisify(execFile)` resolves to `{ stdout, stderr }` rather than a bare
 * string. The mock has to provide the same, or BdService would see a string.
 */
type ExecResult = { stdout: string; stderr: string };
type ExecImpl = (
  file: string,
  args: string[],
  options: Record<string, unknown>,
) => Promise<ExecResult>;

let impl: ExecImpl;
const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];

vi.mock('node:child_process', () => {
  const execFile = (): never => {
    throw new Error('callback form is not used');
  };
  Object.defineProperty(execFile, promisify.custom, {
    value: (file: string, args: string[], options: Record<string, unknown>) => {
      calls.push({ file, args, options });
      return impl(file, args, options);
    },
  });
  return { execFile };
});

const { BdService, BdError } = await import('../extension/bd/BdService');

function ok(stdout: string): ExecImpl {
  return async () => ({ stdout, stderr: '' });
}

function fail(error: Partial<{ code: number | string; stdout: string; stderr: string }>): ExecImpl {
  return async () => {
    throw Object.assign(new Error('exec failed'), { stdout: '', stderr: '', ...error });
  };
}

function service(): InstanceType<typeof BdService> {
  return new BdService({ cwd: '/repo' });
}

describe('BdService', () => {
  beforeEach(() => {
    calls.length = 0;
    impl = ok('[]');
  });

  it('parses a single journal record without expecting a wrapper', async () => {
    impl = ok('{"seq":1}\n');
    expect(await service().jsonLines(['events', 'tail'])).toEqual([{ seq: 1 }]);
    expect(calls[0].args).toEqual(['events', 'tail', '--json']);
  });

  it('parses multiple JSON Lines, CRLF and blank lines', async () => {
    impl = ok('\r\n{"seq":1}\r\n \r\n{"seq":2}\r\n');
    expect(await service().jsonLines(['events', 'tail'])).toEqual([{ seq: 1 }, { seq: 2 }]);
  });

  it('returns an empty page for empty JSON Lines stdout', async () => {
    impl = ok(' \n');
    expect(await service().jsonLines(['events', 'tail'])).toEqual([]);
  });

  it('rejects a malformed JSON line rather than accepting a partial page', async () => {
    impl = ok('{"seq":1}\ninvalid\n');
    await expect(service().jsonLines(['events', 'tail'])).rejects.toMatchObject({ rpcError: { kind: 'bad-output' } });
  });

  it('preserves the machine-readable retention window on CLI failure', async () => {
    impl = fail({ code: 1, stderr: 'note: retention enabled\n', stdout: '{"code":"events_journal_truncated","error":"pruned","head":80,"floor":40}' });
    await expect(service().jsonLines(['events', 'tail'])).rejects.toMatchObject({
      rpcError: { code: 'events_journal_truncated' }, output: { head: 80, floor: 40 },
    });
  });

  it('appends --json and returns a legacy bare array unchanged', async () => {
    impl = ok('[{"id":"bd-1","title":"one"}]');

    const result = await service().json<Array<{ id: string }>>(['list']);

    expect(calls[0].args).toEqual(['list', '--json']);
    expect(result).toEqual([{ id: 'bd-1', title: 'one' }]);
  });

  it('unwraps the schema_version envelope when bd emits one', async () => {
    impl = ok('{"schema_version":1,"data":[{"id":"bd-2"}]}');

    const result = await service().json<Array<{ id: string }>>(['list']);

    expect(result).toEqual([{ id: 'bd-2' }]);
  });

  it('leaves a keyed payload alone when it is not an envelope', async () => {
    impl = ok('{"schema_version":1,"built_in_statuses":[{"name":"open"}]}');

    const result = await service().json<{ built_in_statuses: unknown[] }>(['statuses']);

    expect(result.built_in_statuses).toHaveLength(1);
  });

  it('pins BD_JSON_ENVELOPE=0 so a user shell export cannot change the shape', async () => {
    await service().json(['list']);

    const env = calls[0].options.env as Record<string, string>;
    expect(env.BD_JSON_ENVELOPE).toBe('0');
  });

  it('maps a plain-text stderr failure onto a readable bd-error', async () => {
    impl = fail({ code: 1, stderr: 'Error: invalid issue type "epic,task"\nusage: ...' });

    await expect(service().json(['list'])).rejects.toMatchObject({
      rpcError: {
        kind: 'bd-error',
        message: 'invalid issue type "epic,task"',
        exitCode: 1,
      },
    });
  });

  it('maps a JSON stderr failure onto the same shape, keeping bd’s code', async () => {
    impl = fail({ code: 2, stderr: '{"error":"no such issue: bd-99","code":"NOT_FOUND"}' });

    await expect(service().json(['show', 'bd-99'])).rejects.toMatchObject({
      rpcError: { kind: 'bd-error', message: 'no such issue: bd-99', code: 'NOT_FOUND' },
    });
  });

  it('classifies a missing database as no-workspace, not a generic failure', async () => {
    impl = fail({ code: 1, stderr: 'Error: no .beads directory found; run bd init' });

    await expect(service().json(['list'])).rejects.toMatchObject({
      rpcError: { kind: 'no-workspace' },
    });
  });

  it.each(['ENOENT', 'EINVAL'] as const)(
    'reports a missing executable as bd-not-found and names the setting (code %s)',
    async (code) => {
      impl = fail({ code });

      const error = await service()
        .json(['list'])
        .catch((cause: unknown) => cause);

      expect(error).toBeInstanceOf(BdError);
      expect((error as InstanceType<typeof BdError>).rpcError.kind).toBe('bd-not-found');
      expect((error as InstanceType<typeof BdError>).rpcError.message).toContain('beadsDashboard.bdPath');
    },
  );

  // Node's own error for "execFile can't launch this without a shell" is not
  // stable across versions: measured on Node 22.15.0 on a real Windows
  // machine, pointing bdPath straight at an npm .cmd shim raises EINVAL, not
  // the ENOENT older Node/other setups raise for the same shim. Both mean
  // the same thing (retry through the shell), so both are covered here
  // rather than trusting one hardcoded assumption never re-measured against
  // a real Windows process.
  it.each(['ENOENT', 'EINVAL'] as const)(
    'retries through the shell once, for the Windows .cmd shim (code %s)',
    async (code) => {
      let attempt = 0;
      impl = async (_file, _args, options) => {
        attempt += 1;
        if (!options.shell) throw Object.assign(new Error('spawn failed'), { code });
        return { stdout: '[]', stderr: '' };
      };

      const bd = service();
      await bd.json(['list']);
      expect(attempt).toBe(2);

      // The shell answer is remembered, so the doomed attempt is not repeated.
      await bd.json(['list']);
      expect(attempt).toBe(3);
      expect(calls.at(-1)?.options.shell).toBe(true);
    },
  );

  it.each(['ENOENT', 'EINVAL'] as const)(
    'still reports bd-not-found when the shell retry says "not recognized" (code %s)',
    async (code) => {
      // cmd.exe launches even for a missing command and exits 1, so the shell
      // fallback must not let a genuine missing-binary failure degrade into a
      // generic bd-error.
      impl = async (_file, _args, options) => {
        if (!options.shell) throw Object.assign(new Error('spawn failed'), { code });
        throw Object.assign(new Error('Command failed'), {
          code: 1,
          stdout: '',
          stderr: "'bd' is not recognized as an internal or external command,\r\n",
        });
      };

      await expect(service().json(['list'])).rejects.toMatchObject({
        rpcError: { kind: 'bd-not-found' },
      });
    },
  );

  it.each(['ENOENT', 'EINVAL'] as const)(
    'surfaces a real bd failure from the shell retry unchanged (code %s)',
    async (code) => {
      // The shim resolved; bd itself failed. That must stay a bd-error.
      impl = async (_file, _args, options) => {
        if (!options.shell) throw Object.assign(new Error('spawn failed'), { code });
        throw Object.assign(new Error('Command failed'), {
          code: 1,
          stdout: '',
          stderr: 'Error: no such issue: bd-99',
        });
      };

      await expect(service().json(['show', 'bd-99'])).rejects.toMatchObject({
        rpcError: { kind: 'bd-error', message: 'no such issue: bd-99' },
      });
    },
  );

  // beads-ui-vscode-ext-e78: under full-suite worker-pool concurrency, both
  // the plain execFile attempt AND the shell fallback can transiently fail
  // to launch (ENOENT/EINVAL) even though `bd` is genuinely installed — the
  // OS-level process-creation load spikes, not a missing binary. This forces
  // that exact shape (both attempts fail once, then a later attempt
  // succeeds) to prove the bounded retry rides it out instead of surfacing
  // a false "Could not run bd".
  it.each(['ENOENT', 'EINVAL'] as const)(
    'rides out a transient spawn failure that clears on retry (code %s)',
    async (code) => {
      let call = 0;
      impl = async (_file, _args, options) => {
        call += 1;
        // First plain attempt: fails, as usual, sending spawnOnce to the
        // shell fallback. That shell fallback ALSO fails this one time
        // (simulating the OS-level process-creation hiccup) — only the
        // second spawnOnce attempt (driven by the outer retry loop) gets a
        // clean run.
        if (call <= 2) throw Object.assign(new Error('spawn failed'), { code });
        if (!options.shell) throw Object.assign(new Error('spawn failed'), { code });
        return { stdout: '[]', stderr: '' };
      };

      const result = await service().json(['list']);

      expect(result).toEqual([]);
      expect(call).toBeGreaterThan(2);
    },
  );

  it('still fails with bd-not-found when every retry hits the same missing binary', async () => {
    // A genuinely-missing bd fails identically on every attempt: the bounded
    // retry must not paper over that — it can only add latency before the
    // same BdError comes out.
    let attempts = 0;
    impl = async () => {
      attempts += 1;
      throw Object.assign(new Error('spawn failed'), { code: 'ENOENT' });
    };

    await expect(service().json(['list'])).rejects.toMatchObject({
      rpcError: { kind: 'bd-not-found' },
    });
    // 3 outer attempts x (1 plain + 1 shell) = 6, per SPAWN_RETRY_DELAYS_MS
    // having 2 entries (3 total attempts).
    expect(attempts).toBe(6);
  });

  it('reports unparseable output as bad-output rather than crashing', async () => {
    impl = ok('not json at all');

    await expect(service().json(['list'])).rejects.toMatchObject({
      rpcError: { kind: 'bad-output' },
    });
  });

  it('treats empty stdout as null instead of throwing', async () => {
    impl = ok('   ');

    await expect(service().json(['list'])).resolves.toBeNull();
  });

  it('coalesces identical concurrent reads into one process', async () => {
    let spawned = 0;
    impl = async () => {
      spawned += 1;
      return { stdout: '[]', stderr: '' };
    };

    const bd = service();
    await Promise.all([bd.jsonShared(['ready']), bd.jsonShared(['ready']), bd.jsonShared(['ready'])]);

    expect(spawned).toBe(1);
  });

  it('does not coalesce two argv lists that only a space-joined key would confuse', async () => {
    let spawned = 0;
    impl = async () => {
      spawned += 1;
      return { stdout: '[]', stderr: '' };
    };

    const bd = service();
    // These two join to the SAME key under a space separator, yet they are
    // different commands. The NUL separator keeps them apart, because a NUL
    // cannot occur inside an argv element.
    await Promise.all([
      bd.jsonShared(['list', '--status', 'open closed']),
      bd.jsonShared(['list', '--status open', 'closed']),
    ]);

    expect(spawned).toBe(2);
  });

  it('does not append --json to a mutating command', async () => {
    impl = ok('updated bd-1');

    await service().exec(['update', 'bd-1', '--status', 'closed']);

    expect(calls[0].args).toEqual(['update', 'bd-1', '--status', 'closed']);
  });

  it('honours a custom bd path from settings', async () => {
    await new BdService({ cwd: '/repo', bdPath: 'C:\\tools\\bd.exe' }).json(['list']);

    expect(calls[0].file).toBe('C:\\tools\\bd.exe');
  });

  describe('setBdPath', () => {
    it('spawns the new executable from the next call on', async () => {
      const bd = service();
      await bd.json(['list']);

      bd.setBdPath('/opt/homebrew/bin/bd');
      await bd.json(['list']);

      expect(calls.map((call) => call.file)).toEqual(['bd', '/opt/homebrew/bin/bd']);
      expect(bd.executable).toBe('/opt/homebrew/bin/bd');
    });

    it('treats an unset or blank path as plain bd, not as an empty argv[0]', async () => {
      const bd = new BdService({ cwd: '/repo', bdPath: '/opt/homebrew/bin/bd' });

      bd.setBdPath('   ');
      expect(bd.executable).toBe('bd');

      bd.setBdPath('/opt/homebrew/bin/bd');
      bd.setBdPath(undefined);
      expect(bd.executable).toBe('bd');

      await bd.json(['list']);
      expect(calls[0].file).toBe('bd');
    });

    it('forgets the shell fallback it learned about the previous executable', async () => {
      // The Windows `.cmd` retry: plain execFile ENOENTs, the shell run works,
      // and the answer is remembered for that binary only.
      impl = async (_file, _args, options) => {
        if (!options.shell) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
        return { stdout: '[]', stderr: '' };
      };

      const bd = new BdService({ cwd: '/repo', bdPath: 'bd.cmd' });
      await bd.json(['list']);
      expect(calls.at(-1)?.options.shell).toBe(true);

      impl = ok('[]');
      calls.length = 0;
      bd.setBdPath('C:\\tools\\bd.exe');
      await bd.json(['list']);

      expect(calls[0].options.shell).toBeUndefined();
    });

    it('does not hand a caller after the change an answer from the old path', async () => {
      let release: (() => void) | undefined;
      impl = (file) =>
        new Promise((resolve) => {
          release = () => resolve({ stdout: `[{"id":"${file}"}]`, stderr: '' });
        });

      const bd = service();
      const stale = bd.jsonShared<Array<{ id: string }>>(['ready']);
      const releaseStale = release;

      bd.setBdPath('/opt/homebrew/bin/bd');
      const fresh = bd.jsonShared<Array<{ id: string }>>(['ready']);
      const releaseFresh = release;

      releaseStale?.();
      releaseFresh?.();

      expect(await stale).toEqual([{ id: 'bd' }]);
      expect(await fresh).toEqual([{ id: '/opt/homebrew/bin/bd' }]);
      expect(calls.map((call) => call.file)).toEqual(['bd', '/opt/homebrew/bin/bd']);
    });

    it('lets a settling call from the old path retract only its own entry', async () => {
      const releases: Array<() => void> = [];
      impl = () =>
        new Promise((resolve) => {
          releases.push(() => resolve({ stdout: '[]', stderr: '' }));
        });

      const bd = service();
      const stale = bd.jsonShared(['ready']);
      bd.setBdPath('/opt/homebrew/bin/bd');
      const fresh = bd.jsonShared(['ready']);

      // The old path settles while the new one is still in flight; its cleanup
      // must not evict the entry the new path just registered.
      releases[0]();
      await stale;

      const joiner = bd.jsonShared(['ready']);
      expect(releases).toHaveLength(2); // joiner rode along; it did not spawn a third

      for (const release of releases.slice(1)) release();
      await Promise.all([fresh, joiner]);
    });
  });
});

describe('BdService schema mismatch', () => {
  // Output captured from bd 1.3.4 and 1.4.2 in throwaway workspaces.
  const warning = "Warning: this workspace's Dolt server is running without secure_file_priv.\nRestart it to apply the setting:\n  bd dolt stop && bd dolt start\n";
  const consent = 'database schema is at v66; this bd requires v74 (8 pending migration(s)), and bd no longer migrates a database without explicit consent';

  it.each([
    ['JSON refusal', JSON.stringify({ error: consent, schema_version: 1 }, null, 2), 66, 74],
    ['JSON refusal after a warning', warning + JSON.stringify({ error: consent }, null, 2), 66, 74],
    ['prose refusal', 'This database is at schema v66; this bd release uses schema v74.\nbd no longer upgrades a database automatically.', 66, 74],
    ['server refusal after a warning', `${warning}Error: failed to open database: schema version mismatch: database is at v66, binary expects v74; bd does not migrate`, 66, 74],
    ['prose refusal after a warning', `${warning}This database is at schema v66; this bd release uses schema v74.`, 66, 74],
    ['older bd on a newer database', JSON.stringify({ error: 'schema version mismatch: database is at v74, binary knows up to v66 (8 migrations ahead)' }), 74, 66],
  ])('recognises the %s', async (_name, stderr, database, required) => {
    impl = fail({ code: 1, stderr });
    await expect(service().json(['list'])).rejects.toMatchObject({
      rpcError: { kind: 'schema-mismatch', schema: { database, required } },
    });
  });

  it('reports the error, not the warning printed before it', async () => {
    impl = fail({ code: 1, stderr: `${warning}Error: unknown status "nope"` });
    await expect(service().exec(['update'])).rejects.toMatchObject({
      rpcError: { kind: 'bd-error', message: 'unknown status "nope"' },
    });
  });

  it('never passes migration consent on to bd', async () => {
    vi.stubEnv('BD_ALLOW_MIGRATE', '1');
    vi.stubEnv('BD_ALLOW_REMOTE_MIGRATE', '1');
    calls.length = 0;
    impl = ok('[]');
    try {
      await service().json(['list']);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(calls[0].options.env).not.toHaveProperty('BD_ALLOW_MIGRATE');
    expect(calls[0].options.env).not.toHaveProperty('BD_ALLOW_REMOTE_MIGRATE');
  });
});
