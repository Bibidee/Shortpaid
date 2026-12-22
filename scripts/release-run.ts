// SP-RELEASE-1: the bounded Stellar TESTNET validation of the final release-hardening round. Fresh Friendbot accounts,
// the controlled provider fixture as a separate Node process, and these cases on the real ledger:
//
//   A  authorized recovery (2 XLM): one payout, signed acknowledgement, receipt verified live; a doctored copy fails
//   B  approval expired before the first submission (finding A): signed, never submitted, held in REVIEW; closed once
//      the ledger is past the envelope's time bound; then the provider claim is released (finding D1)
//   C  interrupted after submission, before the result was recorded: resumed, one payout, receipt verified live
//   D  duplicate payment of one obligation: ambiguous, a proposal is refused
//   E  restored database beside the original (finding E): the inherited approval fails closed; the original pays once;
//      a takeover is refused by the provider's claim
//   F  missing evidence (finding C): Horizon answers 404 for an account; neither a scan nor the prior-payout check
//      treats that as "no payment"
//
// At most 4 XLM of testnet payouts (A 2, C 1, E 1). The fixture is NOT an independent provider and the payouts are
// testnet XLM stand-ins, not fiat. Secrets stay in ignored var/; evidence passes a redaction gate.
//
//   node scripts/release-run.ts
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { canonicalJson, obligationMemo } from '@shortpaid/core';
import { FixtureProviderClient } from '@shortpaid/provider';
import { Reconciler, type CrashPoint, type RunnerConfig } from '@shortpaid/runner';
import {
  HorizonClient,
  TESTNET_HORIZON,
  TESTNET_PASSPHRASE,
  fetchLedgerHealth,
  generateWallet,
} from '@shortpaid/stellar';
import { Store, backupDatabase, migrate, openDb, restoreDatabase } from '@shortpaid/store';
import { writeEvidence } from './lib/evidence.ts';
import { createFundedWallets, sendCustomerTx, sleep, stamp, startProviderProcess } from './lib/live.ts';

