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
  ops?: { id: string; type: string; to?: string; asset: string; amount?: string; amountStroops?: bigint }[];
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
