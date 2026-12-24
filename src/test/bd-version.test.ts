import { describe, expect, it } from 'vitest';

import { isNewer, sameMinor } from '../extension/bd/version';

describe('isNewer', () => {
  it.each([
    ['1.4.2', '1.3.4', true], ['1.10.0', '1.9.9', true], ['2.0.0', '1.99.99', true], ['1.4.2', 'v1.4.1', true],
    ['1.4.2', '1.4.2', false], ['1.3.4', '1.4.0', false], ['1.4.2', 'unknown', false], [undefined, '1.4.2', false],
  ])('%s over %s → %s', (candidate, current, expected) => {
    expect(isNewer(candidate, current)).toBe(expected);
  });
});

it('treats an unreadable version as a different release line', () => {
  expect(sameMinor('1.4.0', '1.4.2')).toBe(true);
  expect(sameMinor('1.3.4', '1.4.2')).toBe(false);
  expect(sameMinor('unknown', 'unknown')).toBe(false);
});
