import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Guards the frozen protocol (docs/validation.md §0): the matcher acceptance cases may only change
 * together with a Change-log entry and a refreshed docs/validation.lock.
 */
describe('frozen validation protocol', () => {
  it('tests/fixtures/cases.ts matches docs/validation.lock', () => {
    const lock = readFileSync(new URL('../docs/validation.lock', import.meta.url), 'utf8').trim();
    const [expected] = lock.split(/\s+/);
    const actual = createHash('sha256')
      .update(readFileSync(new URL('./fixtures/cases.ts', import.meta.url)))
      .digest('hex');
    expect(
      actual,
      'Frozen cases changed: add a dated Change-log row to docs/validation.md, then refresh docs/validation.lock',
    ).toBe(expected);
  });

  it('the change log exists and names the frozen protocol id', () => {
    const doc = readFileSync(new URL('../docs/validation.md', import.meta.url), 'utf8');
    expect(doc).toContain('SP-VAL-1');
    expect(doc).toContain('## Change log');
  });
});
