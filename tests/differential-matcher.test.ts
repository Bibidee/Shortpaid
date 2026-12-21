// Differential / property test (takeover §5, §21): the indexed matcher must return exactly what the pre-optimization
// matcher returned, verdict for verdict (classification, reason, hold, proposal, operation ids, evidence digest), over
// thousands of seeded random worlds built so that collisions, duplicates, strays and ambiguity are common.
import { describe, expect, it } from 'vitest';
import {
  evaluate,
  type Asset,
  type IntentRecord,
  type LedgerOperation,
  type LedgerStatus,
  type Memo,
} from '@shortpaid/core';
import { evaluate as evaluateBaseline } from './reference/match-baseline.ts';

function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DESTS = [
  'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H',
  'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7',
];
const ISSUER = 'GCGGZKBA63NRHNAJPVR7WFC3QO35QZDXILCOTVSGMFKNBEEMJKTO4X6E';
const ASSETS: Asset[] = [{ type: 'native' }, { type: 'credit_alphanum4', code: 'USDC', issuer: ISSUER }];
const AMOUNTS = [10_000_000n, 10_000_001n, 25_000_000n];
// several encodings of the same identity on purpose (id 7 / 007, hash hex / base64), plus unusable memos
const MEMOS: Memo[] = [
  { type: 'text', value: 'sp-a' },
  { type: 'text', value: 'sp-b' },
  { type: 'text', value: 'sp-c' },
  { type: 'id', value: '7' },
  { type: 'id', value: '007' },
  { type: 'hash', value: 'ab'.repeat(32) },
  { type: 'hash', value: Buffer.from('ab'.repeat(32), 'hex').toString('base64') },
  { type: 'none', value: '' },
  { type: 'text', value: '' },
];
const STATES = ['pending_sender', 'pending_receiver', 'completed', 'expired', 'mystery'];
const LEDGER: LedgerStatus[] = ['ok', 'ok', 'ok', 'ok', 'partial', 'timeout', 'cursor_reset'];
const T0 = Date.parse('2026-12-20T10:00:00Z');

function world(r: () => number) {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const nI = 1 + Math.floor(r() * 6);
  const nO = Math.floor(r() * 14);
  const intents: IntentRecord[] = Array.from({ length: nI }, (_, k) => ({
    id: `i${k}`,
    externalId: `e${k}`,
    network: 'testnet',
    asset: pick(ASSETS),
    destination: pick(DESTS),
    memo: pick(MEMOS),
    amountStroops: pick(AMOUNTS),
    createdAt: new Date(T0 - 600_000).toISOString(),
    expiryAt: new Date(T0 + (r() < 0.2 ? -60_000 : 600_000)).toISOString(),
    recipient: DESTS[1] as string,
  }));
  const ops: LedgerOperation[] = Array.from({ length: nO }, (_, k) => ({
    // occasional duplicate operation ids exercise dedupe
    operationId: String(100 + (r() < 0.1 ? 0 : k)),
    txHash: `tx${k}`,
    network: 'testnet',
    type: r() < 0.9 ? 'payment' : 'create_account',
    source: DESTS[1] as string,
    destination: pick(DESTS),
    asset: pick(ASSETS),
    amountStroops: pick(AMOUNTS),
    memo: pick(MEMOS),
    success: r() < 0.85,
    closedAt: new Date(T0 - 900_000 + Math.floor(r() * 1_800_000)).toISOString(),
  }));
  const provider: Record<string, { state: string; version: number }> = {};
  for (const i of intents)
    if (r() < 0.9) provider[i.id] = { state: pick(STATES), version: 1 + Math.floor(r() * 3) };
  return {
    intents,
    ops,
    provider,
    now: new Date(T0 + Math.floor(r() * 120_000)).toISOString(),
    ledger: pick(LEDGER),
    policy: { version: 'diff', graceMs: 30_000 },
  };
}

describe('indexed matcher = pre-optimization matcher', () => {
  it('agrees on 5,000 seeded random worlds', () => {
    const r = prng(20261221);
    const seen = new Set<string>();
    for (let n = 0; n < 5000; n++) {
      const input = world(r);
      const a = evaluate(input);
      const b = evaluateBaseline(input);
      expect(a, `world ${n}`).toEqual(b);
      for (const v of a) seen.add(`${v.classification}/${v.reason ?? '-'}`);
    }
    // the generator must actually reach the interesting outcomes, or agreement proves little
    for (const must of [
      'MATCHED/-',
      'WAITING/-',
      'ALREADY_PROCESSED/-',
      'REVIEW/AMBIGUOUS_ONE_TO_MANY',
      'REVIEW/AMBIGUOUS_MANY_TO_ONE',
      'REVIEW/MEMO_MISMATCH',
      'REVIEW/AMOUNT_MISMATCH',
      'REVIEW/INTENT_MEMO_REQUIRED',
      'INCONCLUSIVE/LEDGER_COVERAGE_INCOMPLETE',
    ])
      expect([...seen], must).toContain(must);
  });
});
