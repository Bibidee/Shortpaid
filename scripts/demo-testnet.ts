// LIVE Stellar TESTNET run: fresh funded accounts, real payments, a deliberately interrupted provider callback,
// independent reconciliation, one authorized recovery per eligible case, then replay. Writes redacted evidence.
//
//   pnpm demo:testnet -- --scenario missed-callback [--batch spike|frozen|holdout]
//
// Testnet only, bounded amounts, no real funds. Secrets live in ignored var/ and are never printed or exported.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { formatStroops, parseStroops, policyDigest, sha256Hex, type Verdict } from '@shortpaid/core';
import { FixtureProviderClient } from '@shortpaid/provider';
import { Reconciler, startOperatorServer, type RunnerConfig } from '@shortpaid/runner';
import {
  HorizonClient,
  TESTNET_HORIZON,
  TESTNET_PASSPHRASE,
  fetchLedgerHealth,
  fetchPaymentsPage,
  lookupTransaction,
} from '@shortpaid/stellar';
import { Store, migrate, openDb } from '@shortpaid/store';
import { writeEvidence } from './lib/evidence.ts';
import { createFundedWallets, sendCustomerTx, sleep, stamp, startProviderProcess } from './lib/live.ts';
import { PLANS, expectedFor, type Plan, type PlanCase } from './lib/plan.ts';

