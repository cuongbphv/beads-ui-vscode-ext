/**
 * Run the opt-in Beads qualification with verified Linux binaries.
 *
 *   node scripts/ci/beads-compat.mjs [1.0.0|1.2.2|1.3.1|1.4.2]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Each Beads line with a Dolt it accepts; 1.4 refuses anything below Dolt 2.6.0.
 * Lines without one predate the events journal and run embedded only.
 */
const qualified = {
  '1.0.0': { beads: '7057db1e92428fcf5c08d5dc6b07ead57e588b262cba78b9a26893d55bd29fdb' },
  '1.2.2': { beads: '8140098a51d3b81d5548d1c5e6db1a2d9930e5d141efe2a4bff7d079c4d321e8' },
  '1.3.1': {
    beads: '3219443a9734b89b93fb16ee8d65844759fa1b3cd3cf139c606b7353cfb0715c',
    dolt: ['2.4.0', 'cd08696de8d185aa194c930f62cdf4a3599084534e589fbcb0d2207d1bc37370'],
  },
  '1.4.2': {
    beads: '14b7d8edd3c45a1799f45bdfdfcf1a57dd85a83ec05432d9bcc8f4eb434d676b',
    dolt: ['2.6.0', 'a8d4c2e2e94b85fd3592cb80748044f846ccfd03d25a536ed1f754baf7da6401'],
  },
};

/** Creates the database that a newer schema must refuse. */
const OLD_SCHEMA = '1.3.1';
const version = process.argv[2] ?? OLD_SCHEMA;
if (!Object.hasOwn(qualified, version)) {
  throw new Error(`Unknown Beads version ${version}; expected one of ${Object.keys(qualified).join(', ')}`);
}

function beadsRelease(name, beadsVersion) {
  return {
    name,
    binary: 'bd',
    url: `https://github.com/gastownhall/beads/releases/download/v${beadsVersion}/beads_${beadsVersion}_linux_amd64.tar.gz`,
    sha256: qualified[beadsVersion].beads,
  };
}

const { dolt } = qualified[version];
const releases = [
  beadsRelease('bd', version),
  ...(dolt ? [{
    name: 'dolt',
    binary: 'dolt',
    url: `https://github.com/dolthub/dolt/releases/download/v${dolt[0]}/dolt-linux-amd64.tar.gz`,
    sha256: dolt[1],
  }] : []),
  ...(version === '1.4.2' ? [beadsRelease('bd-old', OLD_SCHEMA)] : []),
];

function findBinary(dir, name) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findBinary(full, name);
      if (found) return found;
    } else if (entry.isFile() && entry.name === name) {
      return full;
    }
  }
  return undefined;
}

if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('This qualification runner requires Linux x64');
}

const root = mkdtempSync(path.join(tmpdir(), 'beads-compat-ci-'));
try {
  const binaries = new Map();
  for (const release of releases) {
    const archive = path.join(root, `${release.name}.tar.gz`);
    const unpacked = path.join(root, release.name);
    execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '3', '--output', archive, release.url], { timeout: 180_000 });
    const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
    if (actual !== release.sha256) {
      throw new Error(`${release.name} SHA-256 mismatch: expected ${release.sha256}, got ${actual}`);
    }
    execFileSync('mkdir', ['-p', unpacked]);
    execFileSync('tar', ['-xzf', archive, '-C', unpacked], { timeout: 60_000 });
    const binary = findBinary(unpacked, release.binary);
    if (!binary) throw new Error(`${release.name} binary missing from verified archive`);
    chmodSync(binary, 0o755);
    binaries.set(release.name, binary);
  }

  const env = { ...process.env, BEADS_COMPAT_BD: binaries.get('bd') };
  if (binaries.has('bd-old')) env.BEADS_COMPAT_OLD_BD = binaries.get('bd-old');
  delete env.BEADS_DIR;
  if (dolt) env.PATH = `${path.dirname(binaries.get('dolt'))}${path.delimiter}${env.PATH ?? ''}`;
  console.log(execFileSync(binaries.get('bd'), ['version'], { env, encoding: 'utf8', timeout: 10_000 }).trim());
  if (dolt) console.log(execFileSync(binaries.get('dolt'), ['version'], { env, encoding: 'utf8', timeout: 10_000 }).trim());
  const suites = ['src/test/bd-versions-live.test.ts', ...(dolt ? ['src/test/bd-events-live.test.ts', 'src/test/bd-guards-live.test.ts'] : [])];
  execFileSync('npm', ['test', '--', '--run', ...suites], {
    env,
    stdio: 'inherit',
    timeout: 12 * 60_000,
  });
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
}
