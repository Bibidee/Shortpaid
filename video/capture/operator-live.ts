// LIVE (Stellar TESTNET) footage for the demo video: two operator sessions of the private workspace race to approve
// and run the same recovery. Fresh Friendbot accounts, the controlled provider fixture as its own Node process, one
// customer payment of 2 XLM whose callback is dropped, one recovery. Both browser windows click for real; the server
// and the reconciler decide. Writes footage to video/build/clips/ (ignored) and the facts to evidence/video/<run>/.
//
// At most 2 XLM of testnet payout. The fixture is NOT an independent provider and the payout is a testnet XLM
// stand-in, not fiat. The operator token is random, typed into a password field and never written anywhere.
//
//   node video/capture/operator-live.ts
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { FixtureProviderClient } from '@shortpaid/provider';
import { Reconciler, startOperatorServer, type RunnerConfig } from '@shortpaid/runner';
import {
  HorizonClient,
  TESTNET_HORIZON,
  TESTNET_PASSPHRASE,
  fetchLedgerHealth,
  generateWallet,
} from '@shortpaid/stellar';
import { Store, migrate, openDb } from '@shortpaid/store';
import { writeEvidence } from '../../scripts/lib/evidence.ts';
import {
  createFundedWallets,
  sendCustomerTx,
  sleep,
  stamp,
  startProviderProcess,
} from '../../scripts/lib/live.ts';
import { CURSOR_SCRIPT, bringIntoView, glideClick, startCapture, typeSlow } from './lib.ts';

