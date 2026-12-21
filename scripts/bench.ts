// Performance benchmark (takeover §21). Measures, on this machine, the store and matcher work one scan does at a given
// ledger size. Writes evidence/bench/<utc>.json with the machine and revision; numbers are measurements, not targets.
//
//   node scripts/bench.ts [--ops 10000,100000] [--intents 1000] [--no-write]
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { evaluate, type LedgerOperation, type Network } from '@shortpaid/core';
import { Store, migrate, openDb, type ProviderIntentSnapshot } from '@shortpaid/store';

const argv = process.argv.slice(2);
const flag = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const SIZES = (flag('--ops') ?? '10000,100000').split(',').map(Number);
const INTENTS = Number(flag('--intents') ?? 1000);
const network: Network = 'testnet';
const DEST = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const SRC = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

// deterministic generator (mulberry32) so runs are comparable
let seed = 0x5eed;
const rnd = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

function timed<T>(f: () => T): { ms: number; value: T } {
  const t0 = performance.now();
  const value = f();
  return { ms: Math.round((performance.now() - t0) * 10) / 10, value };
}

function run(nOps: number) {
  const dir = mkdtempSync(join(tmpdir(), 'shortpaid-bench-'));
  try {
    const db = openDb(join(dir, 'bench.sqlite'));
    migrate(db);
    const clock = Date.parse('2026-12-20T00:00:00Z');
    const store = new Store(db, { clock: () => new Date(clock).toISOString() });
    // intents: each has a unique memo; about half are paid exactly once, a few twice, the rest unpaid
    const snaps: ProviderIntentSnapshot[] = [];
    for (let i = 0; i < INTENTS; i++)
      snaps.push({
        providerScope: 'fixture',
        intent: {
          id: `int-${i}`,
          externalId: `ext-${i}`,
          network,
          asset: { type: 'native' },
          destination: DEST,
          memo: { type: 'text', value: `sp-${i.toString(16).padStart(6, '0')}` },
          amountStroops: 10_000_000n + BigInt(i),
          createdAt: new Date(clock - 3_600_000).toISOString(),
          expiryAt: new Date(clock + 3_600_000).toISOString(),
          recipient: SRC,
        },
        providerState: 'pending_sender',
        providerVersion: 1,
        claimKey: null,
      });
    const ingestIntents = timed(() => {
      for (const s of snaps) store.upsertIntentSnapshot(s);
    });
    // operations: payments for some intents, the rest unrelated traffic with random memos
    const ops: { op: LedgerOperation; ledger: number; rawEvidenceHash: string }[] = [];
    for (let k = 0; k < nOps; k++) {
      const forIntent = k < INTENTS * 0.6 ? Math.floor(rnd() * INTENTS) : -1;
      const memo = forIntent >= 0 ? `sp-${forIntent.toString(16).padStart(6, '0')}` : `x-${k}`;
      ops.push({
        op: {
          operationId: String(1_000_000 + k),
          txHash: k.toString(16).padStart(64, '0'),
          network,
          type: 'payment',
          source: SRC,
          destination: DEST,
          asset: { type: 'native' },
          amountStroops:
            forIntent >= 0 ? 10_000_000n + BigInt(forIntent) : BigInt(1 + Math.floor(rnd() * 1e9)),
          memo: { type: 'text', value: memo },
          success: true,
          closedAt: new Date(clock - 600_000 + k).toISOString(),
        },
        ledger: 1000 + Math.floor(k / 10),
        rawEvidenceHash: k.toString(16),
      });
    }
    const ingestOps = timed(() => {
      for (let p = 0; p < ops.length; p += 200)
        store.commitScanPage('payments:bench', String(p), ops.slice(p, p + 200));
    });
    const load = timed(() => ({ intents: store.listIntents(), ops: store.listOperations() }));
    const provider = Object.fromEntries(
      load.value.intents.map((i) => [i.id, { state: i.providerState, version: i.providerVersion }]),
    );
    const match = timed(() =>
      evaluate({
        intents: load.value.intents,
        ops: load.value.ops,
        provider,
        now: new Date(clock).toISOString(),
        ledger: 'ok',
        policy: { version: 'bench', graceMs: 30_000 },
      }),
    );
    const save = timed(() => store.saveVerdicts(match.value, network));
    const counts: Record<string, number> = {};
    for (const v of match.value) counts[v.classification] = (counts[v.classification] ?? 0) + 1;
    const plan = db
      .all(
        "EXPLAIN QUERY PLAN SELECT raw_evidence_hash FROM ledger_operations WHERE network = 'testnet' AND operation_id = '1'",
      )
      .map((r) => String(r.detail));
    db.close();
    return {
      operations: nOps,
      intents: INTENTS,
      ms: {
        ingestIntents: ingestIntents.ms,
        ingestOperations: ingestOps.ms,
        loadFromStore: load.ms,
        evaluate: match.ms,
        saveVerdicts: save.ms,
        evaluationCycle: Math.round((load.ms + match.ms + save.ms) * 10) / 10,
      },
      classifications: counts,
      operationLookupPlan: plan,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const revision = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
})();
const results = SIZES.map((n) => {
  const r = run(n);
  console.log(
    `${String(n).padStart(7)} ops, ${INTENTS} intents: evaluate ${r.ms.evaluate} ms, cycle ${r.ms.evaluationCycle} ms, ingest ${r.ms.ingestOperations} ms`,
  );
  return r;
});
const out = {
  schema: 'shortpaid.bench/1',
  at: new Date().toISOString(),
  revision,
  machine: {
    cpu: cpus()[0]?.model ?? 'unknown',
    cores: cpus().length,
    memoryGiB: Math.round(totalmem() / 2 ** 30),
    node: process.version,
  },
  note: 'single run per size on a shared cloud container; expect run-to-run variance',
  results,
};
if (!argv.includes('--no-write')) {
  mkdirSync('evidence/bench', { recursive: true });
  const file = `evidence/bench/bench-${out.at.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.json`;
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  console.log(`wrote ${file}`);
}
