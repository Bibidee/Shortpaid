import type { Network } from '@shortpaid/core';
import { HorizonError, type HorizonClient } from './horizon.ts';
import { parsePaymentRecord, type ParsedPayment } from './parse.ts';

export interface PaymentsPage {
  items: ParsedPayment[];
  /** paging_token of the last raw record (including skipped types), or the input cursor when empty */
  nextCursor: string;
  rawCount: number;
  /** raw records exactly as received, for evidence export */
  raw: unknown[];
}

/** One bounded page of an account's payment feed, oldest first, including failed transactions. */
export async function fetchPaymentsPage(
  h: HorizonClient,
  account: string,
  network: Network,
  cursor: string | null,
  limit = 50,
): Promise<PaymentsPage> {
  const q = new URLSearchParams({
    order: 'asc',
    limit: String(Math.min(Math.max(limit, 1), 200)),
    join: 'transactions',
    include_failed: 'true',
  });
  if (cursor) q.set('cursor', cursor);
  const { status, json } = await h.get(`/accounts/${encodeURIComponent(account)}/payments?${q}`);
  if (status === 404) return { items: [], nextCursor: cursor ?? '', rawCount: 0, raw: [] };
  const embedded = (json as { _embedded?: { records?: unknown[] } } | null)?._embedded?.records;
  if (!Array.isArray(embedded))
    throw new HorizonError('bad_response', 'payments page lacks _embedded.records');
  const items: ParsedPayment[] = [];
  for (const rec of embedded) {
    const p = parsePaymentRecord(rec, network);
    if (p) items.push(p);
  }
  const last = embedded.at(-1) as { paging_token?: string } | undefined;
  return { items, nextCursor: last?.paging_token ?? cursor ?? '', rawCount: embedded.length, raw: embedded };
}

export interface TxLookup {
  found: boolean;
  successful?: boolean;
  ledger?: number;
  createdAt?: string;
  raw?: unknown;
}

export async function lookupTransaction(h: HorizonClient, hash: string): Promise<TxLookup> {
  const { status, json } = await h.get(`/transactions/${encodeURIComponent(hash)}`);
  if (status === 404) return { found: false };
  const j = json as { successful?: boolean; ledger?: number; created_at?: string; hash?: string } | null;
  if (!j || j.hash !== hash)
    throw new HorizonError('bad_response', 'transaction lookup returned a different hash');
  return {
    found: true,
    successful: j.successful === true,
    ledger: Number(j.ledger),
    createdAt: String(j.created_at),
    raw: json,
  };
}
