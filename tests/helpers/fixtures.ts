import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluate, parseStroops, type IntentRecord, type LedgerOperation } from '@shortpaid/core';
import { migrate, openDb, Store, type Db } from '@shortpaid/store';

export const DEST = 'GANCHORRECEIVINGACCOUNTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const SENDER = 'GCUSTOMERSENDERACCOUNTCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
export const RECIPIENT = 'GRECIPIENTTESTACCOUNTDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
export const PAYOUT = 'GPAYOUTACCOUNTEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE';

export const T0 = Date.parse('2026-12-18T10:00:00Z');
export const iso = (offsetSeconds: number): string => new Date(T0 + offsetSeconds * 1000).toISOString();

export function tmpPath(name = 'test.sqlite'): string {
  return join(mkdtempSync(join(tmpdir(), 'shortpaid-')), name);
}

export function makeIntent(n: number, o: Partial<IntentRecord> = {}): IntentRecord {
  return {
    id: `ext-${n}`,
    externalId: `ext-${n}`,
    network: 'testnet',
    asset: { type: 'native' },
    destination: DEST,
    memo: { type: 'text', value: `sp-${String(n).padStart(4, '0')}` },
    amountStroops: parseStroops('10.0000000'),
    createdAt: iso(0),
    expiryAt: iso(3600),
    recipient: RECIPIENT,
    ...o,
  };
}

export function makeOp(n: number, o: Partial<LedgerOperation> = {}): LedgerOperation {
  return {
    operationId: `op-${n}`,
    txHash: `tx-${n}`,
    network: 'testnet',
    type: 'payment',
    source: SENDER,
    destination: DEST,
    asset: { type: 'native' },
    amountStroops: parseStroops('10.0000000'),
    memo: { type: 'text', value: `sp-${String(n).padStart(4, '0')}` },
    success: true,
    closedAt: iso(60),
    ...o,
  };
}

export function openStore(path = tmpPath(), clock?: () => string): { store: Store; db: Db; path: string } {
  const db = openDb(path);
  migrate(db);
  const store = new Store(db, clock ? { clock } : {});
  return { store, db, path };
}

/** Seed one intent + its operation, run the matcher and persist the verdict; returns the intent id. */
export function seedMatched(store: Store, n: number, pendingState = 'pending_sender'): string {
  const intent = makeIntent(n);
  const op = makeOp(n);
  store.upsertIntentSnapshot({
    providerScope: 'fixture',
    intent,
    providerState: pendingState,
    providerVersion: 1,
    claimKey: null,
  });
  store.commitScanPage('acct:test', `cursor-${n}`, [{ op, ledger: 100 + n, rawEvidenceHash: `hash-${n}` }]);
  const stored = store.getIntent(intent.id);
  if (!stored) throw new Error('seed failed');
  const verdicts = evaluate({
    intents: [stored],
    ops: store.listOperations(),
    provider: { [stored.id]: { state: stored.providerState, version: stored.providerVersion } },
    now: iso(60 + 31),
    ledger: 'ok',
  });
  store.saveVerdicts(verdicts, 'testnet');
  return intent.id;
}
