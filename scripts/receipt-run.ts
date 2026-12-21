// SP-RECEIPT-1: one complete, bounded Stellar TESTNET recovery that ends in a signed resolution receipt, checked by the
// independent verifier against the live ledger (takeover §23). Since 2026-12-21 (post-takeover §21) the same run also
// shows three refusals on the real ledger: an underpaid obligation, a double-paid obligation, and a database restored
// from a backup taken after the approval, which must not pay the obligation again.
//
//   node scripts/receipt-run.ts
//
// One obligation of 2 XLM: the customer pays on testnet, the controlled fixture's callback is dropped, Shortpaid
// detects the payment past the fixture's grace window, one operator approves, one 2 XLM testnet payout is sent, the
// fixture acknowledges with a signed statement, and a receipt is issued. The fixture is NOT an independent provider
// and the payout is a testnet XLM stand-in, not fiat. Secrets stay in ignored var/; evidence passes a redaction gate.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { canonicalJson, obligationMemo, policyDigest } from '@shortpaid/core';
import { FixtureProviderClient } from '@shortpaid/provider';
import { shareReport } from '@shortpaid/receipts';
import { Reconciler, type RunnerConfig } from '@shortpaid/runner';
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

const AMOUNT = '2.0000000';
const AMOUNT_STROOPS = 20_000_000n;
const GRACE_MS = 30_000;
const log = (m: string) => console.log(`[${stamp()}] ${m}`);
const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
if (git('status', '--porcelain').length > 0) {
  console.error('refusing: commit first so the evidence names a real revision');
  process.exit(2);
}
const runId = `receipt-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
const runDir = `var/receipt-runs/${runId}`;
const evDir = `evidence/receipts/${runId}`;
mkdirSync(runDir, { recursive: true });
const horizon = new HorizonClient({ baseUrl: TESTNET_HORIZON });

function verify(file: string, keys: { issuer: string; provider: string }, extra: string[] = []) {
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
      ...extra,
    ],
    { encoding: 'utf8', timeout: 180_000 },
  );
  return JSON.parse(r.stdout) as {
    claims: { claim: string; class: string; detail: string }[];
    exitCode: number;
  };
}

async function main() {
  const startedUtc = new Date().toISOString();
  const health = await fetchLedgerHealth(horizon);
  if (health.networkPassphrase !== TESTNET_PASSPHRASE)
    throw new Error('refusing: endpoint is not Stellar testnet');
  log(`run ${runId} commit ${commit.slice(0, 10)}; ledger ${health.latestLedger}`);

  const wallets = await createFundedWallets(horizon, `${runDir}/wallets.json`, log);
  // statement-signing keys: never funded, separate from every account that holds testnet XLM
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
    if (provider.signingKey !== providerSigner.publicKey)
      throw new Error('fixture signs with an unexpected key');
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
    let recon = new Reconciler({ store: new Store(db), horizon, provider: client, config: cfg });

    // 1. the obligation, with the fixture's callback dropped (the "missed" part)
    const intent = await client.createIntent(AMOUNT, wallets.recipient.publicKey);
    const id = intent.intent.id;
    await client.admin(provider.adminToken, 'POST', { intent: id, mode: 'drop' });
    log(`intent ${id} memo ${intent.intent.memo.value}; callback dropped`);

    // 2. the customer pays on testnet
    const paid = await sendCustomerTx(
      horizon,
      wallets.customer,
      [{ destination: wallets.receiving.publicKey, amountStroops: AMOUNT_STROOPS }],
      intent.intent.memo.value,
    );
    log(`customer paid: tx ${paid.txHash} ledger ${paid.ledger}`);

    // 3. detection past grace
    let matched = false;
    for (let t = 0; t < 30 && !matched; t++) {
      await sleep(5000);
      const s = await recon.scan();
      const v = s.verdicts.find((x) => x.intentId === id);
      log(
        `scan: ledger ${s.ledger}, provider ${s.providerOk ? 'ok' : 'down'}, ${v?.classification}/${v?.reason ?? '-'} proposal=${v?.proposal}`,
      );
      matched = v?.classification === 'MATCHED' && v.proposal;
    }
    if (!matched) throw new Error('not detected as a missed payment within 150 s');

    // 4. one proposal, one approval, one payout. A backup is taken after the approval, before anything is sent: it is
    //    restored later to show that a restored database cannot pay the same obligation again (refusal R3).
    await recon.propose(id);
    const approval = await recon.approve(id, 'operator');
    if (!approval.ok) throw new Error(`approval refused: ${JSON.stringify(approval)}`);
    const backupFile = `${runDir}/after-approval.sqlite`;
    backupDatabase(db, backupFile);
    let outcome = await recon.execute(id);
    log(`execute: ${JSON.stringify(outcome)}`);
    for (let k = 0; k < 6 && !(outcome.status === 'CONFIRMED' && outcome.providerCompleted); k++) {
      await sleep(5000);
      outcome = await recon.execute(id);
      log(`execute (resume): ${JSON.stringify(outcome)}`);
    }
    if (outcome.status !== 'CONFIRMED') throw new Error(`payout not confirmed: ${JSON.stringify(outcome)}`);

    // 5. refusals on the real ledger
    const refusals: Record<string, unknown>[] = [];
    // R1: underpaid obligation -> REVIEW / AMOUNT_MISMATCH; a proposal is refused
    // R2: double-paid obligation -> REVIEW / ambiguous; a proposal is refused
    const under = await client.createIntent('1.0000000', wallets.recipient.publicKey);
    const dbl = await client.createIntent('1.0000000', wallets.recipient.publicKey);
    for (const x of [under, dbl])
      await client.admin(provider.adminToken, 'POST', { intent: x.intent.id, mode: 'drop' });
    const underTx = await sendCustomerTx(
      horizon,
      wallets.customer,
      [{ destination: wallets.receiving.publicKey, amountStroops: 5_000_000n }],
      under.intent.memo.value,
    );
    const dblTx1 = await sendCustomerTx(
      horizon,
      wallets.customer,
      [{ destination: wallets.receiving.publicKey, amountStroops: 10_000_000n }],
      dbl.intent.memo.value,
    );
    const dblTx2 = await sendCustomerTx(
      horizon,
      wallets.customer,
      [{ destination: wallets.receiving.publicKey, amountStroops: 10_000_000n }],
      dbl.intent.memo.value,
    );
    log(`refusal cases paid: underpaid ${underTx.txHash}; double ${dblTx1.txHash} + ${dblTx2.txHash}`);
    const wanted = (c: string | undefined, r: string | null | undefined, n: string) =>
      n === 'R1'
        ? c === 'REVIEW' && r === 'AMOUNT_MISMATCH'
        : c === 'REVIEW' && (r ?? '').startsWith('AMBIGUOUS_');
    let rv: {
      id: string;
      v: { classification: string; reason: string | null; proposal: boolean } | undefined;
    }[] = [];
    for (let t = 0; t < 30; t++) {
      await sleep(5000);
      const s = await recon.scan();
      rv = [under, dbl].map((x) => ({
        id: x.intent.id,
        v: s.verdicts.find((y) => y.intentId === x.intent.id),
      }));
      log(`scan: ${rv.map((x) => `${x.id} ${x.v?.classification}/${x.v?.reason ?? '-'}`).join('; ')}`);
      if (
        wanted(rv[0]?.v?.classification, rv[0]?.v?.reason, 'R1') &&
        wanted(rv[1]?.v?.classification, rv[1]?.v?.reason, 'R2')
      )
        break;
    }
    for (const [name, x, txs] of [
      ['R1 underpaid', under, [underTx.txHash]],
      ['R2 paid twice', dbl, [dblTx1.txHash, dblTx2.txHash]],
    ] as const) {
      const v = rv.find((y) => y.id === x.intent.id)?.v;
      const propose = await recon.propose(x.intent.id).then(
        () => 'PROPOSAL_RECORDED',
        (e: Error) => `REFUSED: ${e.message}`,
      );
      refusals.push({
        case: name,
        intent: x.intent.id,
        customer_txs: txs,
        verdict: v ? { classification: v.classification, reason: v.reason, proposal: v.proposal } : null,
        propose,
        pass: wanted(v?.classification, v?.reason, name.slice(0, 2)) && propose.startsWith('REFUSED'),
      });
      log(`${name}: ${v?.classification}/${v?.reason} propose -> ${propose}`);
    }
    // R3: the original runner stops; the database is restored from the backup taken after the approval (it does not
    //     know the payout was sent) and executes. The ledger guard must refuse before anything is signed.
    db.close();
    const restoredPath = `${runDir}/runner-restored.sqlite`;
    restoreDatabase(backupFile, restoredPath, { originalStopped: true, actor: 'receipt-run' });
    const rdb = openDb(restoredPath);
    const restored = new Reconciler({
      store: new Store(rdb),
      horizon,
      provider: client,
      config: { ...cfg, dbPath: restoredPath },
    });
    const before = restored.store.getRecovery(id)?.state;
    const r3 = await restored.execute(id);
    const after = restored.store.getRecovery(id);
    const memo = obligationMemo('testnet', after?.operationId ?? '');
    const pays = (await horizon.get(
      `/accounts/${wallets.payout.publicKey}/payments?join=transactions&limit=200&order=asc`,
    )) as { json: { _embedded?: { records?: { type: string; transaction?: { memo?: string } }[] } } };
    const payoutsForMemo = (pays.json._embedded?.records ?? []).filter(
      (p) => p.type === 'payment' && p.transaction?.memo === memo,
    ).length;
    refusals.push({
      case: 'R3 restored database (backup taken after approval, before the payout)',
      intent: id,
      restored_state_before: before,
      outcome: r3,
      state_after: after?.state,
      last_error: after?.lastError,
      payouts_on_ledger_for_obligation_memo: payoutsForMemo,
      pass: before === 'AUTHORIZED' && r3.status !== 'CONFIRMED' && payoutsForMemo === 1,
    });
    log(`R3 restored database: ${before} -> ${JSON.stringify(r3)}; payouts for ${memo}: ${payoutsForMemo}`);
    rdb.close();
    // the receipt and report come from the original database (reopened read-only use)
    recon = new Reconciler({ store: new Store(openDb(cfg.dbPath)), horizon, provider: client, config: cfg });

    // 6. the receipt and the shareable exception report
    const signed = recon.receipt(id);
    const report = recon.report(id);
    if (!signed || !report) throw new Error('no receipt/report');
    const receiptText = canonicalJson(signed);
    const receiptFile = `${runDir}/receipt.json`;
    writeFileSync(receiptFile, receiptText);
    const keys = { issuer: issuer.publicKey, provider: providerSigner.publicKey };

    // 7. independent verification against the live ledger (Horizon's payment feed can lag a few seconds)
    let verification = verify(receiptFile, keys);
    for (let k = 0; k < 6 && verification.exitCode === 3; k++) {
      await sleep(5000);
      verification = verify(receiptFile, keys);
    }
    for (const c of verification.claims) log(`  ${c.class.padEnd(22)} ${c.claim}`);
    log(`verifier exit ${verification.exitCode}`);

    // 8. a doctored copy must be rejected
    const doctored = JSON.parse(receiptText);
    doctored.receipt.chainFacts.outbound.amountStroops = '200000000';
    writeFileSync(`${runDir}/receipt-doctored.json`, JSON.stringify(doctored));
    const tamper = verify(`${runDir}/receipt-doctored.json`, keys);
    log(`doctored copy: verifier exit ${tamper.exitCode}`);

    const run = {
      schema: 'shortpaid.receipt-run/2',
      run_id: runId,
      kind: 'SP-RECEIPT-1',
      network: 'testnet',
      network_passphrase: TESTNET_PASSPHRASE,
      git_revision: commit,
      started_utc: startedUtc,
      finished_utc: new Date().toISOString(),
      disclosure: [
        'The provider is the controlled fixture in this repository, not an independent provider.',
        'The payout is a testnet XLM transfer standing in for a provider payout; it is not fiat delivery.',
        'The issuer and provider signing keys are unfunded statement keys generated for this run.',
      ],
      accounts: Object.fromEntries(Object.entries(wallets).map(([k, w]) => [k, w.publicKey])),
      keys: { receipt_issuer: issuer.publicKey, provider_acknowledgement: providerSigner.publicKey },
      policy: { name: recon.policy.name, digest: policyDigest(recon.policy) },
      obligation: { amount: AMOUNT, memo: intent.intent.memo.value },
      customer_tx: paid,
      outcome,
      receipt_schema: signed.receipt.schema,
      verification_exit_code: verification.exitCode,
      doctored_copy_exit_code: tamper.exitCode,
      refusals,
      pass: verification.exitCode === 0 && tamper.exitCode === 1 && refusals.every((r) => r.pass === true),
      how_to_check: `node scripts/receipt-verify.ts ${evDir}/receipt.json --issuer-key ${issuer.publicKey} --provider-key ${providerSigner.publicKey}`,
    };
    const files = writeEvidence(
      evDir,
      {
        'run.json': run,
        'receipt.json': receiptText + '\n',
        'report.shared.json': canonicalJson(shareReport(report).shared) + '\n',
        'verification.json': verification,
        'doctored-copy-verification.json': tamper,
      },
      forbidden,
    );
    writeEvidence(evDir, { 'checksums.json': { files } }, forbidden);
    log(`evidence written to ${evDir} (${files.length} files); pass=${run.pass}`);
    recon.store.db.close();
    if (!run.pass) process.exitCode = 1;
  } finally {
    await provider.stop();
  }
}

await main();