const log = (m: string) => console.log(`[${stamp()}] ${m}`);
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const runId = `video-operator-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
const runDir = `var/video/${runId}`;
const evDir = `evidence/video/${runId}`;
const clips = 'video/build/clips';
mkdirSync(runDir, { recursive: true });
mkdirSync(clips, { recursive: true });
const horizon = new HorizonClient({ baseUrl: TESTNET_HORIZON });

const health = await fetchLedgerHealth(horizon);
if (health.networkPassphrase !== TESTNET_PASSPHRASE)
  throw new Error('refusing: endpoint is not Stellar testnet');
log(`run ${runId} commit ${commit.slice(0, 10)} ledger ${health.latestLedger}`);
const wallets = await createFundedWallets(horizon, `${runDir}/wallets.json`, log);
const issuer = generateWallet();
const providerSigner = generateWallet();
const provider = await startProviderProcess({
  receivingAccount: wallets.receiving.publicKey,
  dbPath: `${runDir}/provider.sqlite`,
  signingSecret: providerSigner.secret,
});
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
  graceMs: 30_000,
  payoutCapStroops: 100_000_000n,
  validWindowSeconds: 600,
  mode: 'resolve',
  providerSigningKey: providerSigner.publicKey,
  issuerSecret: issuer.secret,
};
const db = openDb(cfg.dbPath);
migrate(db);
const recon = new Reconciler({
  store: new Store(db),
  horizon,
  provider: client,
  config: cfg,
  worker: 'workspace',
});
const srv = await startOperatorServer(recon, { token: operatorToken });
const browser = await chromium.launch();
const debugPages: Page[] = [];
try {
  // one obligation: the provider's callback is dropped, the customer pays on the real ledger
  const x = await client.createIntent('2.0000000', wallets.recipient.publicKey);
  await client.admin(provider.adminToken, 'POST', { intent: x.intent.id, mode: 'drop' });
  const pay = await sendCustomerTx(
    horizon,
    wallets.customer,
    [{ destination: wallets.receiving.publicKey, amountStroops: 20_000_000n }],
    x.intent.memo.value,
  );
  const id = x.intent.id;
  log(`intent ${id} 2 XLM memo ${x.intent.memo.value}; customer tx ${pay.txHash}`);
  for (let t = 0; t < 30; t++) {
    await sleep(5000);
    const s = await recon.scan();
    const v = s.verdicts.find((y) => y.intentId === id);
    log(`scan: ${v?.classification ?? '-'} ${v?.reason ?? ''} proposal=${!!v?.proposal}`);
    if (v?.proposal) break;
  }

  const open = async (label: string) => {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 900 }, deviceScaleFactor: 1.2 });
    await ctx.addInitScript(CURSOR_SCRIPT);
    const p = await ctx.newPage();
    await p.goto(srv.url + '/');
    await p.mouse.move(400, 450);
    debugPages.push(p);
    return { p, label };
  };
  const one = await open('operator-1');
  const two = await open('operator-2');
  const capOne = await startCapture(one.p, `${clips}/operator-1`, 960, 1080);
  const capTwo = await startCapture(two.p, `${clips}/operator-2`, 960, 1080);
  const signIn = async (p: Page) => {
    await typeSlow(p, '#token', operatorToken, 8);
    await glideClick(p, 'button[type=submit]');
    await p.waitForSelector(`button[aria-label="Open case ${id}"]`);
  };
  await Promise.all([signIn(one.p), signIn(two.p)]);
  await sleep(800);
  await Promise.all([
    glideClick(one.p, `button[aria-label="Open case ${id}"]`),
    glideClick(two.p, `button[aria-label="Open case ${id}"]`),
  ]);
  await Promise.all([one.p.waitForSelector('#facts dd'), two.p.waitForSelector('#facts dd')]);
  await sleep(1200);
  // session 1 records the proposal; session 2 re-opens the case to see it
  await glideClick(one.p, 'button:has-text("Record a proposal")');
  await one.p.waitForSelector('#status:has-text("propose")');
  await glideClick(two.p, `button[aria-label="Open case ${id}"]`);
  await Promise.all([
    one.p.waitForSelector('button:has-text("Approve one recovery")'),
    two.p.waitForSelector('button:has-text("Approve one recovery")'),
  ]);
  await Promise.all([typeSlow(one.p, '#confirm', id, 30), typeSlow(two.p, '#confirm', id, 34)]);
  await sleep(500);
  // both press "Approve" at the same moment
  capOne.mark('approve');
  capTwo.mark('approve');
  const glide = async (p: Page) => {
    const box = await p.locator('button:has-text("Approve one recovery")').boundingBox();
    if (!box) throw new Error('approve not visible');
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 28 });
  };
  await Promise.all([glide(one.p), glide(two.p)]);
  await sleep(400);
  const press = async (p: Page) => {
    await p.mouse.down();
    await p.mouse.up();
  };
  await Promise.all([press(one.p), press(two.p)]);
  await Promise.all([
    one.p.waitForSelector('#status:has-text("approve")'),
    two.p.waitForSelector('#status:has-text("approve")'),
  ]);
  const showStatus = (p: Page) => bringIntoView(p, '#status');
  await Promise.all([showStatus(one.p), showStatus(two.p)]);
  const st1 = await one.p.locator('#status').innerText();
  const st2 = await two.p.locator('#status').innerText();
  log(`approve: one=${st1} | two=${st2}`);
  await sleep(2500);
  // both press "Resume" at the same moment
  capOne.mark('resume');
  capTwo.mark('resume');
  const resumeVisible = async (p: Page) => {
    if (!(await p.locator('button:has-text("Resume an approved recovery")').count())) {
      await glideClick(p, `button[aria-label="Open case ${id}"]`);
      await p.waitForSelector('button:has-text("Resume an approved recovery")');
    }
  };
  await Promise.all([resumeVisible(one.p), resumeVisible(two.p)]);
  await Promise.all([
    glideClick(one.p, 'button:has-text("Resume an approved recovery")'),
    glideClick(two.p, 'button:has-text("Resume an approved recovery")'),
  ]);
  const settled = async (p: Page) => {
    for (let k = 0; k < 24; k++) {
      await sleep(2500);
      const txt = await p.locator('#status').innerText();
      if (/CONFIRMED|ALREADY|REFUSED|LEASE|BUSY|IN_PROGRESS|STALE/i.test(txt)) return txt;
    }
    return p.locator('#status').innerText();
  };
  const [r1, r2] = await Promise.all([settled(one.p), settled(two.p)]);
  log(`resume: one=${r1} | two=${r2}`);
  await Promise.all([showStatus(one.p), showStatus(two.p)]);
  await sleep(3000);
  // the session that was told BUSY presses "Resume" once more, after the payout is confirmed
  const busy = /BUSY/.test(r1) ? one : two;
  const capBusy = busy === one ? capOne : capTwo;
  capBusy.mark('again');
  let again = '';
  if (await busy.p.locator('button:has-text("Resume an approved recovery")').count()) {
    await glideClick(busy.p, 'button:has-text("Resume an approved recovery")');
    again = `${busy.label}: ${await settled(busy.p)}`;
  } else {
    await glideClick(busy.p, `button[aria-label="Open case ${id}"]`);
    again = `${busy.label}: no resume control after completion`;
  }
  log(`again: ${again}`);
  await showStatus(busy.p);
  await sleep(3000);
  // wait for the receipt in both
  for (const p of [one.p, two.p]) {
    for (let k = 0; k < 30; k++) {
      if (
        (
          await p
            .locator('#receipt')
            .innerText()
            .catch(() => '')
        ).includes('RESOLVED')
      )
        break;
      await sleep(3000);
      await glideClick(p, `button[aria-label="Open case ${id}"]`);
    }
  }
  capOne.mark('receipt');
  capTwo.mark('receipt');
  await one.p.locator('#receipt').scrollIntoViewIfNeeded();
  await two.p.locator('#receipt').scrollIntoViewIfNeeded();
  await sleep(3500);
  const c1 = await capOne.stop();
  const c2 = await capTwo.stop();
  log(`footage: ${c1.seconds.toFixed(1)} s and ${c2.seconds.toFixed(1)} s`);

  // the facts, from the ledger
  const rec = recon.store.getRecovery(id);
  const memo = rec?.immutablePayload
    ? (JSON.parse(rec.immutablePayload) as { memoText: string }).memoText
    : '';
  const pays = (await horizon.get(
    `/accounts/${wallets.payout.publicKey}/payments?join=transactions&limit=200&order=asc`,
  )) as {
    json: {
      _embedded?: {
        records?: {
          type: string;
          transaction_hash: string;
          amount?: string;
          transaction?: { memo?: string };
        }[];
      };
    };
  };
  const payouts = (pays.json._embedded?.records ?? []).filter(
    (p) => p.type === 'payment' && p.transaction?.memo === memo,
  );
  const receipt = recon.receipt(id);
  const files = {
    'run.json': {
      run_id: runId,
      commit,
      network: 'testnet',
      purpose: 'demo video footage: two operator sessions race to approve and resume one recovery',
      fixture_notice: 'controlled provider fixture; the payout is a testnet XLM stand-in, not fiat',
      started_ledger: health.latestLedger,
      accounts: {
        customer: wallets.customer.publicKey,
        receiving: wallets.receiving.publicKey,
        payout: wallets.payout.publicKey,
        recipient: wallets.recipient.publicKey,
      },
      intent: { id, amount: '2.0000000', memo: x.intent.memo.value },
      customer_tx: pay.txHash,
      sessions: { approve: { one: st1, two: st2 }, resume: { one: r1, two: r2 }, resume_again: again },
      recovery: { state: rec?.state, payout_tx: rec?.outboundTxHash, payout_memo: memo },
      payouts_with_memo_on_ledger: payouts.map((p) => ({ tx: p.transaction_hash, amount: p.amount })),
      footage: { 'operator-1': c1, 'operator-2': c2 },
    },
    'receipt.json': receipt,
  };
  writeEvidence(evDir, files, forbidden);
  log(`payouts with memo ${memo}: ${payouts.length}; evidence in ${evDir}`);
} catch (e) {
  for (const [i, p] of debugPages.entries())
    await p.screenshot({ path: `${runDir}/failure-${i + 1}.png`, fullPage: true }).catch(() => undefined);
  throw e;
} finally {
  await browser.close();
  await srv.close();
  await provider.stop();
}
