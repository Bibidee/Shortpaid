// Direct, read-only reads of the public Stellar testnet Horizon from the visitor's browser. No server of ours involved.
import { parseStroops } from '@shortpaid/core';
import { HORIZON } from './evidence';

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

// Horizon responses are read as loosely typed JSON; every field we use is validated before display.
type HorizonJson = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type HorizonOp = Record<string, string | undefined>;

export interface LiveTx {
  found: boolean;
  unavailable?: string;
  successful?: boolean;
  ledger?: number;
  createdAt?: string;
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

async function get(path: string): Promise<{ status: number; json: HorizonJson } | { error: string }> {
  try {
    const r = await fetch(HORIZON + path, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    return { status: r.status, json: r.status === 200 ? await r.json() : null };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function networkPassphrase(): Promise<string | null> {
  const r = await get('/');
  return 'error' in r || r.status !== 200 ? null : (r.json.network_passphrase as string);
}

export async function readTx(hash: string): Promise<LiveTx> {
  if (!/^[0-9a-f]{64}$/.test(hash))
    return { found: false, unavailable: 'not a 64-character lowercase hex transaction hash' };
  const tx = await get(`/transactions/${hash}`);
  if ('error' in tx) return { found: false, unavailable: `Horizon unreachable: ${tx.error}` };
  if (tx.status === 404) return { found: false };
  if (tx.status !== 200) return { found: false, unavailable: `Horizon answered HTTP ${tx.status}` };
  const ops = await get(`/transactions/${hash}/operations?limit=200`);
  if ('error' in ops || ops.status !== 200)
    return { found: false, unavailable: 'operations could not be read' };
  return {
    found: true,
    successful: tx.json.successful === true,
    ledger: tx.json.ledger,
    createdAt: tx.json.created_at,
    memoType: tx.json.memo_type,
    memo: tx.json.memo,
    source: tx.json.source_account,
    ops: (ops.json._embedded.records as HorizonOp[]).map((o) => ({
      id: o.id ?? '',
      type: o.type ?? '',
      from: o.from,
      to: o.to,
      asset: o.asset_type === 'native' ? 'XLM' : `${o.asset_code}:${o.asset_issuer}`,
      amount: o.amount,
      amountStroops:
        typeof o.amount === 'string' && /^\d+\.\d{7}$/.test(o.amount) ? parseStroops(o.amount) : undefined,
    })),
  };
}

/**
 * Every successful payment from `from` to `to` carrying an `id` memo equal to `memo`, from the COMPLETE history of
 * `from`, read page by page to its end. If the history cannot be read to its end the answer is unavailable: absence
 * is only reported when the whole history was seen.
 */
export async function paymentsWithMemo(
  from: string,
  to: string,
  memo: string,
  maxPages = 20,
): Promise<{ hashes: string[]; pages: number } | { unavailable: string }> {
  const hashes: string[] = [];
  let cursor = '';
  for (let pages = 1; pages <= maxPages; pages++) {
    const r = await get(
      `/accounts/${from}/payments?order=asc&limit=200&join=transactions${cursor ? `&cursor=${cursor}` : ''}`,
    );
    if ('error' in r) return { unavailable: `Horizon unreachable: ${r.error}` };
    if (r.status !== 200) return { unavailable: `Horizon answered HTTP ${r.status}` };
    const recs = r.json._embedded.records as HorizonJson[];
    // absence is only shown by a history that starts at the account's creation (not pruned by the server)
    if (pages === 1 && !(recs[0]?.type === 'create_account' && recs[0]?.account === from))
      return { unavailable: "the account's history on this server does not start at its creation" };
    for (const x of recs)
      if (
        x.type === 'payment' &&
        x.transaction_successful === true &&
        x.from === from &&
        x.to === to &&
        x.transaction?.memo_type === 'id' &&
        x.transaction?.memo === memo &&
        !hashes.includes(x.transaction_hash)
      )
        hashes.push(x.transaction_hash as string);
    if (recs.length < 200) return { hashes, pages };
    const next = recs[recs.length - 1]?.paging_token as string | undefined;
    if (!next || next === cursor) return { unavailable: 'the history did not advance' };
    cursor = next;
  }
  return { unavailable: `history longer than ${maxPages} pages: not fully read` };
}
