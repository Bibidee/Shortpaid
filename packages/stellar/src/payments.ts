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
  /** Horizon answered 404: the account does not exist (it has no history at all) */
  notFound?: boolean;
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
  if (status === 404) return { items: [], nextCursor: cursor ?? '', rawCount: 0, raw: [], notFound: true };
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

/**
 * Where an account's available history starts, from the FIRST record of its ascending payments feed (cursor null).
 * Horizon lists an account's create_account operation first; if that record is not there, older history has been
 * pruned (or the server is partial) and the history only reaches `boundary`: the end of the available pages is then
 * NOT proof that nothing happened before it.
 */
export type HistoryOrigin =
  { kind: 'creation'; at: string } | { kind: 'boundary'; at: string } | { kind: 'empty' };
export function historyOrigin(account: string, firstRaw: unknown): HistoryOrigin {
  const r = firstRaw as { type?: string; account?: string; created_at?: string } | undefined;
  if (!r) return { kind: 'empty' };
  const at = typeof r.created_at === 'string' ? r.created_at : '';
  return r.type === 'create_account' && r.account === account
    ? { kind: 'creation', at }
    : { kind: 'boundary', at };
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
