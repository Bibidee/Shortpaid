// Regression tests for exact-amount verification of declared payments (external review, 2026-12-19).
// Two independent implementations: the evidence verifier's (no product imports) and the browser's.
import { describe, expect, it } from 'vitest';
import { checkDeclaredPayment, decimalToStroops } from '../scripts/lib/verify-payment.ts';
import { checkLivePayment, type LiveTx } from '../apps/web/src/lib/verify-payment.ts';

const USER = 'GUSER';
const ANCHOR = 'GANCHOR';
const HASH = 'a'.repeat(64);
const claim = (amount: string) => ({ hash: HASH, amount, memo: 'id:42' });
const rawTx = { hash: HASH, successful: true, source_account: USER, memo_type: 'id', memo: '42' };
const rawOp = (amount: string, id = '1', to = ANCHOR) => ({
  id,
  type: 'payment',
  to,
  asset_type: 'native',
  amount,
});
const live = (amounts: string[], over: Partial<LiveTx> = {}): LiveTx => ({
  found: true,
  successful: true,
  source: USER,
  memoType: 'id',
  memo: '42',
  ledger: 7,
  ops: amounts.map((a, i) => ({
    id: String(i + 1),
    type: 'payment',
    to: ANCHOR,
    asset: 'XLM',
    amount: a,
    amountStroops: decimalToStroops(a) ?? undefined,
  })),
  ...over,
});
const expectAcc = { source: USER, destination: ANCHOR };

describe('decimalToStroops (verifier)', () => {
  it('is exact and rejects non-decimal input', () => {
    expect(decimalToStroops('1.5')).toBe(15_000_000n);
    expect(decimalToStroops('2.0000000')).toBe(20_000_000n);
    expect(decimalToStroops('0.0000001')).toBe(1n);
    expect(decimalToStroops('1.00000001')).toBeNull();
    expect(decimalToStroops('1e3')).toBeNull();
    expect(decimalToStroops(1.5)).toBeNull();
  });
});

describe.each([
  [
    'evidence verifier',
    (amount: string, ops: string[] | null, tx: Record<string, unknown> | null = rawTx) => {
      const r = checkDeclaredPayment(
        claim(amount),
        expectAcc,
        tx,
        ops?.map((a, i) => rawOp(a, String(i + 1))) ?? null,
      );
      return r.status === 'ok' ? true : r.status === 'mismatch' ? false : null;
    },
  ],
  [
    'browser check',
    (amount: string, ops: string[] | null, tx: Record<string, unknown> | null = rawTx) => {
      const t: LiveTx =
        ops === null || tx === null
          ? { found: false, unavailable: 'Horizon unreachable' }
          : live(ops, { successful: tx.successful === true });
      return checkLivePayment(claim(amount), expectAcc, t).ok;
    },
  ],
])('%s: declared amount vs ledger operation', (_name, check) => {
  it('accepts the exact amount', () => expect(check('2', ['2.0000000'])).toBe(true));
  it('rejects a wrong claimed amount', () => expect(check('2', ['1.5000000'])).toBe(false));
  it('rejects a one-stroop difference either way', () => {
    expect(check('2', ['1.9999999'])).toBe(false);
    expect(check('2', ['2.0000001'])).toBe(false);
    expect(check('1.9999999', ['2.0000000'])).toBe(false);
  });
  it('finds the right operation among several payments', () => {
    expect(check('1.5', ['2.0000000', '1.5000000'])).toBe(true);
    expect(check('2', ['0.5000000', '0.7500000'])).toBe(false);
  });
  it('refuses when two operations both match (ambiguous)', () =>
    expect(check('2', ['2.0000000', '2.0000000'])).toBe(false));
  it('reports unavailable ledger evidence as unavailable, never verified', () =>
    expect(check('2', null)).toBeNull());
  it('rejects a failed transaction', () =>
    expect(check('2', ['2.0000000'], { ...rawTx, successful: false })).toBe(false));
});

describe('other attributes are still enforced', () => {
  it('memo, source and destination', () => {
    expect(
      checkDeclaredPayment({ ...claim('2'), memo: 'id:43' }, expectAcc, rawTx, [rawOp('2.0000000')]).status,
    ).toBe('mismatch');
    expect(
      checkDeclaredPayment(claim('2'), { ...expectAcc, source: 'GOTHER' }, rawTx, [rawOp('2.0000000')])
        .status,
    ).toBe('mismatch');
    expect(
      checkDeclaredPayment(claim('2'), expectAcc, rawTx, [rawOp('2.0000000', '1', 'GOTHER')]).status,
    ).toBe('mismatch');
    expect(checkLivePayment(claim('2'), expectAcc, live(['2.0000000'], { memo: '43' })).ok).toBe(false);
    expect(checkLivePayment(claim('2'), { ...expectAcc, source: 'GOTHER' }, live(['2.0000000'])).ok).toBe(
      false,
    );
  });
});
