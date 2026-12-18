import {
  canonicalJson,
  parseStroops,
  sha256Hex,
  type Asset,
  type LedgerOperation,
  type Memo,
  type Network,
} from '@shortpaid/core';

export interface ParsedPayment {
  op: LedgerOperation;
  ledger: number;
  pagingToken: string;
  rawEvidenceHash: string;
}

const RECEIPT_TYPES = new Set(['payment', 'path_payment_strict_receive', 'path_payment_strict_send']);

type Rec = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === 'string' ? v : '');

export function parseAsset(r: Rec): Asset {
  const t = s(r.asset_type);
  if (t === 'native') return { type: 'native' };
  if (t === 'credit_alphanum4' || t === 'credit_alphanum12')
    return { type: t, code: s(r.asset_code), issuer: s(r.asset_issuer) };
  throw new RangeError(`unsupported asset_type ${t}`);
}

export function parseMemo(tx: Rec | undefined): Memo {
  const t = s(tx?.memo_type) || 'none';
  if (t === 'none') return { type: 'none', value: '' };
  if (t === 'text' || t === 'id' || t === 'hash' || t === 'return') return { type: t, value: s(tx?.memo) };
  throw new RangeError(`unsupported memo_type ${t}`);
}

/**
 * Convert one Horizon payment-feed record (fetched with join=transactions) to a ledger operation.
 * Non-receipt operation types (create_account, ...) return null. The hash covers the record exactly as received.
 */
export function parsePaymentRecord(record: unknown, network: Network): ParsedPayment | null {
  const r = record as Rec;
  if (!r || typeof r !== 'object') throw new RangeError('record is not an object');
  const type = s(r.type);
  if (!RECEIPT_TYPES.has(type)) return null;
  const tx = (r.transaction ?? undefined) as Rec | undefined;
  if (!tx) throw new RangeError('record lacks joined transaction (request join=transactions)');
  const toMuxed = s(r.to_muxed);
  return {
    op: {
      operationId: s(r.id),
      txHash: s(r.transaction_hash),
      network,
      type,
      source: s(r.from) || s(r.source_account),
      destination: toMuxed || s(r.to),
      asset: parseAsset(r),
      amountStroops: parseStroops(s(r.amount)),
      memo: parseMemo(tx),
      success: r.transaction_successful === true,
      closedAt: s(r.created_at),
    },
    ledger: Number(tx.ledger),
    pagingToken: s(r.paging_token),
    rawEvidenceHash: sha256Hex(canonicalJson(record)),
  };
}