const GRACE_MS = 30_000;
const SHORT_APPROVAL_MS = 45_000;
const log = (m: string) => console.log(`[${stamp()}] ${m}`);
const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
if (git('status', '--porcelain').length > 0) {
  console.error('refusing: commit first so the evidence names a real revision');
  process.exit(2);
}
const runId = `release-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
const runDir = `var/release-runs/${runId}`;
const evDir = `evidence/release-runs/${runId}`;
mkdirSync(runDir, { recursive: true });
const horizon = new HorizonClient({ baseUrl: TESTNET_HORIZON });

function verify(file: string, keys: { issuer: string; provider: string }) {
  const r = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      'scripts/receipt-verify.ts',
      file,
      '--issuer-key',
      keys.issuer,
      '--provider-key',
      keys.provider,
      '--json',
    ],
    { encoding: 'utf8', timeout: 180_000 },
  );
  const parsed = JSON.parse(r.stdout || '{}') as { claims?: { class: string; claim: string }[] };
  return { exitCode: r.status, claims: parsed.claims ?? [] };
}

async function main() {
  const startedUtc = new Date().toISOString();
  const health = await fetchLedgerHealth(horizon);
  if (health.networkPassphrase !== TESTNET_PASSPHRASE)
    throw new Error('refusing: endpoint is not Stellar testnet');
  log(`run ${runId} commit ${commit.slice(0, 10)}; ledger ${health.latestLedger}`);

  const wallets = await createFundedWallets(horizon, `${runDir}/wallets.json`, log);
  const issuer = generateWallet();
  const providerSigner = generateWallet();
  writeFileSync(`${runDir}/signing-keys.json`, JSON.stringify({ issuer, providerSigner }, null, 2), {
    mode: 0o600,
  });
  const provider = await startProviderProcess({
    receivingAccount: wallets.receiving.publicKey,
    dbPath: `${runDir}/provider.sqlite`,
    signingSecret: providerSigner.secret,
  });
  try {
    const operatorToken = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex');
    const forbidden = [
      provider.providerToken,
      provider.adminToken,
      operatorToken,
      ...Object.values(wallets).map((w) => w.secret),
      issuer.secret,
      providerSigner.secret,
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
      mode: 'resolve',
      providerSigningKey: providerSigner.publicKey,
      issuerSecret: issuer.secret,
    };
    const db = openDb(cfg.dbPath);
    migrate(db);
    const mk = (
      dbHandle: ReturnType<typeof openDb>,
      o: { crash?: (p: CrashPoint) => void; approvalTtlMs?: number; worker?: string } = {},
    ) =>
      new Reconciler({
        store: new Store(dbHandle),
        horizon,
        provider: client,
        config: cfg,
        ...(o.crash ? { crash: o.crash } : {}),
        ...(o.approvalTtlMs ? { approvalTtlMs: o.approvalTtlMs } : {}),
        ...(o.worker ? { worker: o.worker } : {}),
      });
    const recon = mk(db, { worker: 'main' });
    const payoutsWithMemo = async (memo: string) => {
      const r = (await horizon.get(
        `/accounts/${wallets.payout.publicKey}/payments?join=transactions&limit=200&order=asc`,
      )) as { json: { _embedded?: { records?: { type: string; transaction?: { memo?: string } }[] } } };
      return (r.json._embedded?.records ?? []).filter(
        (p) => p.type === 'payment' && p.transaction?.memo === memo,
      ).length;
    };
    const results: Record<string, unknown>[] = [];

    // 1. the obligations: callbacks dropped, customers pay on testnet
    const amounts = { A: '2.0000000', B: '1.0000000', C: '1.0000000', D: '0.5000000', E: '1.0000000' };
    const it: Record<string, { id: string; memo: string; txs: string[] }> = {};
    for (const [k, amt] of Object.entries(amounts)) {
      const x = await client.createIntent(amt, wallets.recipient.publicKey);
      await client.admin(provider.adminToken, 'POST', { intent: x.intent.id, mode: 'drop' });
      const stroops = BigInt(Math.round(Number(amt) * 1e7));
      const pays = k === 'D' ? 2 : 1;
      const txs: string[] = [];
      for (let n = 0; n < pays; n++)
        txs.push(
          (
            await sendCustomerTx(
              horizon,
              wallets.customer,
              [{ destination: wallets.receiving.publicKey, amountStroops: stroops }],
              x.intent.memo.value,
            )
          ).txHash,
        );
      it[k] = { id: x.intent.id, memo: x.intent.memo.value, txs };
      log(`${k}: intent ${x.intent.id} ${amt} XLM, customer tx ${txs.join(', ')}`);
    }
    const id = (k: string) => (it[k] as { id: string }).id;

    // 2. detection past grace
    let verdicts: Record<string, { classification: string; reason: string | null; proposal: boolean }> = {};
    for (let t = 0; t < 40; t++) {
      await sleep(5000);
      const s = await recon.scan();
      verdicts = Object.fromEntries(
        Object.keys(it).map((k) => {
          const v = s.verdicts.find((x) => x.intentId === id(k));
          return [
            k,
            { classification: v?.classification ?? '-', reason: v?.reason ?? null, proposal: !!v?.proposal },
          ];
        }),
      );
      log(
        `scan: ${Object.entries(verdicts)
          .map(([k, v]) => `${k} ${v.classification}/${v.reason ?? '-'}`)
          .join('; ')}`,
      );
      if (['A', 'B', 'C', 'E'].every((k) => verdicts[k]?.proposal) && verdicts.D?.classification === 'REVIEW')
        break;
    }

    // A. authorized recovery
    await recon.propose(id('A'));
    if (!(await recon.approve(id('A'), 'operator')).ok) throw new Error('A: approval refused');
    let a = await recon.execute(id('A'));
    for (let k = 0; k < 8 && !(a.status === 'CONFIRMED' && a.providerCompleted); k++) {
      await sleep(5000);
      a = await recon.execute(id('A'));
    }
    log(`A: ${JSON.stringify(a)}`);

    // B. approval expired before the first submission, then close and release
    const shortDb = openDb(cfg.dbPath);
    const shortTtl = mk(shortDb, {
      approvalTtlMs: SHORT_APPROVAL_MS,
      worker: 'short',
      crash: (p) => {
        if (p === 'afterEnvelopeStored') throw new Error('PROCESS_DIED_AFTER_SIGNING');
      },
    });
    await shortTtl.propose(id('B'));
    if (!(await shortTtl.approve(id('B'), 'operator')).ok) throw new Error('B: approval refused');
    const died = await shortTtl.execute(id('B')).then(
      () => 'no crash',
      (e: Error) => e.message,
    );
    shortDb.close();
    const signedB = recon.store.getRecovery(id('B'));
    log(
      `B: ${died}; envelope ${signedB?.signedEnvelopeHash?.slice(0, 12)}, valid until ${signedB?.validUntil}`,
    );
    await sleep(SHORT_APPROVAL_MS + 10_000);
    const bResume = await recon.execute(id('B'));
    const bAfter = recon.store.getRecovery(id('B'));
    log(`B resumed after the approval: ${JSON.stringify(bResume)}`);
    let bClose: unknown = null;
    for (let k = 0; k < 24; k++) {
      bClose = await recon.resolveReview(id('B'), 'operator', 'approval expired before the first submission');
      if ((bClose as { ok: boolean }).ok) break;
      await sleep(5000);
    }
    log(`B close: ${JSON.stringify(bClose)}`);
    const bRelease = await recon.releaseClaim(
      id('B'),
      'operator',
      'nothing paid; the provider takes it back',
    );
    const bProvider = await client.getIntent(id('B'));
    const bMemo = JSON.parse(bAfter?.immutablePayload ?? '{}').memoText as string;
    const bPayouts = await payoutsWithMemo(bMemo);
    log(`B release: ${JSON.stringify(bRelease)}; provider ${bProvider?.providerState}; payouts ${bPayouts}`);
    results.push({
      case: 'B approval expired before the first submission; closed; claim released',
      intent: id('B'),
      signed_then_process_died: died,
      envelope_hash: signedB?.signedEnvelopeHash,
      valid_until: signedB?.validUntil,
      resumed_after_expiry: bResume,
      last_error: bAfter?.lastError,
      close: bClose,
      release: bRelease,
      provider_state_after_release: bProvider?.providerState,
      payouts_on_ledger_with_memo: bPayouts,
      pass:
        died === 'PROCESS_DIED_AFTER_SIGNING' &&
        bResume.status === 'REVIEW' &&
        (bAfter?.lastError ?? '').startsWith('APPROVAL_EXPIRED') &&
        (bClose as { ok: boolean }).ok &&
        (bRelease as { ok: boolean }).ok &&
        bProvider?.providerState === 'pending_sender' &&
        bPayouts === 0,
    });

    // C. interrupted after submission, before recording the result
    const cDb = openDb(cfg.dbPath);
    const dying = mk(cDb, {
      worker: 'dying',
      crash: (p) => {
        if (p === 'afterSubmitBeforeRecord') throw new Error('PROCESS_DIED_AFTER_SUBMIT');
      },
    });
    await dying.propose(id('C'));
    if (!(await dying.approve(id('C'), 'operator')).ok) throw new Error('C: approval refused');
    const cDied = await dying.execute(id('C')).then(
      () => 'no crash',
      (e: Error) => e.message,
    );
    cDb.close();
    let c = await recon.execute(id('C'));
    for (let k = 0; k < 8 && !(c.status === 'CONFIRMED' && c.providerCompleted); k++) {
      await sleep(5000);
      c = await recon.execute(id('C'));
    }
    log(`C: ${cDied}; resumed ${JSON.stringify(c)}`);

    // D. duplicate payment of one obligation
    const dPropose = await recon.propose(id('D')).then(
      () => 'PROPOSAL_RECORDED',
      (e: Error) => `REFUSED: ${e.message}`,
    );
    results.push({
      case: 'D obligation paid twice',
      intent: id('D'),
      customer_txs: it.D?.txs,
      verdict: verdicts.D,
      propose: dPropose,
      pass:
        verdicts.D?.classification === 'REVIEW' &&
        (verdicts.D?.reason ?? '').startsWith('AMBIGUOUS_') &&
        dPropose.startsWith('REFUSED'),
    });
    log(`D: ${JSON.stringify(verdicts.D)} propose -> ${dPropose}`);

    // E. restored database beside the original
    await recon.propose(id('E'));
    if (!(await recon.approve(id('E'), 'operator')).ok) throw new Error('E: approval refused');
    const backup = `${runDir}/after-approval-E.sqlite`;
    backupDatabase(db, backup);
    const restoredPath = `${runDir}/runner-restored.sqlite`;
    restoreDatabase(backup, restoredPath, { originalStopped: true, actor: 'release-run' });
    const rdb = openDb(restoredPath);
    const restored = mk(rdb, { worker: 'restored' });
    const eRestored = await restored.execute(id('E'));
    log(`E restored copy: ${JSON.stringify(eRestored)}`);
    let e = await recon.execute(id('E'));
    for (let k = 0; k < 8 && e.status !== 'CONFIRMED'; k++) {
      await sleep(5000);
      e = await recon.execute(id('E'));
    }
    log(`E original: ${JSON.stringify(e)}`);
    const eTakeover = await restored.renewApproval(id('E'), 'operator', { originalStopped: true });
    log(`E takeover by the restored copy: ${JSON.stringify(eTakeover)}`);
    const eMemo = JSON.parse(recon.store.getRecovery(id('E'))?.immutablePayload ?? '{}').memoText as string;
    await sleep(5000);
    const ePayouts = await payoutsWithMemo(eMemo);
    results.push({
      case: 'E restored database running beside the original',
      intent: id('E'),
      restored_epoch: restored.store.deploymentEpoch(),
      restored_copy_execute: eRestored,
      restored_last_error: restored.store.getRecovery(id('E'))?.lastError,
      original_execute: e,
      takeover_attempt: eTakeover,
      payouts_on_ledger_with_memo: ePayouts,
      pass:
        restored.store.deploymentEpoch() === 1 &&
        eRestored.status === 'REVIEW' &&
        e.status === 'CONFIRMED' &&
        !(eTakeover as { ok: boolean }).ok &&
        ePayouts === 1,
    });
    rdb.close();

    // F. missing evidence: 404 from Horizon is never "no payment"
    const ghost = generateWallet().publicKey;
    const fDb = openDb(`${runDir}/runner-ghost.sqlite`);
    migrate(fDb);
    const ghostRecon = new Reconciler({
      store: new Store(fDb),
      horizon,
      provider: client,
      config: { ...cfg, dbPath: `${runDir}/runner-ghost.sqlite`, receivingAccount: ghost },
    });
    const fScan = await ghostRecon.scan();
    const fPrior = await recon.priorPayoutOnLedger(
      {
        from: ghost,
        memoText: obligationMemo('testnet', '1'),
        operationId: '1',
        idempotencyKey: 'f'.repeat(64),
      },
      null,
    );
    fDb.close();
    results.push({
      case: 'F Horizon answers 404 for an account (missing history)',
      account: ghost,
      scan_ledger: fScan.ledger,
      prior_payout_check: fPrior,
      pass: fScan.ledger !== 'ok' && fPrior.status === 'unknown',
    });
    log(`F: scan ledger ${fScan.ledger}; prior payout check ${JSON.stringify(fPrior)}`);

    // receipts for A and C, verified against the live ledger; a doctored copy of A must fail
    const keys = { issuer: issuer.publicKey, provider: providerSigner.publicKey };
    const receipts: Record<string, string> = {};
    const verifications: Record<string, unknown> = {};
    for (const k of ['A', 'C']) {
      const signed = recon.receipt(id(k));
      if (!signed) throw new Error(`${k}: no receipt`);
      receipts[k] = canonicalJson(signed);
      writeFileSync(`${runDir}/receipt-${k}.json`, receipts[k]);
      let v = verify(`${runDir}/receipt-${k}.json`, keys);
      for (let n = 0; n < 6 && v.exitCode === 3; n++) {
        await sleep(5000);
        v = verify(`${runDir}/receipt-${k}.json`, keys);
      }
      verifications[k] = v;
      log(`${k}: verifier exit ${v.exitCode}`);
    }
    const doctored = JSON.parse(receipts.A as string);
    doctored.receipt.chainFacts.outbound.amountStroops = '200000000';
    writeFileSync(`${runDir}/receipt-A-doctored.json`, JSON.stringify(doctored));
    const tamper = verify(`${runDir}/receipt-A-doctored.json`, keys);
    log(`A doctored copy: verifier exit ${tamper.exitCode}`);
    const vA = verifications.A as { exitCode: number };
    const vC = verifications.C as { exitCode: number };
    results.unshift(
      {
        case: 'A authorized recovery',
        intent: id('A'),
        outcome: a,
        verifier_exit: vA.exitCode,
        doctored_copy_exit: tamper.exitCode,
        pass: a.status === 'CONFIRMED' && vA.exitCode === 0 && tamper.exitCode === 1,
      },
      {
        case: 'C interrupted after submission, before the result was recorded',
        intent: id('C'),
        process_died: cDied,
        resumed: c,
        verifier_exit: vC.exitCode,
        pass: cDied === 'PROCESS_DIED_AFTER_SUBMIT' && c.status === 'CONFIRMED' && vC.exitCode === 0,
      },
    );

    const run = {
      schema: 'shortpaid.release-run/1',
      run_id: runId,
      kind: 'SP-RELEASE-1',
      network: 'testnet',
      network_passphrase: TESTNET_PASSPHRASE,
      git_revision: commit,
      started_utc: startedUtc,
      finished_utc: new Date().toISOString(),
      disclosure: [
        'The provider is the controlled fixture in this repository, not an independent provider.',
        'Payouts are testnet XLM transfers standing in for provider payouts; they are not fiat delivery.',
        'The issuer and provider signing keys are unfunded statement keys generated for this run.',
      ],
      accounts: Object.fromEntries(Object.entries(wallets).map(([k, w]) => [k, w.publicKey])),
      keys: { receipt_issuer: issuer.publicKey, provider_acknowledgement: providerSigner.publicKey },
      obligations: it,
      results,
      pass: results.every((r) => r.pass === true),
      how_to_check: `node scripts/receipt-verify.ts ${evDir}/receipt-A.json --issuer-key ${issuer.publicKey} --provider-key ${providerSigner.publicKey}`,
    };
    const files = writeEvidence(
      evDir,
      {
        'run.json': run,
        'receipt-A.json': receipts.A + '\n',
        'receipt-C.json': receipts.C + '\n',
        'verification.json': { ...verifications, doctored_A: tamper },
      },
      forbidden,
    );
    writeEvidence(evDir, { 'checksums.json': { files } }, forbidden);
    for (const r of results) log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.case}`);
    log(`evidence written to ${evDir} (${files.length} files); pass=${run.pass}`);
    db.close();
    if (!run.pass) process.exitCode = 1;
  } finally {
    await provider.stop();
  }
}

await main();
