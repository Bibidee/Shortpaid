// Full-lifecycle benchmark (continuation brief step 19). Drives the real runner (Reconciler, SQLite store, provider
// fixture over loopback HTTP, fake Horizon over loopback HTTP) through complete recoveries and measures each phase:
// scan -> propose -> approve -> execute (ledger guards, provider claim, signing, submission, confirmation,
// acknowledgement). Also measures the refusal path and a crash-then-resume recovery.
//
// What this does NOT measure: Stellar testnet latency (ledger close ~5 s, Horizon round trips) or a real provider. The
// fake Horizon answers in-process, so these numbers are Shortpaid's own overhead, not end-to-end wall time on a network.
//
//   node scripts/bench-lifecycle.ts [--cases 1,10,50] [--no-write]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import type { CrashPoint } from '@shortpaid/runner';
import { World } from '../tests/helpers/world.ts';

const argv = process.argv.slice(2);
const flag = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const SIZES = (flag('--cases') ?? '1,10,50').split(',').map(Number);

type Phase = 'scan' | 'propose' | 'approve' | 'execute';
const round = (x: number) => Math.round(x * 10) / 10;
function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
  return {
    n: s.length,
    median: round(q(0.5)),
    p95: round(q(0.95)),
    max: round(s[s.length - 1] ?? 0),
  };
}
async function timed<T>(f: () => Promise<T>): Promise<[number, T]> {
  const t0 = performance.now();
  const v = await f();
  return [performance.now() - t0, v];
}

/** N missed payments, one scan, then each recovery through to acknowledgement. */
async function happy(n: number) {
  const w = await World.create({ payoutCap: 10_000_000_000n });
  try {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const s = await w.createIntent((1 + i / 1000).toFixed(7));
      await w.drop(s);
      w.customerPays(s);
      ids.push(s.intent.id);
    }
    await w.runPastGrace();
    const [scanMs, sum] = await timed(() => w.recon.scan());
    const proposable = sum.verdicts.filter((v) => (v as { proposal?: boolean }).proposal).length;
    if (proposable !== n) throw new Error(`expected ${n} proposals, got ${proposable}`);
    const per: Record<Exclude<Phase, 'scan'>, number[]> = { propose: [], approve: [], execute: [] };
    const total: number[] = [];
    for (const id of ids) {
      const [p] = await timed(() => w.recon.propose(id));
      const [a, ok] = await timed(() => w.recon.approve(id, 'operator'));
      if (!ok.ok) throw new Error(`approve refused for ${id}`);
      const [e, out] = await timed(() => w.recon.execute(id));
      if (out.status !== 'CONFIRMED') throw new Error(`execute ${id}: ${out.status}`);
      per.propose.push(p);
      per.approve.push(a);
      per.execute.push(e);
      total.push(p + a + e);
    }
    const payouts = w.payoutsOnLedger();
    if (payouts !== n) throw new Error(`expected ${n} payouts on the ledger, found ${payouts}`);
    const acked = ids.filter((id) => w.store.getRecovery(id)?.providerCompletedAt).length;
    return {
      cases: n,
      scanMs: round(scanMs),
      perRecoveryMs: {
        propose: stats(per.propose),
        approve: stats(per.approve),
        execute: stats(per.execute),
        proposeApproveExecute: stats(total),
      },
      checks: { payoutsOnLedger: payouts, acknowledged: acked },
    };
  } finally {
    await w.close();
  }
}

/** An underpaid payment: the scan must classify it and the runner must refuse to propose. */
async function refusal(reps: number) {
  const scan: number[] = [];
  const refuse: number[] = [];
  for (let i = 0; i < reps; i++) {
    const w = await World.create();
    try {
      const s = await w.createIntent('10.0000000');
      await w.drop(s);
      w.customerPays(s, { amount: '9.0000000' });
      await w.runPastGrace();
      const [ms] = await timed(() => w.recon.scan());
      scan.push(ms);
      const [r, err] = await timed(() =>
        w.recon.propose(s.intent.id).then(
          () => null,
          (e: Error) => e,
        ),
      );
      if (!err) throw new Error('an underpaid payment was proposed');
      refuse.push(r);
      if (w.payoutsOnLedger() !== 0) throw new Error('refusal path paid');
    } finally {
      await w.close();
    }
  }
  return { reps, scanMs: stats(scan), proposeRefusedMs: stats(refuse) };
}

/** Crash right after the submission (simulated in-process), reopen the store, resume: exactly one payout. */
async function crashResume(reps: number) {
  const resume: number[] = [];
  for (let i = 0; i < reps; i++) {
    const w = await World.create();
    try {
      const s = await w.createIntent('3.0000000');
      await w.drop(s);
      w.customerPays(s);
      await w.runPastGrace();
      await w.recon.scan();
      await w.recon.propose(s.intent.id);
      await w.recon.approve(s.intent.id, 'operator');
      const crashing = w.newReconciler((p: CrashPoint) => {
        if (p === 'afterSubmitBeforeRecord') throw new Error('crash');
      });
      await crashing.execute(s.intent.id).catch(() => undefined);
      const fresh = w.newReconciler();
      const [ms, out] = await timed(() => fresh.resumeAll());
      const o = out[s.intent.id];
      if (o?.status !== 'CONFIRMED') throw new Error(`resume: ${o?.status}`);
      if (w.payoutsOnLedger() !== 1) throw new Error('crash-resume did not end with exactly one payout');
      resume.push(ms);
    } finally {
      await w.close();
    }
  }
  return {
    reps,
    crashPoint: 'afterSubmitBeforeRecord',
    simulation:
      'the crash is an exception thrown at the hook inside the process; its finally block releases the execution lease. A killed process leaves the lease held, so a real resume first waits up to the 60 s lease (docs/limitations.md); that wait is excluded',
    resumeMs: stats(resume),
  };
}

const revision = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
})();

const lifecycle = [];
for (const n of SIZES) {
  const r = await happy(n);
  console.log(
    `${String(n).padStart(4)} recoveries: scan ${r.scanMs} ms; per recovery median ${r.perRecoveryMs.proposeApproveExecute.median} ms, p95 ${r.perRecoveryMs.proposeApproveExecute.p95} ms (execute median ${r.perRecoveryMs.execute.median} ms)`,
  );
  lifecycle.push(r);
}
const ref = await refusal(10);
console.log(
  `refusal (underpaid): scan median ${ref.scanMs.median} ms, refused in median ${ref.proposeRefusedMs.median} ms`,
);
const crash = await crashResume(10);
console.log(`crash after submit -> resume: median ${crash.resumeMs.median} ms, p95 ${crash.resumeMs.p95} ms`);

const out = {
  schema: 'shortpaid.bench-lifecycle/1',
  at: new Date().toISOString(),
  revision,
  machine: {
    cpu: cpus()[0]?.model ?? 'unknown',
    cores: cpus().length,
    memoryGiB: Math.round(totalmem() / 2 ** 30),
    node: process.version,
  },
  environment:
    'offline: real runner, SQLite files, provider fixture and fake Horizon over loopback HTTP on one shared cloud container',
  excludes: 'Stellar network latency (ledger close, Horizon round trips) and any real provider latency',
  note: 'single run; expect run-to-run variance; measurements, not targets',
  lifecycle,
  refusal: ref,
  crashResume: crash,
};
if (!argv.includes('--no-write')) {
  mkdirSync('evidence/bench', { recursive: true });
  const file = `evidence/bench/lifecycle-${out.at.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.json`;
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  console.log(`wrote ${file}`);
}
