// LIVE Stellar TESTNET run of SP-ANCHOR-1 (docs/anchor-protocol.md) against SDF's reference anchor.
//
//   pnpm anchor:run
//
// Read-only towards the anchor: SEP-10 login with a throwaway testnet key, SEP-24 withdrawals opened through the
// anchor's own interactive page (filled headlessly with synthetic test data), user payments in bounded amounts,
// then one final anchor read + one ledger read per case judged by the unchanged frozen matcher.
// Shortpaid takes no recovery action against the anchor. Secrets stay in ignored var/; evidence is redacted.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { DEFAULT_POLICY, evaluate, parseStroops, type Verdict } from '@shortpaid/core';
import { AnchorClient, checkAnchorClaim, mapSep24Withdrawal, type Sep24Record } from '@shortpaid/anchor';
import { HorizonClient, TESTNET_HORIZON, fetchPaymentsPage } from '@shortpaid/stellar';
import { stable, writeEvidence } from './lib/evidence.ts';

const HOME = 'testanchor.stellar.org';
const AMOUNT = '2';
const SPEND_CAP = parseStroops('20');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Pay = { amount: string; memo: 'correct' | 'wrong' };
interface CaseSpec {
  id: string;
  pays: Pay[];
  expect: { classification: Verdict['classification']; reason: Verdict['reason']; proposal: false };
}
// Frozen in docs/anchor-protocol.md before the first counted run.
const CASES: CaseSpec[] = [
  {
    id: 'H1',
    pays: [{ amount: AMOUNT, memo: 'correct' }],
    expect: { classification: 'ALREADY_PROCESSED', reason: null, proposal: false },
  },
  {
    id: 'H2',
    pays: [{ amount: AMOUNT, memo: 'correct' }],
    expect: { classification: 'ALREADY_PROCESSED', reason: null, proposal: false },
  },
  {
    id: 'H3',
    pays: [{ amount: AMOUNT, memo: 'correct' }],
    expect: { classification: 'ALREADY_PROCESSED', reason: null, proposal: false },
  },
  {
    id: 'W1',
    pays: [{ amount: AMOUNT, memo: 'wrong' }],
    expect: { classification: 'REVIEW', reason: 'MEMO_MISMATCH', proposal: false },
  },
  {
    id: 'W2',
    pays: [{ amount: AMOUNT, memo: 'wrong' }],
    expect: { classification: 'REVIEW', reason: 'MEMO_MISMATCH', proposal: false },
  },
  {
    id: 'A1',
    pays: [{ amount: '1.5', memo: 'correct' }],
    expect: { classification: 'REVIEW', reason: 'AMOUNT_MISMATCH', proposal: false },
  },
  {
    id: 'D1',
    pays: [
      { amount: AMOUNT, memo: 'correct' },
      { amount: AMOUNT, memo: 'correct' },
    ],
    expect: { classification: 'REVIEW', reason: 'AMBIGUOUS_ONE_TO_MANY', proposal: false },
  },
  { id: 'N1', pays: [], expect: { classification: 'WAITING', reason: null, proposal: false } },
];

const total = CASES.flatMap((c) => c.pays).reduce((s, p) => s + parseStroops(p.amount), 0n);
if (total > SPEND_CAP) throw new Error(`plan spends ${total} stroops, over the cap`);

const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain').length > 0;
const runId = `anchor-${new Date()
  .toISOString()
  .replace(/[-:]/g, '')
  .replace(/\.\d+Z$/, 'Z')}`;
const secretDir = join('var', 'anchor', runId);
mkdirSync(secretDir, { recursive: true });

const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);

// 1. throwaway user account
const user = Keypair.random();
writeFileSync(join(secretDir, 'user.json'), JSON.stringify({ secret: user.secret() }), { mode: 0o600 });
const fb = await fetch(`https://friendbot.stellar.org/?addr=${user.publicKey()}`);
if (!fb.ok) throw new Error(`friendbot ${fb.status}`);
log(`user account ${user.publicKey()} funded`);

// 2. anchor login
const anchor = new AnchorClient({ homeDomain: HOME });
const info = await anchor.discover();
await anchor.authenticate(user);
log(`SEP-10 ok; anchor signing key ${info.signingKey}`);

