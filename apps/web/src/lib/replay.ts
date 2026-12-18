// Re-run the REAL core matcher in the browser over saved raw Horizon records and the saved provider record.
import {
  evaluate,
  formatStroops,
  parseStroops,
  type IntentRecord,
  type LedgerOperation,
  type Verdict,
} from '@shortpaid/core';
import { parsePaymentRecord } from '@shortpaid/parse';
import { loadRaw, type CaseRecord, type RunJson } from './evidence';

export interface ProviderSnapshot {
  id: string;
  external_id: string;
  state: string;
  version: number;
  destination: string;
  memo: { type: 'text' | 'id' | 'hash' | 'return' | 'none'; value: string };
  asset: { type: 'native' };
  amount: string;
  recipient_test_account: string;
  created_at: string;
  expiry_at: string;
  callbacks: {
    operation_id: string;
    status: string;
    attempts: number;
    observed_at: string;
    last_attempt_at: string;
  }[];
  history: { version: number; state: string; at: string; note: string }[];
}

export interface Replay {
  intent: IntentRecord;
  ops: LedgerOperation[];
  provider: ProviderSnapshot;
  closedAtMs: number;
}

export async function loadReplay(run: RunJson, c: CaseRecord): Promise<Replay> {
  const [feed, provider] = await Promise.all([
    loadRaw<unknown[]>(run.run_id, 'receiving-account-payments.json'),
    loadRaw<ProviderSnapshot>(run.run_id, `provider-${c.intent_id}.json`),
  ]);
  const ops: LedgerOperation[] = [];
  for (const rec of feed) {
    const p = parsePaymentRecord(rec, 'testnet');
    if (p && p.op.destination === run.accounts.receiving) ops.push(p.op);
  }
  const intent: IntentRecord = {
    id: provider.id,
    externalId: provider.external_id,
    network: 'testnet',
    asset: { type: 'native' },
    destination: provider.destination,
    memo: provider.memo,
    amountStroops: parseStroops(provider.amount),
    createdAt: provider.created_at,
    expiryAt: provider.expiry_at,
    recipient: provider.recipient_test_account,
  };
  const gt = ops.find((o) => o.operationId === c.ground_truth_operation_id);
  const closedAtMs = Date.parse((gt ?? ops[0])!.closedAt);
  return { intent, ops, provider, closedAtMs };
}

/** provider record as it stood at `atMs`, from the saved provider history */
export function providerAt(p: ProviderSnapshot, atMs: number): { state: string; version: number } {
  let cur = p.history[0] ?? { state: 'pending_sender', version: 1 };
  for (const h of p.history) if (Date.parse(h.at) <= atMs) cur = h;
  return { state: cur.state, version: cur.version };
}

export function replayAt(
  r: Replay,
  atMs: number,
): { verdict: Verdict; provider: { state: string; version: number } } {
  const provider = providerAt(r.provider, atMs);
  const [verdict] = evaluate({
    intents: [r.intent],
    ops: r.ops,
    provider: { [r.intent.id]: provider },
    now: new Date(atMs).toISOString(),
    ledger: 'ok',
  });
  return { verdict: verdict as Verdict, provider };
}

export const amountText = (s: bigint) => `${formatStroops(s)} XLM`;
