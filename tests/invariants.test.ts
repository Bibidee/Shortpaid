// Financial invariants as an executable model (post-takeover §4; docs/invariants.md). Seeded random schedules of
// operator actions, crashes, restarts, lost and rejected submissions, clock jumps past approval and envelope
// windows, a second deployment with its own database, and provider outages are run against the real runner. After
// EVERY step the ledger and the runner's records are checked against the invariants below. A step may fail or be
// refused: that is allowed; only a broken invariant fails the test.
/* eslint-disable @typescript-eslint/no-explicit-any -- a test drives private failure paths through loose shapes */
import { afterEach, describe, expect, it } from 'vitest';
import { RECOVERY_TRANSITIONS, obligationMemo, type RecoveryState } from '@shortpaid/core';
import type { CrashPoint } from '@shortpaid/runner';
import type { ProviderPort } from '@shortpaid/provider';
import type { ProviderIntentSnapshot } from '@shortpaid/store';
import { copyFileSync, rmSync } from 'node:fs';
import { tmpPath } from './helpers/fixtures.ts';
import { World } from './helpers/world.ts';

function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** states from which `to` can be reached through legal transitions (including staying put) */
function reachable(from: RecoveryState, to: RecoveryState): boolean {
  const seen = new Set<RecoveryState>([from]);
  const q: RecoveryState[] = [from];
  while (q.length) {
    const s = q.shift()!;
    if (s === to) return true;
    for (const n of RECOVERY_TRANSITIONS[s])
      if (!seen.has(n)) {
        seen.add(n);
        q.push(n);
      }
  }
  return false;
}

const ON_LEDGER_OK: ReadonlySet<RecoveryState> = new Set([
  'SUBMISSION_PENDING',
  'UNKNOWN_OUTCOME',
  'RECONCILE',
  'FINAL_CONFIRMED',
  'REVIEW',
]);
const CRASHES: CrashPoint[] = [
  'afterProviderClaim',
  'afterEnvelopeStored',
  'beforeSubmit',
  'afterSubmitBeforeRecord',
  'afterConfirmedBeforeProviderComplete',
];

interface Case {
  s: ProviderIntentSnapshot;
  /** the customer paid AND the provider dropped the record: the only cases that may ever be paid out */
  eligible: boolean;
  dropped: boolean;
  memo: string | null;
}

let w: World | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const stats = { crashes: 0, payouts: 0, refusals: 0, restores: 0, races: 0, laxWorlds: 0 };