// 3. open one withdrawal per case through the anchor's own interactive page
const browser = await chromium.launch();
const opened: { spec: CaseSpec; id: string; record: Sep24Record; forbidden: string[] }[] = [];
async function open(spec: CaseSpec): Promise<void> {
  const { id, url } = await anchor.startWithdrawal({
    assetCode: 'native',
    amount: AMOUNT,
    account: user.publicKey(),
  });
  const forbidden = [url, new URL(url).searchParams.get('token') ?? ''];
  const page = await browser.newPage();
  // the interactive URL carries a bearer token: never let it reach logs, even inside an error
  const scrub = (e: unknown) =>
    new Error(
      String((e as Error).message ?? e)
        .split(url)
        .join('<interactive-url>')
        .replace(/eyJ[\w.-]+/g, '<token>'),
    );
  const fields: Record<string, string> = {
    amount: AMOUNT,
    name: 'Test',
    surname: 'Fixture',
    email: 'shortpaid-test@example.com',
    bank: '110000000',
    account: '000123456',
  };
  // the form is server-rendered before its scripts attach: confirm the anchor's own result screen, else reload
  let submitted = false;
  for (let attempt = 1; attempt <= 3 && !submitted; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await page.waitForSelector('input[name="amount"]', { timeout: 45_000 });
      await page.waitForTimeout(1500 * attempt);
      for (const [k, v] of Object.entries(fields)) await page.fill(`input[name="${k}"]`, v);
      await page.click('button:has-text("Submit")');
      await page.waitForSelector('text=Transaction information', { timeout: 20_000 });
      submitted = true;
    } catch (e) {
      log(`${spec.id}: interactive form attempt ${attempt} failed: ${scrub(e).message.split('\n')[0]}`);
    }
  }
  if (!submitted) throw new Error(`${spec.id}: anchor interactive form was not accepted`);
  let record: Sep24Record | null = null;
  for (let i = 0; i < 20 && !record?.withdraw_anchor_account; i++) {
    await sleep(1500);
    record = (await anchor.getTransaction(id)).record;
  }
  await page.close();
  if (!record?.withdraw_anchor_account || record.status !== 'pending_user_transfer_start')
    throw new Error(
      `${spec.id}: anchor did not reach pending_user_transfer_start (status ${record?.status})`,
    );
  opened.push({ spec, id, record, forbidden });
  log(
    `${spec.id}: withdrawal ${id} -> pay ${record.withdraw_anchor_account} memo ${record.withdraw_memo_type}:${record.withdraw_memo}`,
  );
}
// N1 is opened after all payments: a payment made before a withdrawal existed cannot be for it (window rule)
for (const spec of CASES.filter((c) => c.id !== 'N1')) await open(spec);

