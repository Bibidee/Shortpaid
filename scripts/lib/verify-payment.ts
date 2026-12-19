// Independent check of one declared payment against raw Horizon JSON. Imports nothing from packages/ so the evidence
// verifier stays independent of the product. Amounts are compared as exact integer stroops; no floating point.

const DECIMAL = /^(\d{1,19})(?:\.(\d{1,7}))?$/;

/** Exact stroops from a decimal string with at most 7 fractional digits; null for anything else. */
export function decimalToStroops(s: unknown): bigint | null {
  if (typeof s !== 'string') return null;
  const m = DECIMAL.exec(s);
  if (!m) return null;
  return BigInt(m[1] as string) * 10_000_000n + BigInt(((m[2] ?? '') as string).padEnd(7, '0'));
}

export interface DeclaredPayment {
  hash: string;
  /** decimal XLM as declared in the evidence, e.g. "1.5" */
  amount: string;
  /** "<memo_type>:<memo>" as declared */
  memo: string;
}

export type PaymentCheck =
  | { status: 'ok'; operationId: string; stroops: bigint; detail: string }
  | { status: 'mismatch'; detail: string }
  | { status: 'unavailable'; detail: string };

/**
 * `tx` / `ops` are Horizon `/transactions/:hash` and its `/operations` records, or null when they could not be read.
 * The claim holds only if the transaction succeeded, came from `source`, carries the declared memo, and has exactly
 * one native payment operation to `destination` whose amount equals the declared amount to the stroop.
 */
export function checkDeclaredPayment(
  claim: DeclaredPayment,
  expect: { source: string; destination: string },
  tx: Record<string, unknown> | null,
  ops: Record<string, unknown>[] | null,
): PaymentCheck {
  if (tx === null || ops === null)
    return { status: 'unavailable', detail: 'ledger evidence could not be read' };
  const want = decimalToStroops(claim.amount);
  if (want === null)
    return { status: 'mismatch', detail: `declared amount ${JSON.stringify(claim.amount)} is not exact` };
  if (tx.hash !== undefined && tx.hash !== claim.hash)
    return { status: 'mismatch', detail: 'ledger returned another hash' };
  if (tx.successful !== true) return { status: 'mismatch', detail: 'transaction failed on the ledger' };
  if (tx.source_account !== expect.source) return { status: 'mismatch', detail: 'different source account' };
  if (`${String(tx.memo_type)}:${String(tx.memo ?? '')}` !== claim.memo)
    return {
      status: 'mismatch',
      detail: `memo ${String(tx.memo_type)}:${String(tx.memo ?? '')} ≠ declared ${claim.memo}`,
    };
  const toDest = ops.filter(
    (o) => o.type === 'payment' && o.to === expect.destination && o.asset_type === 'native',
  );
  if (toDest.length === 0) return { status: 'mismatch', detail: 'no native payment to the expected account' };
  const exact = toDest.filter((o) => decimalToStroops(o.amount) === want);
  if (exact.length !== 1) {
    const seen = toDest.map((o) => String(o.amount)).join(', ');
    return {
      status: 'mismatch',
      detail:
        exact.length === 0
          ? `declared ${claim.amount} XLM; ledger shows ${seen}`
          : `${exact.length} operations match ${claim.amount} XLM: attribution is ambiguous`,
    };
  }
  const op = exact[0] as Record<string, unknown>;
  return {
    status: 'ok',
    operationId: String(op.id),
    stroops: want,
    detail: `${String(op.amount)} XLM, operation ${String(op.id)}`,
  };
}
