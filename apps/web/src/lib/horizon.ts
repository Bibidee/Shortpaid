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