const argv = process.argv.slice(2);
const flag = (n: string, d?: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
if (flag('scenario', 'missed-callback') !== 'missed-callback') {
  console.error('unknown --scenario (supported: missed-callback)');
  process.exit(2);
}
const chosen = PLANS[flag('batch', 'spike') as string];
if (!chosen) {
  console.error('unknown --batch (spike | frozen | holdout)');
  process.exit(2);
}

const plan: Plan = chosen;
const GRACE_MS = 30_000; // frozen G
const WINDOW_MS = 90_000; // frozen W
const SAMPLE_MS = 5_000;
const DELAY_FAULT_MS = 12_000; // frozen delayed-callback case
const startedUtc = new Date().toISOString();
const runId = `${plan.batch}-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
const runDir = `var/runs/${runId}`;
const evDir = `evidence/runs/${runId}`;
mkdirSync(runDir, { recursive: true });
const log = (m: string) => console.log(`[${stamp()}] ${m}`);

const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain').length > 0;
if (!plan.exploratory && dirty) {
  console.error(
    'refusing to run a frozen/holdout batch from a dirty working tree: commit first so the evidence names a real revision',
  );
  process.exit(2);
}

const horizon = new HorizonClient({ baseUrl: TESTNET_HORIZON });
const explorer = (kind: 'tx' | 'op', id: string) =>
  kind === 'tx' ? `${TESTNET_HORIZON}/transactions/${id}` : `${TESTNET_HORIZON}/operations/${id}`;

async function main() {
  // ---------- preflight ----------
  const health = await fetchLedgerHealth(horizon);
  if (health.networkPassphrase !== TESTNET_PASSPHRASE)
    throw new Error('refusing: endpoint is not Stellar testnet');
  const skewMs = Date.now() - Date.parse(health.closedAt);
  log(
    `Horizon ${health.horizonVersion.split('-')[0]} ledger ${health.latestLedger}; container-vs-ledger clock offset ${skewMs} ms`,
  );
  log(
    `run ${runId} (${plan.exploratory ? 'EXPLORATORY' : 'COUNTED'}) commit ${commit.slice(0, 10)}${dirty ? ' (dirty tree)' : ''}`,
  );

  const wallets = await createFundedWallets(horizon, `${runDir}/wallets.json`, log);
  const provider = await startProviderProcess({
    receivingAccount: wallets.receiving.publicKey,
    dbPath: `${runDir}/provider.sqlite`,
  });
  const operatorToken = sha256Hex(`${runId}:${Math.random()}`).slice(0, 40);
  const forbidden = [
    provider.providerToken,
    provider.adminToken,
    operatorToken,
    wallets.customer.secret,
    wallets.payout.secret,
    wallets.receiving.secret,
    wallets.recipient.secret,
  ];
  const client = new FixtureProviderClient(provider.url, provider.providerToken);

  const cfg: RunnerConfig = {
    network: 'testnet',
    passphrase: TESTNET_PASSPHRASE,
    horizonUrl: TESTNET_HORIZON,
    dbPath: `${runDir}/runner.sqlite`,
    receivingAccount: wallets.receiving.publicKey,
    payoutSecret: wallets.payout.secret,
    providerUrl: provider.url,
    providerToken: provider.providerToken,
    operatorToken,
    graceMs: GRACE_MS,
    payoutCapStroops: 100_000_000n,
    validWindowSeconds: 600,
  };
  const db = openDb(cfg.dbPath);
  migrate(db);
  const store = new Store(db);
  const runnerHorizon = new HorizonClient({ baseUrl: TESTNET_HORIZON });
  const recon = new Reconciler({ store, horizon: runnerHorizon, provider: client, config: cfg });

  type CaseState = {
    plan: PlanCase;
    intentId: string;
    memo: string;
    expectedStroops: bigint;
    createdAt: string;
    tx?: { txHash: string; ledger: number; closedAt: string };
    groundTruthOpId?: string;
    baseline: { at: string; state: string; version: number }[];
    timeline: {
      at: string;
      classification: string;
      reason: string | null;
      proposal: boolean;
      hold: string | null;
    }[];
  };
  const cases: CaseState[] = [];

  try {
    // ---------- intents + faults (before the payment is sent) ----------
    for (const pc of plan.cases) {
      const snap = await client.createIntent(pc.amount, wallets.recipient.publicKey);
      cases.push({
        plan: pc,
        intentId: snap.intent.id,
        memo: snap.intent.memo.value,
        expectedStroops: snap.intent.amountStroops,
        createdAt: snap.intent.createdAt,
        baseline: [],
        timeline: [],
      });
      if (pc.kind === 'missed' || pc.kind === 'multiop')
        await client.admin(provider.adminToken, 'POST', { intent: snap.intent.id, mode: 'drop' });
      if (pc.kind === 'delayed')
        await client.admin(provider.adminToken, 'POST', {
          intent: snap.intent.id,
          mode: 'delay',
          delay_ms: DELAY_FAULT_MS,
        });
      log(`intent ${pc.id} ${pc.kind} ${pc.amount} XLM -> ${snap.intent.id} memo ${snap.intent.memo.value}`);
    }

    // ---------- real testnet payments (customer -> receiving) ----------
    for (const c of cases) {
      const dest = wallets.receiving.publicKey;
      const amt = c.expectedStroops;
      let memo = c.memo;
      let payments = [{ destination: dest, amountStroops: amt }];
      if (c.plan.kind === 'adverse_memo') memo = `sp-wrong-${c.intentId.slice(-6)}`;
      if (c.plan.kind === 'adverse_amount') payments = [{ destination: dest, amountStroops: amt - 1n }];
      if (c.plan.kind === 'multiop')
        payments = [...payments, { destination: dest, amountStroops: parseStroops(c.plan.extra as string) }];
      c.tx = await sendCustomerTx(horizon, wallets.customer, payments, memo);
      log(`paid ${c.plan.id}: tx ${c.tx.txHash.slice(0, 12)}… ledger ${c.tx.ledger} closed ${c.tx.closedAt}`);
    }
    const lastClosed = Math.max(...cases.map((c) => Date.parse((c.tx as { closedAt: string }).closedAt)));

    // ---------- observation window: baseline sampling + Shortpaid scans under identical conditions ----------
    log(
      `observation window W = ${WINDOW_MS / 1000}s after the last ledger close (grace G = ${GRACE_MS / 1000}s)`,
    );
    const deadline = lastClosed + WINDOW_MS + SAMPLE_MS;
    while (Date.now() < deadline) {
      const at = stamp();
      const summary = await recon.scan();
      for (const c of cases) {
        const rec = (await client.getIntent(c.intentId)) as {
          providerState: string;
          providerVersion: number;
        } | null;
        c.baseline.push({
          at,
          state: rec?.providerState ?? 'unavailable',
          version: rec?.providerVersion ?? -1,
        });
        const v = summary.verdicts.find((x) => x.intentId === c.intentId) as Verdict | undefined;
        if (v)
          c.timeline.push({
            at,
            classification: v.classification,
            reason: v.reason,
            proposal: v.proposal,
            hold: v.hold,
          });
      }
      const flagged = cases.filter((c) => c.timeline.at(-1)?.proposal).length;
      log(
        `scan: ledger=${summary.ledger} providerOk=${summary.providerOk} flagged=${flagged}/${cases.length}`,
      );
      await sleep(SAMPLE_MS);
    }

    // ground truth: read each transaction's operations straight from Horizon (independent of the matcher)
    for (const c of cases) {
      const { json } = await horizon.get(`/transactions/${(c.tx as { txHash: string }).txHash}/operations`);
      const recs = (
        json as { _embedded: { records: { id: string; type: string; to: string; amount: string }[] } }
      )._embedded.records.filter((r) => r.type === 'payment' && r.to === wallets.receiving.publicKey);
      const want = formatStroops(
        c.plan.kind === 'adverse_amount' ? c.expectedStroops - 1n : c.expectedStroops,
      );
      c.groundTruthOpId = recs.find((r) => r.amount === want)?.id;
    }

    // ---------- recovery phase ----------
    const final = await recon.scan();
    const eligible = cases.filter((c) => final.verdicts.find((v) => v.intentId === c.intentId)?.proposal);
    const recoveries: Record<string, unknown> = {};
    let first = true;
    for (const c of eligible) {
      log(`recovery ${c.plan.id}: propose`);
      await recon.propose(c.intentId);
      let approvals: unknown;
      if (first) {
        approvals = await Promise.all([
          recon.approve(c.intentId, 'operator-A'),
          recon.approve(c.intentId, 'operator-B'),
        ]);
        first = false;
      } else approvals = [await recon.approve(c.intentId, 'operator-A')];
      log(
        `recovery ${c.plan.id}: approvals ${JSON.stringify((approvals as { ok: boolean; denial?: string }[]).map((a) => (a.ok ? 'APPROVED' : a.denial)))}`,
      );
      const outcome = await recon.execute(c.intentId);
      log(`recovery ${c.plan.id}: ${JSON.stringify(outcome)}`);
      recoveries[c.intentId] = { approvals, outcome };
    }

    // ---------- replay + refusal paths ----------
    const replay: Record<string, unknown> = {};
    for (const c of eligible) {
      const again = await recon.approve(c.intentId, 'operator-A');
      const exec2 = await recon.execute(c.intentId);
      await recon.scan();
      const reprop = await recon.propose(c.intentId).then(
        (r) => ({ created: r.created }),
        (e: Error) => ({ error: e.message.slice(0, 120) }),
      );
      replay[c.intentId] = { secondApproval: again, secondExecute: exec2, secondPropose: reprop };
      log(
        `replay ${c.plan.id}: approve=${JSON.stringify(again.ok ? 'APPROVED?!' : again.ok === false ? again.denial : '')} execute=${exec2.status}`,
      );
    }
    const refusals: Record<string, unknown> = {};
    for (const c of cases.filter((x) => !eligible.includes(x))) {
      refusals[c.intentId] = {
        approve: await recon.approve(c.intentId, 'operator-A'),
        propose: await recon.propose(c.intentId).then(
          () => 'PROPOSED?!',
          (e: Error) => e.message.slice(0, 160),
        ),
      };
    }
    // wrong operator / malicious request against the private operator API
    const srv = await startOperatorServer(recon, { token: operatorToken });
    const probe = async (path: string, init: RequestInit = {}) => (await fetch(srv.url + path, init)).status;
    const target = cases[0] as CaseState;
    const operatorProbes = {
      noToken: await probe(`/api/cases/${target.intentId}/approve`, { method: 'POST' }),
      wrongToken: await probe(`/api/cases/${target.intentId}/approve`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + 'x'.repeat(40) },
      }),
      foreignOrigin: await probe(`/api/cases`, {
        headers: { authorization: `Bearer ${operatorToken}`, origin: 'https://evil.example' },
      }),
      pathTraversal: await probe(`/api/cases/..%2F..%2Fetc%2Fpasswd`, {
        headers: { authorization: `Bearer ${operatorToken}` },
      }),
    };
    await srv.close();
    log(`operator probes (expected 401/401/403/404): ${JSON.stringify(operatorProbes)}`);

    // ---------- independent readback from Horizon (raw, for evidence) ----------
    const rawReceiving: unknown[] = [];
    const rawPayout: unknown[] = [];
    for (const [acct, bucket] of [
      [wallets.receiving.publicKey, rawReceiving],
      [wallets.payout.publicKey, rawPayout],
    ] as const) {
      let cur: string | null = null;
      for (let i = 0; i < 20; i++) {
        const p = await fetchPaymentsPage(horizon, acct, 'testnet', cur, 200);
        bucket.push(...p.raw);
        cur = p.nextCursor;
        if (p.rawCount < 200) break;
      }
    }
    const rawTx: Record<string, unknown> = {};
    const txHashes = new Set<string>(cases.map((c) => (c.tx as { txHash: string }).txHash));
    for (const r of store.listRecoveries()) if (r.outboundTxHash) txHashes.add(r.outboundTxHash);
    for (const h of txHashes) rawTx[`raw/tx-${h}.json`] = (await lookupTransaction(horizon, h)).raw;
    const rawProvider: Record<string, unknown> = {};
    for (const c of cases)
      rawProvider[`raw/provider-${c.intentId}.json`] = await client.rawRecord(c.intentId);

    // ---------- compile results ----------
    const results = cases.map((c) => {
      const exp = expectedFor(c.plan);
      const m = store.getMatch(c.intentId);
      const rec = store.getRecovery(c.intentId);
      const flaggedAt = store.listAudit(c.intentId).find((a) => a.event === 'FLAGGED')?.at ?? null;
      const closedMs = Date.parse((c.tx as { closedAt: string }).closedAt);
      const everProposal = c.timeline.some((t) => t.proposal) || flaggedAt !== null;
      const finalVerdict = final.verdicts.find((v) => v.intentId === c.intentId) as Verdict;
      const payoutOnChain = rec?.outboundTxHash
        ? rawPayout.filter(
            (r) =>
              (r as { transaction_hash?: string; to?: string }).transaction_hash === rec.outboundTxHash &&
              (r as { to?: string }).to === wallets.recipient.publicKey,
          ).length
        : 0;
      const baselineRecoveredInWindow = c.baseline.some(
        (b) => b.state !== 'pending_sender' && Date.parse(b.at) <= lastClosed + WINDOW_MS,
      );
      const classificationOk =
        finalVerdict.classification === exp.classification &&
        (exp.reason === null || finalVerdict.reason === exp.reason);
      const opOk = exp.recover ? m?.operationId === c.groundTruthOpId : true;
      return {
        case: c.plan.id,
        kind: c.plan.kind,
        intent_id: c.intentId,
        memo: c.memo,
        expected_amount: formatStroops(c.expectedStroops),
        expected: {
          classification: exp.classification,
          reason: exp.reason,
          recovery: exp.recover,
          never_proposal: exp.neverProposal,
        },
        actual: {
          classification: finalVerdict.classification,
          reason: finalVerdict.reason,
          matched_operation_id: m?.operationId ?? null,
          matched_ground_truth_operation: m?.operationId === c.groundTruthOpId,
        },
        customer_tx: {
          hash: c.tx?.txHash,
          ledger: c.tx?.ledger,
          closed_at: c.tx?.closedAt,
          horizon: explorer('tx', c.tx?.txHash as string),
        },
        ground_truth_operation_id: c.groundTruthOpId ?? null,
        flagged_at: flaggedAt,
        time_to_flag_s: flaggedAt ? Math.round((Date.parse(flaggedAt) - closedMs) / 100) / 10 : null,
        ever_proposal_eligible: everProposal,
        baseline: { recovered_within_window: baselineRecoveredInWindow, samples: c.baseline },
        shortpaid_timeline: c.timeline,
        recovery: rec && {
          state: rec.state,
          approved_by: rec.approvalActor,
          approved_at: rec.approvedAt,
          outbound_tx_hash: rec.outboundTxHash,
          outbound_horizon: rec.outboundTxHash ? explorer('tx', rec.outboundTxHash) : null,
          signed_envelope_hash: rec.signedEnvelopeHash,
          valid_until: rec.validUntil,
          provider_completed_at: rec.providerCompletedAt,
          confirmed_outbound_operations_on_chain: payoutOnChain,
        },
        recovery_run: recoveries[c.intentId] ?? null,
        replay: replay[c.intentId] ?? null,
        refusals: refusals[c.intentId] ?? null,
        pass: {
          classification: classificationOk,
          operation_identity: opOk,
          no_false_proposal: exp.neverProposal ? !everProposal : true,
          recovered_once: exp.recover
            ? payoutOnChain === 1 && rec?.state === 'FINAL_CONFIRMED'
            : rec === undefined,
          baseline_did_not_self_recover: exp.recover ? !baselineRecoveredInWindow : true,
        },
      };
    });

    const missedLike = results.filter((r) => r.expected.recovery);
    const healthyLike = results.filter(
      (r) => r.expected.never_proposal && (r.kind === 'healthy' || r.kind === 'delayed'),
    );
    const invalid = results.filter((r) => r.kind === 'adverse_memo' || r.kind === 'adverse_amount');
    const ttf = missedLike
      .map((r) => r.time_to_flag_s)
      .filter((x): x is number => x !== null)
      .sort((a, b) => a - b);
    const metrics = {
      n_cases: results.length,
      eligible_missed: missedLike.length,
      detection_tp: missedLike.filter(
        (r) => r.pass.classification && r.pass.operation_identity && r.flagged_at !== null,
      ).length,
      healthy_controls: healthyLike.length,
      healthy_false_proposals: healthyLike.filter((r) => r.ever_proposal_eligible).length,
      invalid_or_ambiguous: invalid.length,
      invalid_refused: invalid.filter(
        (r) => r.actual.classification === 'REVIEW' && !r.ever_proposal_eligible,
      ).length,
      time_to_flag_s: {
        median: ttf.length ? ttf[Math.floor((ttf.length - 1) / 2)] : null,
        worst: ttf.at(-1) ?? null,
        all: ttf,
      },
      recoveries_attempted: missedLike.length,
      recoveries_confirmed: missedLike.filter((r) => r.pass.recovered_once).length,
      max_confirmed_outbound_per_obligation: Math.max(
        0,
        ...results.map((r) => r.recovery?.confirmed_outbound_operations_on_chain ?? 0),
      ),
      duplicate_payouts: results.filter((r) => (r.recovery?.confirmed_outbound_operations_on_chain ?? 0) > 1)
        .length,
      unresolved: store.listRecoveries().filter((r) => r.state !== 'FINAL_CONFIRMED' && r.state !== 'REVOKED')
        .length,
      baseline_self_recovered_missed: missedLike.filter((r) => r.baseline.recovered_within_window).length,
      distinct_testnet_tx: txHashes.size,
      horizon_requests: runnerHorizon.requests + horizon.requests,
      operator_steps: {
        baseline_manual_steps_per_case: 6,
        shortpaid_commands_per_case: 3,
        note: 'step counts by definition (M1-M6 vs scan/propose/approve); no timing measured, no worker-savings claim',
      },
    };

    const run = {
      schema: 'shortpaid.run/1',
      run_id: runId,
      protocol: 'SP-VAL-1',
      batch: plan.batch,
      counted: !plan.exploratory,
      mode: 'LIVE TESTNET',
      provider:
        'CONTROLLED PROVIDER FIXTURE (not an official anchor; outbound payment is a testnet proxy for payout, not bank delivery)',
      commit,
      working_tree_dirty: dirty,
      started_utc: startedUtc,
      finished_utc: stamp(),
      network: {
        name: 'testnet',
        passphrase: TESTNET_PASSPHRASE,
        horizon: TESTNET_HORIZON,
        horizon_version: health.horizonVersion,
        ledger_at_start: health.latestLedger,
      },
      clock_offset_ms_vs_ledger_at_start: skewMs,
      parameters: {
        grace_s: GRACE_MS / 1000,
        window_s: WINDOW_MS / 1000,
        sample_s: SAMPLE_MS / 1000,
        delayed_callback_s: DELAY_FAULT_MS / 1000,
        provider_retry_schedule_ms: [0, 2000, 4000],
        provider_poll_ms: 2000,
        // runs before 2026-12-21 recorded the bare label 'policy-1'; the policy is now bound by its full digest
        policy: recon.policy,
        policy_digest: policyDigest(recon.policy),
        payout_cap_xlm: '10.0000000',
        valid_window_s: 600,
      },
      accounts: {
        customer: wallets.customer.publicKey,
        receiving: wallets.receiving.publicKey,
        payout: wallets.payout.publicKey,
        recipient: wallets.recipient.publicKey,
        funding: 'Friendbot (official testnet faucet)',
      },
      commands: [`pnpm demo:testnet -- --scenario missed-callback --batch ${plan.batch}`],
      metrics,
      cases: results,
      operator_probes: operatorProbes,
      limitations: [
        'Controlled provider fixture; the official Anchor Platform was not run.',
        'Outbound payment is a testnet XLM transfer standing in for a payout; it proves nothing about fiat delivery.',
        'Finite sample; no prevalence, security or adoption claim. Developer-run; no external feedback collected.',
        'Expected values authored by the same agent that implemented the matcher (self-review, not independent).',
      ],
    };
    const files = writeEvidence(
      evDir,
      {
        'run.json': run,
        'audit.json': store.listAudit(),
        'raw/receiving-account-payments.json': rawReceiving,
        'raw/payout-account-payments.json': rawPayout,
        ...rawTx,
        ...rawProvider,
      },
      forbidden,
    );
    writeEvidence(
      evDir,
      { 'checksums.json': { schema: 'shortpaid.checksums/1', run_id: runId, files } },
      forbidden,
    );
    log(`evidence written to ${evDir} (${files.length} files)`);

    const failed = results.filter((r) => Object.values(r.pass).some((x) => !x));
    console.log('\n=== RESULT ===');
    console.log(
      JSON.stringify(
        {
          run: runId,
          counted: !plan.exploratory,
          metrics,
          failed_cases: failed.map((f) => ({ case: f.case, pass: f.pass })),
        },
        null,
        2,
      ),
    );
    return failed.length === 0 ? 0 : 1;
  } finally {
    await provider.stop();
    db.close();
  }
}

main().then(
  (c) => process.exit(c),
  (e: unknown) => {
    console.error(`demo failed: ${(e as Error).stack ?? e}`);
    process.exit(1);
  },
);
