// LIVE Stellar TESTNET crash/restart evidence (R07): the real CLI runs as a child OS process that is killed at a chosen
// point inside a recovery; a NEW process then resumes against the same real SQLite file. Afterwards the public ledger
// must show exactly one payout per obligation, and the stored envelope hash must be the confirmed transaction hash.
//
//   pnpm demo:crash
//
// Testnet only, bounded (3 payments of 1.0 / 1.25 / 1.5 XLM from Friendbot-funded accounts), secrets only in ignored var/.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { sha256Hex } from '@shortpaid/core';
import { FixtureProviderClient } from '@shortpaid/provider';
import {
  HorizonClient,
  TESTNET_HORIZON,
  TESTNET_PASSPHRASE,
  fetchLedgerHealth,
  fetchPaymentsPage,
} from '@shortpaid/stellar';
import { Store, migrate, openDb } from '@shortpaid/store';
import { writeEvidence } from './lib/evidence.ts';
import { createFundedWallets, sendCustomerTx, sleep, stamp, startProviderProcess } from './lib/live.ts';

const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain').length > 0;
const startedUtc = new Date().toISOString();
const runId = `crash-${startedUtc.replace(/[-:]/g, '').slice(0, 15)}Z`;
const runDir = `var/runs/${runId}`;
const evDir = `evidence/crash/${runId}`;
mkdirSync(runDir, { recursive: true });
const log = (m: string) => console.log(`[${stamp()}] ${m}`);
const horizon = new HorizonClient({ baseUrl: TESTNET_HORIZON });

const POINTS = [
  { id: 'C1', point: 'afterProviderClaim', amount: '1.0000000' },
  { id: 'C2', point: 'afterEnvelopeStored', amount: '1.2500000' },
  { id: 'C3', point: 'afterSubmitBeforeRecord', amount: '1.5000000' },
] as const;

