// Browser-side check of one declared payment against what the visitor's browser just read from Horizon.
// Exact integer stroops via the core parser; a transaction with several payments must contain exactly one that
// matches the declared amount to the expected account.
import { parseStroops } from '@shortpaid/core';

/** The fields of a live Horizon read this check uses (structurally the same as `LiveTx` in ./horizon). */
export interface LiveTx {
  found: boolean;
  unavailable?: string;
  successful?: boolean;
  ledger?: number;
  memoType?: string;
  memo?: string;
  source?: string;
  ops?: {
    id: string;
    type: string;
    from?: string;
    to?: string;
    asset: string;
    amount?: string;
    amountStroops?: bigint;
  }[];
}

export interface DeclaredPayment {
  hash: string;
  amount: string;
  memo: string;
}

export type PaymentCheck =
  { ok: true; detail: string } | { ok: false; detail: string } | { ok: null; detail: string };

function exact(amount: string): bigint | null {
  try {
    return parseStroops(amount);
  } catch {
    return null;
  }
}

export function checkLivePayment(
  claim: DeclaredPayment,
  expect: { source: string; destination: string },
  t: LiveTx,
): PaymentCheck {
  if (t.unavailable) return { ok: null, detail: `testnet unreachable: ${t.unavailable}` };
  if (!t.found) return { ok: false, detail: 'not found on testnet' };
  const want = exact(claim.amount);
  if (want === null) return { ok: false, detail: `declared amount ${claim.amount} is not exact` };
  if (t.successful !== true) return { ok: false, detail: 'transaction failed on the ledger' };
  if (t.source !== expect.source) return { ok: false, detail: 'different source account' };
  const memo = `${t.memoType}:${t.memo ?? ''}`;
  if (memo !== claim.memo) return { ok: false, detail: `memo ${memo} ≠ declared ${claim.memo}` };
  const toDest = (t.ops ?? []).filter(
    (o) => o.type === 'payment' && o.to === expect.destination && o.asset === 'XLM',
  );
  if (toDest.length === 0) return { ok: false, detail: 'no XLM payment to the anchor account' };
  const hits = toDest.filter((o) => o.amountStroops !== undefined && o.amountStroops === want);
  const seen = toDest.map((o) => o.amount ?? '?').join(', ');
  if (hits.length === 0)
    return { ok: false, detail: `declared ${claim.amount} XLM, ledger shows ${seen} XLM` };
  if (hits.length > 1)
    return { ok: false, detail: `${hits.length} payments of ${claim.amount} XLM: ambiguous` };
  const memoText = t.memoType === 'text' ? ` "${t.memo}"` : '';
  return { ok: true, detail: `${hits[0]?.amount} XLM, memo ${t.memoType}${memoText}, ledger ${t.ledger}` };
}

/**
 * What a visitor states about a transaction on /verify. A claim holds only if the transaction succeeded and exactly
 * one native XLM payment operation pays the claimed amount to the claimed destination (both on the same operation).
 * Returns the reasons it does not hold; empty means it holds.
 */
export function checkClaim(t: LiveTx, claim: { amount?: string; to?: string }): string[] {
  if (!t.found || !t.ops) return [];
  const amount = claim.amount?.trim() ?? '';
  const to = claim.to?.trim() ?? '';
  if (!amount && !to) return [];
  const bad: string[] = [];
  if (t.successful !== true) bad.push('the transaction failed on the ledger, so it paid nothing');
  let want: bigint | null = null;
  if (amount) {
    want = exact(amount);
    if (want === null) bad.push('claimed amount is not a valid 7-decimal XLM amount');
  }
  if (amount && want === null) return bad;
  const xlm = t.ops.filter((o) => o.type === 'payment' && o.asset === 'XLM');
  const hits = xlm.filter((o) => (want === null || o.amountStroops === want) && (!to || o.to === to));
  const what = [amount && `exactly ${amount} XLM`, to && 'to the claimed destination']
    .filter(Boolean)
    .join(' ');
  if (xlm.length === 0) bad.push('no native XLM payment operation in this transaction');
  else if (hits.length === 0) bad.push(`no single XLM payment operation pays ${what}`);
  else if (hits.length > 1) bad.push(`${hits.length} operations pay ${what}: ambiguous`);
  return bad;
}

export interface RunPaymentExpectation {
  source: string;
  destination: string;
  amountStroops: bigint;
  /** The payment must be the transaction's only operation (recovery payouts are built that way). */
  onlyOperation?: boolean;
  memoPrefix?: string;
}

/** A payment a saved run declares, against a fresh read: success, source, native XLM, exact amount, exactly one. */
export function checkRunPayment(t: LiveTx, e: RunPaymentExpectation): PaymentCheck {
  if (t.unavailable) return { ok: null, detail: t.unavailable };
  if (!t.found) return { ok: null, detail: 'not found (testnet reset?)' };
  const where = `ledger ${t.ledger}`;
  if (t.successful !== true) return { ok: false, detail: `${where}: transaction failed` };
  if (t.source !== e.source) return { ok: false, detail: `${where}: different source account` };
  if (e.memoPrefix !== undefined && !(t.memo ?? '').startsWith(e.memoPrefix))
    return { ok: false, detail: `${where}: memo does not start with ${e.memoPrefix}` };
  const ops = t.ops ?? [];
  if (e.onlyOperation && ops.length !== 1)
    return { ok: false, detail: `${where}: ${ops.length} operations, expected exactly 1` };
  const hits = ops.filter(
    (o) =>
      o.type === 'payment' &&
      o.asset === 'XLM' &&
      o.to === e.destination &&
      (o.from === undefined || o.from === e.source) &&
      o.amountStroops === e.amountStroops,
  );
  if (hits.length === 0) return { ok: false, detail: `${where}: declared amount NOT found` };
  if (hits.length > 1) return { ok: false, detail: `${where}: ${hits.length} matching payments, ambiguous` };
  return { ok: true, detail: `${where}, ${hits[0]?.amount} XLM to the expected account as declared` };
}
