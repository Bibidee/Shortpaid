// Seed a LOCAL, OFFLINE demo database from a saved evidence run (no network, no keys, no payments).
//
//   pnpm demo:seed [--run <run-id>] [--force]
//
// Reads evidence/runs/<run>/raw/*, loads the intents, ledger operations and verdicts into var/demo.sqlite at the
// moment the run finished its observation window, so you can inspect the stored case state with real SQLite and the
// real store/matcher. It does NOT recreate the payments or the recovery: those are on the public testnet.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { evaluate, parseStroops, type IntentRecord } from '@shortpaid/core';
import { parsePaymentRecord } from '@shortpaid/stellar';
import { Store, migrate, openDb } from '@shortpaid/store';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.indexOf(`--${n}`);
const manifest = JSON.parse(readFileSync('evidence/manifest.json', 'utf8')) as {
  runs: { run_id: string; counted: boolean }[];
};
const runId =
  flag('run') >= 0
    ? (argv[flag('run') + 1] as string)
    : manifest.runs.filter((r) => r.counted).at(-1)?.run_id;
if (!runId) {
  console.error('no evidence run available');
  process.exit(1);
}
const dir = `evidence/runs/${runId}`;
const run = JSON.parse(readFileSync(`${dir}/run.json`, 'utf8')) as {
  accounts: { receiving: string };
  cases: { intent_id: string; shortpaid_timeline: { at: string }[] }[];
};
const DB = 'var/demo.sqlite';
mkdirSync('var', { recursive: true });
if (existsSync(DB)) {
  if (flag('force') < 0) {
    console.error(`${DB} exists; pass --force to replace it (it is a local demo file only)`);
    process.exit(1);
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(DB + suffix, { force: true });
}

const lastAt = run.cases
  .flatMap((c) => c.shortpaid_timeline.map((t) => t.at))
  .sort()
  .at(-1) as string;
const db = openDb(DB);
migrate(db);
const store = new Store(db, { clock: () => lastAt });

const feed = JSON.parse(readFileSync(`${dir}/raw/receiving-account-payments.json`, 'utf8')) as unknown[];
const scan = feed.flatMap((rec) => {
  const p = parsePaymentRecord(rec, 'testnet');
  return p && p.op.destination === run.accounts.receiving
    ? [{ op: p.op, ledger: p.ledger, rawEvidenceHash: p.rawEvidenceHash }]
    : [];
});
store.commitScanPage(`payments:${run.accounts.receiving}`, 'seed', scan);

const providerState: Record<string, { state: string; version: number }> = {};
for (const f of readdirSync(`${dir}/raw`).filter((n) => n.startsWith('provider-'))) {
  const p = JSON.parse(readFileSync(`${dir}/raw/${f}`, 'utf8')) as {
    id: string;
    external_id: string;
    destination: string;
    memo: { type: 'text'; value: string };
    amount: string;
    recipient_test_account: string;
    created_at: string;
    expiry_at: string;
    history: { version: number; state: string; at: string }[];
  };
  // provider record as it stood at the end of the observation window (not its later "completed" state)
  let cur = p.history[0] as { version: number; state: string; at: string };
  for (const h of p.history) if (Date.parse(h.at) <= Date.parse(lastAt)) cur = h;
  providerState[p.id] = { state: cur.state, version: cur.version };
  const intent: IntentRecord = {
    id: p.id,
    externalId: p.external_id,
    network: 'testnet',
    asset: { type: 'native' },
    destination: p.destination,
    memo: p.memo,
    amountStroops: parseStroops(p.amount),
    createdAt: p.created_at,
    expiryAt: p.expiry_at,
    recipient: p.recipient_test_account,
  };
  store.upsertIntentSnapshot({
    providerScope: 'fixture',
    intent,
    providerState: cur.state,
    providerVersion: cur.version,
    claimKey: null,
  });
}
const verdicts = evaluate({
  intents: store.listIntents(),
  ops: store.listOperations(),
  provider: providerState,
  now: lastAt,
  ledger: 'ok',
});
store.saveVerdicts(verdicts, 'testnet');
console.log(
  `seeded ${DB} from ${runId} (evaluated at ${lastAt}); ${scan.length} ledger operations, ${verdicts.length} intents`,
);
for (const v of verdicts)
  console.log(
    `  ${v.intentId}  ${v.classification}${v.reason ? '/' + v.reason : ''}${v.proposal ? '  [proposal]' : ''}${v.hold ? '  hold=' + v.hold : ''}`,
  );