async function runSchedule(seed: number, steps: number): Promise<string[]> {
  const r = prng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  w = await World.create({ validWindowSeconds: 120 });
  const W = w;
  // a third of the worlds have a provider that does NOT enforce claims (accepts every claim): then only the ledger
  // guards stand between a second deployment, a restored database or a retry and a second payout
  const laxProvider = r() < 0.35;
  if (laxProvider) stats.laxWorlds++;
  const real = W.client;
  const lax: ProviderPort = {
    scope: real.scope,
    capabilities: real.capabilities,
    listIntents: () => real.listIntents(),
    getIntent: (id) => real.getIntent(id),
    claimRecovery: async (id, _v, claimKey) => {
      const x = (await real.getIntent(id))!;
      return { ok: true, idempotent: false, snapshot: { ...x, claimKey } };
    },
    // it never records the recovery either, so every later deployment still sees an unpaid, dropped payment
    completeRecovery: async () => ({ ok: false, code: 'PROVIDER_UNAVAILABLE' }),
  };
  const basePort = laxProvider ? lax : undefined;
  const usePort = () => {
    if (basePort) W.port = basePort;
    else delete W.port;
  };
  usePort();
  W.newReconciler();
  const cases: Case[] = [];
  const log: string[] = [];
  const nCases = 1 + Math.floor(r() * 3);
  for (let k = 0; k < nCases; k++) {
    const s = await W.createIntent(pick(['1.0000000', '2.5000000', '3.0000000']));
    const drop = r() < 0.8;
    const pays = r() < 0.85;
    if (drop) await W.drop(s);
    const paid = pays ? W.customerPays(s, r() < 0.1 ? { amount: '0.5000000' } : {}) : null;
    // the obligation (and its payout memo) is fixed by the inbound operation, whichever instance pays
    cases.push({
      s,
      eligible: drop && pays,
      dropped: drop,
      memo: paid ? obligationMemo('testnet', paid.id) : null,
    });
  }
  await W.runPastGrace();

  /** every approval any deployment ever recorded (a restored database forgets its own) */
  const approvedEver = new Map<string, { payload: string; actor: string }[]>();
  const lastState = new Map<string, RecoveryState>();
  const frozen = new Map<string, { payload: string | null; envHash: string | null }>();
  const other = { inst: null as null | ReturnType<World['independentInstance']> };

  const check = (where: string) => {
    const payoutRecs = W.fh.records.filter((x) => x.type === 'payment' && x.from === W.payout.publicKey);
    for (const c of cases) {
      const rec = W.store.getRecovery(c.s.intent.id);
      // the same obligation as the second deployment sees it (its own database)
      const recB = other.inst?.store.getRecovery(c.s.intent.id);
      const mine = c.memo ? payoutRecs.filter((p) => p.memo === c.memo && p.success) : [];
      // I1 at most one payout per obligation, ever, across every instance and restart
      expect(mine.length, `${where}: I1 ${c.s.intent.id}`).toBeLessThanOrEqual(1);
      // I2 nothing is paid for a case that is not an unrecorded customer payment
      if (!c.eligible) expect(mine.length, `${where}: I2 ${c.s.intent.id}`).toBe(0);
      for (const x of [rec, recB])
        if (x?.immutablePayload && x.approvalActor) {
          const list = approvedEver.get(c.s.intent.id) ?? [];
          if (!list.some((a) => a.payload === x.immutablePayload))
            list.push({ payload: x.immutablePayload, actor: x.approvalActor });
          approvedEver.set(c.s.intent.id, list);
        }
      // I3 a payout matches exactly what an operator approved (amount, destination, asset, memo)
      if (mine[0]) {
        const signer = [rec, recB].find((x) => x?.outboundTxHash === mine[0]!.txHash) ?? null;
        const approvals = (approvedEver.get(c.s.intent.id) ?? []).map((a) => JSON.parse(a.payload));
        expect(approvals.length, `${where}: I3 no approval recorded for payout`).toBeGreaterThan(0);
        const amount = BigInt(Math.round(Number(mine[0].amount) * 1e7));
        expect(
          approvals.some(
            (p) =>
              BigInt(p.amountStroops) === amount &&
              p.to === mine[0]!.to &&
              p.memoText === mine[0]!.memo &&
              mine[0]!.asset_type === 'native',
          ),
          `${where}: I3 payout differs from every approval`,
        ).toBe(true);
        // I4 the deployment that sent it never records the case as revoked or unsent
        if (signer)
          expect(ON_LEDGER_OK.has(signer.state), `${where}: I4 state ${signer.state} with payout`).toBe(true);
      }
      if (!rec) continue;
      // I4b a deployment that has not seen the payout yet must not send another: it may stay AUTHORIZED only until
      // its next execution, which the prior-payout guard refuses (I1 then holds across both deployments)
      // I5 FINAL_CONFIRMED means exactly the stored envelope is on the ledger
      if (rec.state === 'FINAL_CONFIRMED') {
        expect(mine.length, `${where}: I5 ${c.s.intent.id}`).toBe(1);
        expect(mine[0]!.txHash).toBe(rec.outboundTxHash);
      }
      // I6 states only move along the transition table
      const prev = lastState.get(c.s.intent.id);
      if (prev) expect(reachable(prev, rec.state), `${where}: I6 ${prev}->${rec.state}`).toBe(true);
      lastState.set(c.s.intent.id, rec.state);
      // I7 the approved payout and the signed envelope never change once written
      const f = frozen.get(c.s.intent.id);
      if (f?.payload) expect(rec.immutablePayload, `${where}: I7 payload`).toBe(f.payload);
      if (f?.envHash) expect(rec.signedEnvelopeHash, `${where}: I7 envelope`).toBe(f.envHash);
      frozen.set(c.s.intent.id, {
        payload: rec.immutablePayload ?? f?.payload ?? null,
        envHash: rec.signedEnvelopeHash ?? f?.envHash ?? null,
      });
      // I8 the receipt says RESOLVED only for a confirmed payout the provider acknowledged
      if (rec.state === 'FINAL_CONFIRMED' || rec.state === 'REVIEW') {
        const rc = W.recon.receipt(c.s.intent.id);
        if (rc?.receipt.disposition === 'RESOLVED') {
          expect(rec.state).toBe('FINAL_CONFIRMED');
          expect(rec.providerCompletedAt, `${where}: I8`).not.toBeNull();
        }
      }
    }
    // I9 every payout from the payout account belongs to an approved obligation of this world
    for (const p of payoutRecs.filter((x) => x.success))
      expect(
        cases.some((c) => c.memo === p.memo),
        `${where}: I9 stray payout memo ${p.memo}`,
      ).toBe(true);
  };

  const target = () => pick(cases).s.intent.id;
  let snapshot: string | null = null;
  const forget = () => {
    lastState.clear();
    frozen.clear();
  };
  /** the operator's natural next step for a case: propose, approve, or execute */
  const next = async (id = target()) => {
    const rec = W.store.getRecovery(id);
    if (!rec) {
      await W.recon.scan();
      return W.recon.propose(id);
    }
    if (rec.state === 'PROPOSED') return W.recon.approve(id, 'operator');
    if (rec.state === 'REVIEW' && !rec.signedEnvelopeXdr && r() < 0.5)
      return W.recon.renewApproval(id, 'operator');
    return W.recon.execute(id);
  };
  const actions: [string, () => Promise<unknown>][] = [
    ['scan', () => W.recon.scan()],
    ['propose', () => W.recon.propose(target())],
    ['approve', () => W.recon.approve(target(), 'operator')],
    ['execute', () => W.recon.execute(target())],
    ['next', () => next()],
    ['next', () => next()],
    ['next', () => next()],
    ['next', () => next()],
    [
      'crash',
      async () => {
        const at = pick(CRASHES);
        W.newReconciler((p) => {
          if (p !== at) return;
          stats.crashes++;
          throw new Error(`crash@${p}`);
        });
        try {
          await next();
        } finally {
          W.newReconciler();
        }
      },
    ],
    ['restart+resume', () => (W.newReconciler(), W.recon.resumeAll())],
    ['resume', () => W.recon.resumeAll()],
    ['renew', () => W.recon.renewApproval(target(), 'operator')],
    ['ack-retry', () => W.recon.retryAcknowledgement(target(), 'operator')],
    ['advance-small', () => W.advance(5_000 + Math.floor(r() * 60_000))],
    ['advance-past-windows', () => W.advance(130_000 + Math.floor(r() * 7_200_000))],
    [
      'lose-submit-response',
      async () => {
        W.fh.faults.loseSubmitResponseNext = 1;
        return next();
      },
    ],
    [
      'submit-timeout',
      async () => {
        W.fh.faults.timeoutSubmitNext = 1 + Math.floor(r() * 3);
        return next();
      },
    ],
    [
      'submit-rejected',
      async () => {
        W.fh.faults.rejectSubmitNext = 'tx_bad_seq';
        return next();
      },
    ],
    [
      'customer-pays-again',
      async () => {
        // the customer pays the same intent again: the obligation becomes ambiguous unless already paid out
        const c = pick(cases);
        const paid = W.customerPays(c.s);
        // for a case the customer had not paid yet, this is the first payment and fixes the obligation
        if (!c.memo) {
          c.memo = obligationMemo('testnet', paid.id);
          c.eligible = c.dropped;
        }
        return W.recon.scan();
      },
    ],
    [
      'db-backup',
      async () => {
        snapshot = tmpPath('backup.sqlite');
        W.store.db.run(`VACUUM INTO '${snapshot}'`);
      },
    ],
    [
      'db-restore',
      async () => {
        // the database is lost and replaced by the last backup (the original is NOT running any more)
        if (!snapshot) return 'no backup';
        W.store.db.close();
        (W as any).store = undefined;
        for (const ext of ['', '-wal', '-shm']) rmSync(W.dbPath + ext, { force: true });
        copyFileSync(snapshot, W.dbPath);
        stats.restores++;
        W.newReconciler();
        forget();
        return next();
      },
    ],
    [
      'race-two-instances',
      async () => {
        // both deployments act on the same obligation at the same moment. Only with a provider that enforces its
        // claims: without one, two deployments racing between their last ledger read and submission is the
        // documented residual risk that operations must exclude (docs/takeover/defects.md).
        if (laxProvider) return 'skipped (lax provider)';
        other.inst ??= W.independentInstance(basePort ? { provider: basePort } : {});
        const B = other.inst;
        const id = target();
        const bStep = async () => {
          const rb = B.store.getRecovery(id);
          if (!rb) {
            await B.recon.scan();
            return B.recon.propose(id);
          }
          if (rb.state === 'PROPOSED') return B.recon.approve(id, 'operator-b');
          return B.recon.execute(id);
        };
        stats.races++;
        const out = await Promise.allSettled([next(id), bStep()]);
        return out.map((o) => (o.status === 'fulfilled' ? 'ok' : 'threw')).join('/');
      },
    ],
    ['horizon-503', async () => ((W.fh.faults.http503Next = 2), W.recon.scan())],
    [
      'second-instance',
      async () => {
        other.inst ??= W.independentInstance(basePort ? { provider: basePort } : {});
        const id = target();
        await other.inst.recon.scan();
        await other.inst.recon.propose(id);
        await other.inst.recon.approve(id, 'operator-b');
        return other.inst.recon.execute(id);
      },
    ],
    [
      'provider-outage',
      async () => {
        // every provider call fails for one execution (a temporary outage), then the provider is back
        W.port = new Proxy(basePort ?? W.client, {
          get: (t, k) =>
            typeof (t as any)[k] === 'function'
              ? () => Promise.reject(new Error('provider unreachable'))
              : (t as any)[k],
        });
        W.newReconciler();
        try {
          return await next();
        } finally {
          usePort();
          W.newReconciler();
        }
      },
    ],
  ];
  for (let i = 0; i < steps; i++) {
    const [name, act] = pick(actions);
    let res: string;
    try {
      const out: any = await act();
      res = out && typeof out === 'object' && 'status' in out ? String(out.status) : 'ok';
    } catch (e) {
      res = `threw ${(e as Error).message.slice(0, 60)}`;
    }
    W.fh.faults.loseSubmitResponseNext = 0;
    W.fh.faults.timeoutSubmitNext = 0;
    W.fh.faults.rejectSubmitNext = null;
    W.fh.faults.http503Next = 0;
    log.push(`${i}:${name}:${res}`);
    if (/REFUSED|REVIEW|NOT_AUTHORIZED|DENIED|denial/.test(res)) stats.refusals++;
    check(`seed ${seed} step ${i} (${name})`);
  }
  // liveness: once faults stop, every case that holds a signed envelope converges to a final state or is surfaced
  // in REVIEW; none is left silently in flight.
  for (let k = 0; k < 4; k++) {
    await W.advance(700_000);
    W.newReconciler();
    await W.recon.resumeAll();
    check(`seed ${seed} settle ${k}`);
  }
  for (const c of cases) {
    const rec = W.store.getRecovery(c.s.intent.id);
    if (rec?.signedEnvelopeXdr)
      expect(['FINAL_CONFIRMED', 'REVIEW'], `seed ${seed}: in flight ${rec.state}`).toContain(rec.state);
  }
  stats.payouts += W.payoutsOnLedger();
  other.inst?.close();
  return log;
}

describe('financial invariants under random schedules (docs/invariants.md)', () => {
  const SEEDS = Number(process.env.INVARIANT_SEEDS ?? 40);
  for (let seed = 1; seed <= SEEDS; seed++)
    it(`seed ${seed}`, { timeout: 60_000 }, async () => {
      const log = await runSchedule(seed, 22);
      expect(log.length).toBe(22);
    });

  // runs after the seeds above (same file, sequential): the model must have exercised what it claims to check
  it('the schedules reached payouts, crashes, refusals, restores and races (the model is not vacuous)', () => {
    expect(stats.payouts).toBeGreaterThan(0);
    expect(stats.crashes).toBeGreaterThan(0);
    expect(stats.refusals).toBeGreaterThan(0);
    expect(stats.restores).toBeGreaterThan(0);
    expect(stats.races).toBeGreaterThan(0);
    expect(stats.laxWorlds).toBeGreaterThan(0);
  });
});
