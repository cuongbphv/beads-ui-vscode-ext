/** Comparing bd releases by the version string bd prints. */

type Release = [major: number, minor: number, patch: number];

function parse(version: string | undefined): Release | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

/** False when either side is unreadable: a dev build is never told to update. */
export function isNewer(candidate: string | undefined, current: string | undefined): boolean {
  const [a, b] = [parse(candidate), parse(current)];
  if (!a || !b) return false;
  const at = a.findIndex((part, i) => part !== b[i]);
  return at !== -1 && a[at] > b[at];
}

/** Only patch releases of one minor line are assumed to share a database schema. */
export function sameMinor(a: string, b: string): boolean {
  const [x, y] = [parse(a), parse(b)];
  return x !== undefined && y !== undefined && x[0] === y[0] && x[1] === y[1];
}
