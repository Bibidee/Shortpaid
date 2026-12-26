import { parseStroops, type Asset, type Network } from '@shortpaid/core';
import { HorizonError, type HorizonClient } from './horizon.ts';
import { parseAsset, parseMemo, parsePaymentRecord, type ParsedPayment } from './parse.ts';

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

/** Money arriving at an account, whoever sent it and however: a payment, a path payment or the account's creation. */
export interface Credit {
  operationId: string;
  txHash: string;
  from: string;
  asset: Asset;
  amountStroops: bigint;
  /** the transaction's text memo, or null when it has none or it is of another type */
  memoText: string | null;
  ledger: number | null;
  closedAt: string;
}

/**
 * The successful credit one raw payments-feed record (join=transactions) made to `account`, or null. A muxed
 * destination counts for its underlying account. An account_merge into the account carries no amount in the feed, so it
 * cannot be seen here (docs/limitations.md).
 */
export function creditTo(account: string, record: unknown): Credit | null {
  const r = record as Record<string, unknown>;
  if (!r || typeof r !== 'object') throw new RangeError('record is not an object');
  if (r.transaction_successful !== true) return null;
  const tx = r.transaction as Record<string, unknown> | undefined;
  let from: unknown, asset: Asset, amount: unknown;
  if (r.type === 'create_account') {
    if (r.account !== account) return null;
    [from, asset, amount] = [r.funder, { type: 'native' }, r.starting_balance];
  } else if (
    r.type === 'payment' ||
    r.type === 'path_payment_strict_receive' ||
    r.type === 'path_payment_strict_send'
  ) {
    if (r.to !== account) return null;
    [from, asset, amount] = [r.from, parseAsset(r), r.amount];
  } else return null;
  const memo = parseMemo(tx);
  return {
    operationId: String(r.id),
    txHash: String(r.transaction_hash),
    from: String(from),
    asset,
    amountStroops: parseStroops(String(amount)),
    memoText: memo.type === 'text' ? memo.value : null,
    ledger: typeof tx?.ledger === 'number' ? tx.ledger : null,
    closedAt: String(r.created_at),
  };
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