// 4. user payments
const srv = new Horizon.Server(TESTNET_HORIZON);
const sent: { caseId: string; hash: string; amount: string; memo: string; at: string }[] = [];
const watch: { caseId: string; id: string; paidAt: number; seen?: number; status?: string }[] = [];
for (const o of opened) {
  for (const [n, p] of o.spec.pays.entries()) {
    const acc = await srv.loadAccount(user.publicKey());
    const memo =
      p.memo === 'correct'
        ? Memo.id(o.record.withdraw_memo as string)
        : Memo.text(`sp-wrong-${o.spec.id}-${n}`);
    const tx = new TransactionBuilder(acc, { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(
        Operation.payment({
          destination: o.record.withdraw_anchor_account as string,
          asset: Asset.native(),
          amount: p.amount,
        }),
      )
      .addMemo(memo)
      .setTimeout(60)
      .build();
    tx.sign(user);
    const r = await srv.submitTransaction(tx);
    sent.push({
      caseId: o.spec.id,
      hash: r.hash,
      amount: p.amount,
      memo: `${memo.type}:${String(memo.value)}`,
      at: new Date().toISOString(),
    });
    if (n === 0) watch.push({ caseId: o.spec.id, id: o.id, paidAt: Date.now() });
    log(`${o.spec.id}: paid ${p.amount} XLM memo ${memo.type} -> ${r.hash}`);
  }
}

await open(CASES.find((c) => c.id === 'N1') as CaseSpec);
await browser.close();

// 5. observe how fast the anchor moves off pending_user_transfer_start (latency evidence, not a verdict)
const lastPay = Date.now();
while (Date.now() - lastPay < 60_000) {
  for (const w of watch.filter((x) => x.seen === undefined)) {
    const { record } = await anchor.getTransaction(w.id);
    if (record.status !== 'pending_user_transfer_start') {
      w.seen = Date.now() - w.paidAt;
      w.status = record.status;
    }
  }
  await sleep(3000);
}

// 6. final reading: one anchor read and one ledger read per case
const h = new HorizonClient({ baseUrl: TESTNET_HORIZON });
const rawLedger: unknown[] = [];
const ops = [];
let cursor: string | null = null;
for (;;) {
  const page = await fetchPaymentsPage(h, user.publicKey(), 'testnet', cursor, 200);
  rawLedger.push(...page.raw);
  ops.push(...page.items.map((i) => i.op));
  if (page.rawCount < 200) break;
  cursor = page.nextCursor;
}
const now = new Date().toISOString();
const results = [];
const forbidden = [user.secret(), ...opened.flatMap((o) => o.forbidden)];
const finals = [];
for (const o of opened) {
  const { raw, record } = await anchor.getTransaction(o.id);
  const m = mapSep24Withdrawal(record);
  if (!m) throw new Error(`${o.spec.id}: record no longer maps`);
  finals.push({ o, raw, record, m });
}
// all open withdrawals are judged together, exactly as the reconciler judges all open intents
// SP-ANCHOR-1 is frozen to policy-1 (30 s) with a final reading >= 60 s after payment, as pre-registered. New uses of
// the adapter should take policyForAnchor() (packages/anchor), which is fitted to this anchor's measured latency.
const verdicts = evaluate({
  intents: finals.map((f) => f.m.intent),
  ops,
  provider: Object.fromEntries(finals.map((f) => [f.m.intent.id, f.m.provider])),
  ledger: 'ok',
  now,
  policy: DEFAULT_POLICY,
});
for (const [k, f] of finals.entries()) {
  const { o, raw, record } = f;
  const v = verdicts[k] as Verdict;
  const claim = checkAnchorClaim(record, ops);
  const genuineMiss = v.classification === 'MATCHED' && v.proposal === true;
  const verdictOk =
    genuineMiss ||
    (v.classification === o.spec.expect.classification &&
      v.reason === o.spec.expect.reason &&
      v.proposal === false);
  const claimOk = claim.result === 'NO_CLAIM' || claim.result === 'CONSISTENT' || !o.spec.id.startsWith('H');
  results.push({
    case: o.spec.id,
    anchor_transaction_id: o.id,
    anchor_status_final: record.status,
    anchor_stellar_transaction_id: record.stellar_transaction_id ?? null,
    payments: sent.filter((s) => s.caseId === o.spec.id),
    expected: o.spec.expect,
    verdict: v,
    anchor_claim_check: claim,
    genuine_anchor_miss: genuineMiss,
    pass: verdictOk && claimOk,
    anchor_record_raw: raw,
  });
  log(
    `${o.spec.id}: anchor=${record.status} shortpaid=${v.classification}/${v.reason ?? '-'} proposal=${v.proposal} claim=${claim.result} ${verdictOk && claimOk ? 'PASS' : 'FAIL'}`,
  );
}

const run = {
  protocol: 'SP-ANCHOR-1',
  run_id: runId,
  anchor: { home_domain: HOME, signing_key: info.signingKey, sep24: info.sep24 },
  user_account: user.publicKey(),
  network: 'testnet',
  git_revision: revision,
  working_tree_dirty: dirty,
  final_reading_utc: now,
  anchor_requests: anchor.requests,
  latency_ms_until_anchor_left_pending: watch.map((w) => ({
    case: w.caseId,
    ms: w.seen ?? null,
    status: w.status ?? null,
  })),
  metrics: {
    cases: results.length,
    healthy_untouched: results.filter(
      (r) => r.case.startsWith('H') && r.verdict.classification === 'ALREADY_PROCESSED',
    ).length,
    refused_for_review: results.filter((r) => r.verdict.classification === 'REVIEW').length,
    proposals: results.filter((r) => r.verdict.proposal).length,
    genuine_anchor_misses: results.filter((r) => r.genuine_anchor_miss).length,
    anchor_claims_consistent: results.filter((r) => r.anchor_claim_check.result === 'CONSISTENT').length,
    anchor_claims_inconsistent: results.filter((r) => r.anchor_claim_check.result.startsWith('CLAIM_'))
      .length,
    xlm_spent: sent.reduce((s, p) => s + Number(p.amount), 0),
  },
  all_pass: results.every((r) => r.pass),
  results,
};
const outDir = join('evidence', 'anchor', runId);
const files = writeEvidence(outDir, { 'run.json': run, 'ledger-raw.json': rawLedger }, forbidden);
writeFileSync(join(outDir, 'checksums.json'), stable(files));
log(`wrote ${outDir}; all_pass=${run.all_pass}`);
process.exit(run.all_pass ? 0 : 1);
