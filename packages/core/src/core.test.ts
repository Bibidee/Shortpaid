import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  RECOVERY_STATES,
  RECOVERY_TRANSITIONS,
  canTransition,
  assertTransition,
  canonicalJson,
  formatStroops,
  isStickyHold,
  memoIdentity,
  parseStroops,
  sha256Hex,
} from './index.ts';

describe('amounts', () => {
  it('parses exact stroops without floating point', () => {
    expect(parseStroops('0')).toBe(0n);
    expect(parseStroops('1')).toBe(10_000_000n);
    expect(parseStroops('0.0000001')).toBe(1n);
    expect(parseStroops('10.0000001')).toBe(100_000_001n);
    expect(parseStroops('922337203685.4775807')).toBe(9_223_372_036_854_775_807n);
  });
  it('rejects malformed, negative, over-precise and overflowing input', () => {
    for (const bad of ['', '-1', '1.', '.5', '1.00000001', '1e3', ' 1', '1,5', '922337203685.4775808', 'NaN'])
      expect(() => parseStroops(bad), bad).toThrow(RangeError);
  });
  it('round-trips through the 7-digit decimal rendering', () => {
    for (const s of ['0.0000000', '0.0000001', '1.2345678'.slice(0, 9), '999.9999999', '10.0000000'])
      expect(formatStroops(parseStroops(s))).toBe(s);
    expect(() => formatStroops(-1n)).toThrow();
  });
});

describe('sha256', () => {
  it('matches node:crypto for assorted lengths including padding boundaries', () => {
    for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 1000]) {
      const text = 'a'.repeat(n);
      expect(sha256Hex(text), `len ${n}`).toBe(createHash('sha256').update(text).digest('hex'));
    }
    expect(sha256Hex('héllo ✓')).toBe(createHash('sha256').update('héllo ✓').digest('hex'));
    const bytes = new Uint8Array([0, 255, 1, 2, 3]);
    expect(sha256Hex(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
  });
});

describe('canonicalJson', () => {
  it('sorts keys, stringifies bigint and omits undefined', () => {
    expect(canonicalJson({ b: 1n, a: [{ z: 1, y: undefined, x: 2 }] })).toBe('{"a":[{"x":2,"z":1}],"b":"1"}');
  });
  it('is insensitive to key order', () => {
    expect(canonicalJson({ a: 1, b: { c: 2, d: 3 } })).toBe(canonicalJson({ b: { d: 3, c: 2 }, a: 1 }));
  });
});

describe('memoIdentity', () => {
  it('is exact for text, numeric for id, byte-based for hash', () => {
    expect(memoIdentity({ type: 'text', value: 'A' })).not.toBe(memoIdentity({ type: 'text', value: 'a' }));
    expect(memoIdentity({ type: 'id', value: '00042' })).toBe(memoIdentity({ type: 'id', value: '42' }));
    expect(memoIdentity({ type: 'id', value: '18446744073709551616' })).toBeNull();
    expect(memoIdentity({ type: 'id', value: 'abc' })).toBeNull();
    expect(memoIdentity({ type: 'hash', value: 'ab'.repeat(32) })).toBe(`hash:${'ab'.repeat(32)}`);
    expect(memoIdentity({ type: 'hash', value: 'zz' })).toBeNull();
    expect(memoIdentity({ type: 'none', value: '' })).toBeNull();
    expect(memoIdentity({ type: 'return', value: 'ab'.repeat(32) })).toBeNull();
  });
});

describe('recovery state machine', () => {
  it('every state has an entry and terminals have no exits', () => {
    expect(RECOVERY_STATES.sort()).toEqual(Object.keys(RECOVERY_TRANSITIONS).sort());
    expect(RECOVERY_TRANSITIONS.FINAL_CONFIRMED).toEqual([]);
    expect(RECOVERY_TRANSITIONS.REVOKED).toEqual([]);
  });
  it('permits only the specified moves', () => {
    expect(canTransition('PROPOSED', 'AUTHORIZED')).toBe(true);
    expect(canTransition('AUTHORIZED', 'SUBMISSION_PENDING')).toBe(true);
    expect(canTransition('SUBMISSION_PENDING', 'UNKNOWN_OUTCOME')).toBe(true);
    expect(canTransition('RECONCILE', 'SUBMISSION_PENDING')).toBe(true);
  });
  it('refuses re-authorising, skipping submission and leaving terminal states', () => {
    expect(canTransition('FINAL_CONFIRMED', 'AUTHORIZED')).toBe(false);
    expect(canTransition('PROPOSED', 'SUBMISSION_PENDING')).toBe(false);
    // REVIEW -> AUTHORIZED exists only as an explicit renewal of an approval that never signed anything; the store
    // refuses it for any recovery with a signed envelope (packages/store migration 4, tests/lifecycle-authorization)
    expect(canTransition('REVIEW', 'AUTHORIZED')).toBe(true);
    expect(canTransition('REVIEW', 'SUBMISSION_PENDING')).toBe(false);
    // REVIEW -> FINAL_CONFIRMED only records a stored envelope found applied on the ledger (store: signed only)
    expect(canTransition('REVIEW', 'FINAL_CONFIRMED')).toBe(true);
    expect(canTransition('REVOKED', 'FINAL_CONFIRMED')).toBe(false);
    expect(canTransition('SUBMISSION_PENDING', 'REVOKED')).toBe(false);
    expect(() => assertTransition('REVOKED', 'PROPOSED')).toThrow(/illegal/);
  });
  it('treats ambiguity as a sticky hold and other reviews as clearable', () => {
    expect(isStickyHold('REVIEW', 'AMBIGUOUS_ONE_TO_MANY')).toBe(true);
    expect(isStickyHold('REVIEW', 'AMBIGUOUS_MANY_TO_ONE')).toBe(true);
    expect(isStickyHold('REVIEW', 'AMOUNT_MISMATCH')).toBe(false);
    expect(isStickyHold('INCONCLUSIVE', 'LEDGER_UNAVAILABLE')).toBe(false);
  });
});
