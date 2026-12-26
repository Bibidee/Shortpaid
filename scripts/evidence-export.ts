// Build the public evidence bundle.
//
//   pnpm evidence:export
//
// 1. writes evidence/manifest.json (deterministic: file list + sha256 per run, run-level summaries)
// 2. copies evidence/ into apps/web/public/evidence/ so the static site can replay and re-verify it
//
// Nothing here talks to the network. Secrets cannot reach this path: evidence is produced by a redaction-gated writer,
// and this script re-scans every file it copies for secret-key shapes and refuses to publish on a hit.
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const SRC = 'evidence';
const DEST = 'apps/web/public/evidence';
const SECRET_SEED = /\bS[A-Z2-7]{55}\b/; // Stellar secret-key shape
const FORBIDDEN = [/operator[-_]?token\s*["':=]/i, /BEGIN [A-Z ]*PRIVATE KEY/];

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const list = (dir: string, pre = ''): string[] =>
  readdirSync(dir).flatMap((e) =>
    statSync(join(dir, e)).isDirectory() ? list(join(dir, e), pre + e + '/') : [pre + e],
  );

const runs = existsSync(join(SRC, 'runs'))
  ? readdirSync(join(SRC, 'runs'))
      .filter((d) => statSync(join(SRC, 'runs', d)).isDirectory())
      .sort()
  : [];
if (runs.length === 0) {
  console.error('no evidence runs to export');
  process.exit(1);
}

function startFromId(id: string): string {
  const m = /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(id);
  if (!m) throw new Error(`cannot derive start time from run id ${id}`);
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

const manifestRuns = runs.map((id) => {
  const dir = join(SRC, 'runs', id);
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  const files = list(dir).map((p) => {
    const buf = readFileSync(join(dir, p));
    if (SECRET_SEED.test(buf.toString('utf8')) || FORBIDDEN.some((r) => r.test(buf.toString('utf8')))) {
      console.error(`REFUSING to export: secret-shaped content in ${join(dir, p)}`);
      process.exit(1);
    }
    return { path: p, sha256: sha(buf), bytes: buf.length };
  });
  const m = run.metrics;
  return {
    run_id: id,
    batch: run.batch as string,
    counted: run.counted as boolean,
    mode: run.mode as string,
    provider: run.provider as string,
    code_commit: run.commit as string,
    working_tree_dirty: run.working_tree_dirty as boolean,
    // runs written before 2026-12-18T21:20Z stored the run id in started_utc: derive the start from the id instead
    started_utc: startFromId(id),
    finished_utc: run.finished_utc as string,
    summary: {
      cases: m.n_cases,
      eligible_missed: m.eligible_missed,
      detection_tp: m.detection_tp,
      healthy_controls: m.healthy_controls,
      healthy_false_proposals: m.healthy_false_proposals,
      invalid_or_ambiguous: m.invalid_or_ambiguous,
      invalid_refused: m.invalid_refused,
      recoveries_confirmed: m.recoveries_confirmed,
      duplicate_payouts: m.duplicate_payouts,
      time_to_flag_s: m.time_to_flag_s,
      failed_cases: (run.cases as { case: string; pass: Record<string, boolean> }[])
        .filter((c) => !Object.values(c.pass).every(Boolean))
        .map((c) => c.case),
    },
    files,
  };
});

const crashRoot = join(SRC, 'crash');
const crashRuns = existsSync(crashRoot)
  ? readdirSync(crashRoot)
      .filter((d) => statSync(join(crashRoot, d)).isDirectory())
      .sort()
      .map((id) => {
        const dir = join(crashRoot, id);
        for (const p of list(dir)) {
          const t = readFileSync(join(dir, p), 'utf8');
          if (SECRET_SEED.test(t) || FORBIDDEN.some((r) => r.test(t))) {
            console.error(`REFUSING to export: secret-shaped content in ${join(dir, p)}`);
            process.exit(1);
          }
        }
        const c = JSON.parse(readFileSync(join(dir, 'crash.json'), 'utf8'));
        return {
          run_id: id,
          code_commit: c.commit as string,
          working_tree_dirty: c.working_tree_dirty as boolean,
          all_pass: c.all_pass as boolean,
          total_payout_payments_on_chain: c.total_payout_payments_on_chain as number,
          cases: (c.cases as Record<string, string>[]).map((x) => ({
            case: x.case,
            crash_point: x.crash_point,
            state_after_crash: x.state_after_crash,
            final_state: x.final_state,
            outbound_tx_hash: x.outbound_tx_hash,
            expected_amount: x.expected_amount,
          })),
        };
      })
  : [];

// SP-ANCHOR-1: records from SDF's testnet reference anchor (independent provider), read-only reconciliation
const anchorRoot = join(SRC, 'anchor');
const anchorRuns = existsSync(anchorRoot)
  ? readdirSync(anchorRoot)
      .filter((d) => statSync(join(anchorRoot, d)).isDirectory())
      .sort()
      .map((id) => {
        const dir = join(anchorRoot, id);
        for (const p of list(dir)) {
          const t = readFileSync(join(dir, p), 'utf8');
          if (SECRET_SEED.test(t) || FORBIDDEN.some((r) => r.test(t)) || /eyJ[\w-]{10,}\./.test(t)) {
            console.error(`REFUSING to export: secret- or token-shaped content in ${join(dir, p)}`);
            process.exit(1);
          }
        }
        const r = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
        return {
          run_id: id,
          protocol: r.protocol as string,
          code_commit: r.git_revision as string,
          working_tree_dirty: r.working_tree_dirty as boolean,
          anchor: r.anchor.home_domain as string,
          all_pass: r.all_pass as boolean,
          metrics: {
            ...r.metrics,
            healthy_cases: (r.results as { case: string }[]).filter((c) => c.case.startsWith('H')).length,
          },
          latency_ms_until_anchor_left_pending: r.latency_ms_until_anchor_left_pending,
        };
      })
  : [];

// SP-RECEIPT runs: one testnet recovery with a signed resolution receipt (and, since 2026-12-21, refusals)
const receiptRoot = join(SRC, 'receipts');
const receiptRuns = existsSync(receiptRoot)
  ? readdirSync(receiptRoot)
      .filter((d) => statSync(join(receiptRoot, d)).isDirectory())
      .sort()
      .map((id) => {
        const dir = join(receiptRoot, id);
        for (const p of list(dir)) {
          const t = readFileSync(join(dir, p), 'utf8');
          if (SECRET_SEED.test(t) || FORBIDDEN.some((r) => r.test(t))) {
            console.error(`REFUSING to export: secret-shaped content in ${join(dir, p)}`);
            process.exit(1);
          }
        }
        const r = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
        const rc = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
        return {
          run_id: id,
          code_commit: r.git_revision as string,
          receipt_schema: rc.receipt.schema as string,
          disposition: rc.receipt.disposition as string,
          customer_tx: (r.customer_tx?.txHash ?? null) as string | null,
          payout_tx: (r.outcome?.txHash ?? null) as string | null,
          verification_exit_code: r.verification_exit_code as number,
          doctored_copy_exit_code: r.doctored_copy_exit_code as number,
          refusals: ((r.refusals ?? []) as Record<string, unknown>[]).map((x) => ({
            case: x.case as string,
            result: x.verdict
              ? `${(x.verdict as { classification: string }).classification}/${(x.verdict as { reason: string | null }).reason ?? '-'}; ${x.propose as string}`
              : `${(x.outcome as { status: string }).status}: ${String((x.outcome as { detail?: string }).detail ?? '')}`,
            pass: x.pass as boolean,
          })),
          pass: r.pass as boolean,
          how_to_check: r.how_to_check as string,
        };
      })
  : [];

// saved runs of the /live page, shown when Testnet is down
const liveRoot = join(SRC, 'live');
for (const p of existsSync(liveRoot) ? list(liveRoot) : []) {
  const t = readFileSync(join(liveRoot, p), 'utf8');
  if (SECRET_SEED.test(t) || FORBIDDEN.some((r) => r.test(t))) {
    console.error(`REFUSING to export: secret-shaped content in ${join(liveRoot, p)}`);
    process.exit(1);
  }
}

const mutationPath = join(SRC, 'mutation', 'results.json');
const mutation = existsSync(mutationPath) ? JSON.parse(readFileSync(mutationPath, 'utf8')) : null;

const manifest = {
  schema: 'shortpaid-evidence-manifest-1',
  network: 'Test SDF Network ; September 2015',
  honesty: {
    provider:
      "Recovery runs use a CONTROLLED PROVIDER FIXTURE (ours). anchor_runs are read-only reconciliation against SDF's public testnet reference anchor; no action is taken against it.",
    payout: 'A testnet XLM transfer standing in for a payout. Not bank delivery. No fiat.',
    verification:
      'Run `pnpm evidence:verify` (independent of the matcher) to re-read the declared transactions from Horizon.',
  },
  runs: manifestRuns,
  crash_runs: crashRuns,
  anchor_runs: anchorRuns,
  receipt_runs: receiptRuns,
  mutation: mutation && {
    commit: mutation.commit,
    mutants: mutation.mutants.length,
    caught: mutation.mutants.filter((m: { caught: boolean }) => m.caught).length,
    survived: mutation.survived,
  },
};
writeFileSync(join(SRC, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

rmSync(DEST, { recursive: true, force: true });
mkdirSync(DEST, { recursive: true });
cpSync(join(SRC, 'runs'), join(DEST, 'runs'), { recursive: true });
if (existsSync(crashRoot)) cpSync(crashRoot, join(DEST, 'crash'), { recursive: true });
if (existsSync(anchorRoot)) cpSync(anchorRoot, join(DEST, 'anchor'), { recursive: true });
if (existsSync(liveRoot)) cpSync(liveRoot, join(DEST, 'live'), { recursive: true });
if (existsSync(receiptRoot)) cpSync(receiptRoot, join(DEST, 'receipts'), { recursive: true });
if (existsSync(join(SRC, 'mutation')))
  cpSync(join(SRC, 'mutation'), join(DEST, 'mutation'), { recursive: true });
cpSync(join(SRC, 'manifest.json'), join(DEST, 'manifest.json'));
console.log(`exported ${runs.length} run(s) -> ${DEST} and evidence/manifest.json`);