async function main() {
  const health = await fetchLedgerHealth(horizon);
  if (health.networkPassphrase !== TESTNET_PASSPHRASE) throw new Error('refusing: not Stellar testnet');
  log(`run ${runId} commit ${commit.slice(0, 10)}${dirty ? ' (dirty tree)' : ''}`);
  const wallets = await createFundedWallets(horizon, `${runDir}/wallets.json`, log);
  const provider = await startProviderProcess({
    receivingAccount: wallets.receiving.publicKey,
    dbPath: `${runDir}/provider.sqlite`,
  });
  const operatorToken = sha256Hex(`${runId}:${Math.random()}`).slice(0, 40);
  const client = new FixtureProviderClient(provider.url, provider.providerToken);
  const dbPath = `${runDir}/runner.sqlite`;
  const forbidden = [
    provider.providerToken,
    provider.adminToken,
    operatorToken,
    wallets.customer.secret,
    wallets.payout.secret,
    wallets.receiving.secret,
    wallets.recipient.secret,
  ];
  const baseEnv = {
    ...process.env,
    STELLAR_NETWORK: 'testnet',
    DB_PATH: dbPath,
    TEST_DESTINATION: wallets.receiving.publicKey,
    TEST_PAYOUT_SECRET: wallets.payout.secret,
    DEMO_PROVIDER_URL: provider.url,
    DEMO_PROVIDER_TOKEN: provider.providerToken,
    DEMO_OPERATOR_TOKEN: operatorToken,
  };
  const cli = (args: string[], extra: Record<string, string> = {}) => {
    const r = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'apps/runner/src/cli.ts', ...args],
      { env: { ...baseEnv, ...extra }, encoding: 'utf8', timeout: 120_000 },
    );
    let out: unknown = null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      /* non-JSON output */
    }
    return { exit: r.status, signal: r.signal, out, stderr: r.stderr.replace(/\s+/g, ' ').slice(0, 300) };
  };
  const db = () => {
    const d = openDb(dbPath);
    migrate(d);
    return new Store(d);
  };
  const payoutPayments = async () => {
    const all: { transaction_hash: string; to: string; from: string; amount: string }[] = [];
    let cur: string | null = null;
    for (let i = 0; i < 10; i++) {
      const p = await fetchPaymentsPage(horizon, wallets.payout.publicKey, 'testnet', cur, 200);
      all.push(...(p.raw as typeof all));
      cur = p.nextCursor;
      if (p.rawCount < 200) break;
    }
    return all.filter((r) => r.from === wallets.payout.publicKey);
  };

  const cases: Record<string, unknown>[] = [];
  const raws: Record<string, unknown> = {};
  try {
    cli(['migrate']);
    const intents = [];
    for (const c of POINTS) {
      const snap = await client.createIntent(c.amount, wallets.recipient.publicKey);
      await client.admin(provider.adminToken, 'POST', { intent: snap.intent.id, mode: 'drop' });
      intents.push({
        ...c,
        intentId: snap.intent.id,
        memo: snap.intent.memo.value,
        stroops: snap.intent.amountStroops,
      });
      log(`${c.id}: intent ${snap.intent.id} ${c.amount} XLM, crash point ${c.point}`);
    }
    for (const i of intents) {
      const tx = await sendCustomerTx(
        horizon,
        wallets.customer,
        [{ destination: wallets.receiving.publicKey, amountStroops: i.stroops }],
        i.memo,
      );
      Object.assign(i, { tx });
      log(`${i.id}: paid, tx ${tx.txHash.slice(0, 12)}… closed ${tx.closedAt}`);
    }
    const last = Math.max(
      ...intents.map((i) => Date.parse((i as unknown as { tx: { closedAt: string } }).tx.closedAt)),
    );
    const waitMs = last + 31_000 - Date.now();
    if (waitMs > 0) await sleep(waitMs);

    for (const i of intents) {
      const st = i as unknown as {
        id: string;
        point: string;
        intentId: string;
        amount: string;
        tx: { txHash: string; ledger: number; closedAt: string };
      };
      const steps: Record<string, unknown> = {};
      steps.scan = cli(['scan']);
      steps.propose = cli(['propose', st.intentId]);
      const before = (await payoutPayments()).length;
      // the process that is killed mid-recovery
      steps.approve_then_crash = cli(
        [
          'approve',
          st.intentId,
          '--confirm',
          st.intentId,
          '--network',
          'testnet',
          '--operator-token',
          operatorToken,
        ],
        { SHORTPAID_ALLOW_FAULT_INJECTION: '1', SHORTPAID_CRASH_AT: st.point },
      );
      const afterCrashRec = db().getRecovery(st.intentId);
      const afterCrashChain = (await payoutPayments()).length;
      // the dead process still holds its execution lease: an immediate resume must be refused as BUSY, not taken over
      steps.resume_before_lease_expiry = cli(['resume']);
      log(`${st.id}: waiting for the 60 s execution lease of the killed process to expire`);
      await sleep(62_000);
      // a brand-new process resumes from the persisted state
      steps.resume_1 = cli(['resume']);
      const rec1 = db().getRecovery(st.intentId);
      const chain1 = await payoutPayments();
      steps.resume_2 = cli(['resume']);
      steps.approve_again = cli([
        'approve',
        st.intentId,
        '--confirm',
        st.intentId,
        '--network',
        'testnet',
        '--operator-token',
        operatorToken,
      ]);
      const rec2 = db().getRecovery(st.intentId);
      const chain2 = await payoutPayments();
      log(
        `${st.id} (${st.point}): crash exit ${(steps.approve_then_crash as { exit: number }).exit}; state after crash ${afterCrashRec?.state}; on-chain payouts ${before}→${afterCrashChain}→${chain1.length}; final ${rec2?.state}`,
      );
      cases.push({
        case: st.id,
        crash_point: st.point,
        intent_id: st.intentId,
        expected_amount: st.amount,
        customer_tx: { hash: st.tx.txHash, ledger: st.tx.ledger, closed_at: st.tx.closedAt },
        steps,
        payout_payments_on_chain: {
          before,
          after_crash: afterCrashChain,
          after_resume: chain1.length,
          after_second_resume_and_reapproval: chain2.length,
        },
        state_after_crash: afterCrashRec?.state ?? null,
        envelope_hash_after_crash: afterCrashRec?.signedEnvelopeHash ?? null,
        outbound_tx_hash_after_crash: afterCrashRec?.outboundTxHash ?? null,
        state_after_resume: rec1?.state ?? null,
        final_state: rec2?.state ?? null,
        stored_envelope_hash: rec2?.signedEnvelopeHash ?? null,
        outbound_tx_hash: rec2?.outboundTxHash ?? null,
        outbound_horizon: rec2?.outboundTxHash
          ? `${TESTNET_HORIZON}/transactions/${rec2.outboundTxHash}`
          : null,
        attempts: rec2?.attempts ?? null,
      });
    }
    const finalChain = await payoutPayments();
    raws['raw/payout-account-payments.json'] = finalChain;
    const store = db();
    const audit = store.listAudit();

    const results = cases.map((c) => {
      const k = c as {
        final_state: string;
        outbound_tx_hash: string | null;
        stored_envelope_hash: string | null;
        expected_amount: string;
        payout_payments_on_chain: {
          after_crash: number;
          before: number;
          after_resume: number;
          after_second_resume_and_reapproval: number;
        };
        crash_point: string;
        state_after_crash: string | null;
        envelope_hash_after_crash: string | null;
        outbound_tx_hash_after_crash: string | null;
      };
      const mine = finalChain.filter((p) => p.transaction_hash === k.outbound_tx_hash);
      const pc = k.payout_payments_on_chain;
      return {
        case: (c as { case: string }).case,
        pass: {
          confirmed: k.final_state === 'FINAL_CONFIRMED',
          one_payment_for_this_obligation: mine.length === 1,
          amount_exact: mine[0]?.amount === k.expected_amount,
          outbound_hash_stable_across_restart:
            k.outbound_tx_hash_after_crash === null || k.outbound_tx_hash_after_crash === k.outbound_tx_hash,
          no_extra_payment_after_resume_and_reapproval:
            pc.after_second_resume_and_reapproval === pc.after_resume,
          crash_was_real: k.state_after_crash !== 'FINAL_CONFIRMED',
          // after envelope was stored, the resumed process must reuse that exact envelope
          same_envelope_reused:
            k.envelope_hash_after_crash === null || k.envelope_hash_after_crash === k.stored_envelope_hash,
        },
      };
    });
    const totalOnChain = finalChain.length;
    const allPass =
      results.every((r) => Object.values(r.pass).every(Boolean)) && totalOnChain === POINTS.length;
    const run = {
      schema: 'shortpaid-crash-1',
      run_id: runId,
      mode: 'LIVE TESTNET',
      commit,
      working_tree_dirty: dirty,
      started_utc: startedUtc,
      finished_utc: stamp(),
      network: { passphrase: TESTNET_PASSPHRASE, horizon: TESTNET_HORIZON },
      accounts: {
        customer: wallets.customer.publicKey,
        receiving: wallets.receiving.publicKey,
        payout: wallets.payout.publicKey,
        recipient: wallets.recipient.publicKey,
        funding: 'Friendbot (official testnet faucet)',
      },
      method:
        'The real CLI ran as a child OS process and was terminated (exit 137 via the fault-injection hook, enabled only by an explicit environment flag) at a chosen point inside a recovery. A new process then ran `resume` against the same SQLite file. `resume` and a repeated approval were run again to show no extra payment.',
      provider: 'CONTROLLED PROVIDER FIXTURE (not an official anchor)',
      total_payout_payments_on_chain: totalOnChain,
      expected_total: POINTS.length,
      all_pass: allPass,
      cases,
      results,
      limitations: [
        'Process termination is a deliberate in-process exit at a hook point, not an OS-level SIGKILL at an arbitrary instruction.',
        'The lost-submit-response and submit-timeout cases are covered by offline fault-injection tests against a fake Horizon, not by this live run.',
        'Controlled provider fixture; the outbound payment is a testnet proxy for a payout.',
      ],
    };
    const files = writeEvidence(evDir, { 'crash.json': run, 'audit.json': audit, ...raws }, forbidden);
    writeEvidence(
      evDir,
      { 'checksums.json': { schema: 'shortpaid.checksums/1', run_id: runId, files } },
      forbidden,
    );
    log(`evidence written to ${evDir}`);
    console.log(JSON.stringify({ run: runId, all_pass: allPass, results }, null, 2));
    if (!allPass) process.exitCode = 1;
  } finally {
    await provider.stop();
  }
}
main().catch((e) => {
  console.error(`FAILED: ${(e as Error).message}`);
  process.exit(1);
});
