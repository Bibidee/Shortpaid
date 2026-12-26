/* eslint-disable @typescript-eslint/no-explicit-any -- raw Horizon/evidence JSON is read untyped on purpose: this verifier shares no types or code with the product */
// Independent evidence verifier.
//
//   pnpm evidence:verify [--run <run-id>] [--offline]
//
// INDEPENDENCE: this file imports nothing from packages/ (no matcher, no Stellar SDK, no decision function). It uses
// only Node built-ins and fresh Horizon reads. Shared dependencies, disclosed: Horizon testnet as the data source and
// Node's fetch / sha256. A passing run proves: saved bytes are unchanged (checksums) AND the public ledger still shows
// the declared transactions/operations with the declared attributes. It does not prove off-chain facts: the provider
// records are snapshots of a controlled fixture.
//
// Exit codes: 0 verified live · 1 mismatch/tamper · 3 live chain unavailable (historical snapshot only, NOT verified live)
import { createHash } from 'node:crypto';
import { checkDeclaredPayment, decimalToStroops } from './lib/verify-payment.ts';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const HORIZON = 'https://horizon-testnet.stellar.org';
const PASSPHRASE = 'Test SDF Network ; September 2015';
const argv = process.argv.slice(2);
const only = argv.includes('--run') ? argv[argv.indexOf('--run') + 1] : undefined;
const offline = argv.includes('--offline');
// verify only one SP-ANCHOR-1 directory (used to prove that a doctored copy is rejected)
const anchorDir = argv.includes('--anchor-dir') ? argv[argv.indexOf('--anchor-dir') + 1] : undefined;

type Check = { run: string; id: string; status: 'PASS' | 'FAIL' | 'UNAVAILABLE'; detail: string };
const checks: Check[] = [];
const add = (run: string, id: string, ok: boolean | 'unavailable', detail: string): void => {
  checks.push({ run, id, status: ok === 'unavailable' ? 'UNAVAILABLE' : ok ? 'PASS' : 'FAIL', detail });
};

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** exact stroops from a Horizon decimal string, parsed locally */
function stroops(s: string): bigint {
  const m = /^(\d+)\.(\d{7})$/.exec(s);
  if (!m) return -1n;
  return BigInt(m[1] as string) * 10_000_000n + BigInt(m[2] as string);
}

async function horizon(path: string): Promise<{ status: number; json: any } | 'unavailable'> {
  if (offline) return 'unavailable';
  try {
    const r = await fetch(HORIZON + path, {
      signal: AbortSignal.timeout(15_000),
      headers: { accept: 'application/json' },
    });
    // rate limits, server errors and anything but 200/404 mean "could not read", never "does not match"
    if (r.status !== 200 && r.status !== 404) return 'unavailable';
    return { status: r.status, json: r.status === 200 ? await r.json() : null };
  } catch {
    return 'unavailable';
  }
}

/**
 * An account's COMPLETE payment history, read page by page to the end. A history that cannot be read
 * to its end is 'incomplete', never treated as "nothing else there".
 */
const MAX_HISTORY_PAGES = 50;
async function fullHistory(
  account: string,
  extra = '',
): Promise<{ records: any[]; pages: number } | 'unavailable' | { incomplete: number }> {
  const records: any[] = [];
  let cursor = '';
  for (let pages = 1; pages <= MAX_HISTORY_PAGES; pages++) {
    const page = await horizon(
      `/accounts/${account}/payments?order=asc&limit=200&include_failed=true${extra}${cursor ? `&cursor=${cursor}` : ''}`,
    );
    if (page === 'unavailable' || page.status !== 200) return 'unavailable';
    const recs = page.json._embedded.records as any[];
    // complete only if the history starts at the account's creation; a pruned history proves no absence
    if (pages === 1 && !(recs[0]?.type === 'create_account' && recs[0]?.account === account))
      return { incomplete: 0 };
    records.push(...recs);
    if (recs.length < 200) return { records, pages };
    const next = recs[recs.length - 1]?.paging_token;
    if (!next || next === cursor) return 'unavailable';
    cursor = next;
  }
  return { incomplete: MAX_HISTORY_PAGES };
}

async function verifyRun(dir: string, id: string): Promise<void> {
  // 1. checksums: bytes unchanged
  const sumPath = join(dir, 'checksums.json');
  if (!existsSync(sumPath)) return add(id, 'checksums', false, 'checksums.json missing');
  const sums = JSON.parse(readFileSync(sumPath, 'utf8')) as {
    files: { path: string; sha256: string; bytes: number }[];
  };
  let bad = 0;
  for (const f of sums.files) {
    const p = join(dir, f.path);
    if (!existsSync(p) || sha(readFileSync(p)) !== f.sha256) bad++;
  }
  const listed = new Set(sums.files.map((f) => f.path).concat('checksums.json'));
  const present: string[] = [];
  const walk = (d: string, pre = ''): void => {
    for (const e of readdirSync(d)) {
      if (statSync(join(d, e)).isDirectory()) walk(join(d, e), pre + e + '/');
      else present.push(pre + e);
    }
  };
  walk(dir);
  const extra = present.filter((p) => !listed.has(p));
  add(
    id,
    'checksums',
    bad === 0 && extra.length === 0,
    `${sums.files.length} files; ${bad} changed/missing; ${extra.length} unlisted`,
  );

  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  const cases = run.cases as any[];
  const receiving: string = run.accounts.receiving;
  const payout: string = run.accounts.payout;
  const recipient: string = run.accounts.recipient;

  // 2. network identity
  const root = await horizon('/');
  if (root === 'unavailable') {
    add(id, 'network', 'unavailable', 'Horizon unreachable: saved snapshot only, not verified live');
  } else {
    add(
      id,
      'network',
      root.json?.network_passphrase === PASSPHRASE && run.network.passphrase === PASSPHRASE,
      `endpoint passphrase "${root.json?.network_passphrase}"`,
    );
  }

  // 3. every declared customer transaction and operation, read fresh
  for (const c of cases) {
    const tag = `${c.case}`;
    const tx = await horizon(`/transactions/${c.customer_tx.hash}`);
    if (tx === 'unavailable') {
      add(id, `${tag}:customer-tx`, 'unavailable', 'chain unreachable');
      continue;
    }
    if (tx.status === 404) {
      add(
        id,
        `${tag}:customer-tx`,
        'unavailable',
        'transaction not found (testnet reset?) - historical snapshot only',
      );
      continue;
    }
    const ok =
      tx.json.successful === true &&
      tx.json.ledger === c.customer_tx.ledger &&
      tx.json.created_at === c.customer_tx.closed_at;
    add(
      id,
      `${tag}:customer-tx`,
      ok,
      `ledger ${tx.json.ledger} closed ${tx.json.created_at} successful=${tx.json.successful}`,
    );
    const ops = await horizon(`/transactions/${c.customer_tx.hash}/operations?limit=200`);
    if (ops === 'unavailable' || ops.status !== 200) {
      add(id, `${tag}:operation`, 'unavailable', 'operations unreadable');
      continue;
    }
    const wantStroops = stroops(c.expected_amount) - (c.kind === 'adverse_amount' ? 1n : 0n);
    const toReceiving = (ops.json._embedded.records as any[]).filter(
      (o) => o.type === 'payment' && o.to === receiving && o.asset_type === 'native',
    );
    const hit = toReceiving.find((o) => stroops(o.amount) === wantStroops);
    const memoOk =
      c.kind === 'adverse_memo'
        ? tx.json.memo_type === 'text' && tx.json.memo !== c.memo
        : tx.json.memo === c.memo;
    add(
      id,
      `${tag}:operation`,
      !!hit && hit.id === c.ground_truth_operation_id && memoOk,
      `declared op ${c.ground_truth_operation_id}; ledger shows ${toReceiving.length} payment op(s) to the receiving account${hit ? `, amount ${hit.amount}` : ', none with the expected amount'}; memo ${memoOk ? 'as declared' : 'DIFFERS'}`,
    );
    if (c.actual.matched_operation_id !== null)
      add(
        id,
        `${tag}:match-identity`,
        c.actual.matched_operation_id === (hit?.id ?? null),
        `Shortpaid matched ${c.actual.matched_operation_id}; ledger-derived operation ${hit?.id ?? 'none'}`,
      );
  }

  // 4. every declared payout, and the total number of payouts on the payout account
  const recovered = cases.filter((c) => c.recovery && c.recovery.state === 'FINAL_CONFIRMED');
  for (const c of recovered) {
    const tag = `${c.case}`;
    const h = c.recovery.outbound_tx_hash as string;
    const tx = await horizon(`/transactions/${h}`);
    if (tx === 'unavailable' || tx.status === 404) {
      add(id, `${tag}:payout-tx`, 'unavailable', 'payout not readable on the chain right now');
      continue;
    }
    const ops = await horizon(`/transactions/${h}/operations?limit=200`);
    if (ops === 'unavailable' || ops.status !== 200) {
      add(id, `${tag}:payout-tx`, 'unavailable', 'payout operations not readable right now');
      continue;
    }
    const o = ops.json._embedded.records;
    const wantMemoPrefix = 'sp:';
    const ok =
      tx.json.successful === true &&
      tx.json.source_account === payout &&
      o.length === 1 &&
      o[0].type === 'payment' &&
      o[0].to === recipient &&
      o[0].from === payout &&
      o[0].asset_type === 'native' &&
      stroops(o[0].amount) === stroops(c.expected_amount) &&
      String(tx.json.memo ?? '').startsWith(wantMemoPrefix);
    add(
      id,
      `${tag}:payout-tx`,
      ok,
      `payout ${h.slice(0, 12)}… ledger ${tx.json.ledger}: ${o[0]?.amount} XLM to recipient, 1 operation, memo ${tx.json.memo}`,
    );
  }
  const feed = await fullHistory(payout);
  if (feed !== 'unavailable' && 'incomplete' in feed)
    add(
      id,
      'payout-account:no-duplicates',
      'unavailable',
      feed.incomplete === 0
        ? "history does not start at the account's creation (pruned): absence cannot be shown"
        : `history longer than ${feed.incomplete} pages: not fully read`,
    );
  else if (feed !== 'unavailable') {
    const outgoing = feed.records.filter((r) => r.type === 'payment' && r.from === payout);
    const toRecipient = outgoing.filter((r) => r.to === recipient);
    const declared = new Set(recovered.map((c) => c.recovery.outbound_tx_hash));
    const unexpected = outgoing.filter((r) => !declared.has(r.transaction_hash));
    add(
      id,
      'payout-account:no-duplicates',
      outgoing.length === recovered.length &&
        toRecipient.length === recovered.length &&
        unexpected.length === 0,
      `complete history (${feed.pages} page(s)): payout account sent ${outgoing.length} payment(s); ${recovered.length} declared; ${unexpected.length} undeclared`,
    );
  } else add(id, 'payout-account:no-duplicates', 'unavailable', 'payout account feed unreadable');

  // 5. provider snapshots agree with the story told in run.json (snapshot, not chain truth)
  for (const c of cases) {
    const p = JSON.parse(readFileSync(join(dir, `raw/provider-${c.intent_id}.json`), 'utf8'));
    const cb = p.callbacks as { status: string; attempts: number }[];
    const pending = (c.baseline.samples as { state: string }[]).every((s) => s.state === 'pending_sender');
    if (c.kind === 'missed' || c.kind === 'multiop')
      add(
        id,
        `${c.case}:provider-snapshot`,
        cb.length === 1 && cb[0]?.status === 'abandoned' && cb[0]?.attempts === 3 && pending,
        `callback ${cb[0]?.status}/${cb[0]?.attempts}; baseline pending_sender throughout=${pending}`,
      );
    else if (c.kind === 'healthy')
      add(
        id,
        `${c.case}:provider-snapshot`,
        cb.length === 1 && cb[0]?.status === 'delivered',
        `callback ${cb[0]?.status}`,
      );
    else if (c.kind === 'delayed')
      add(
        id,
        `${c.case}:provider-snapshot`,
        cb.length === 1 && cb[0]?.status === 'delivered' && cb[0]?.attempts === 1,
        `callback ${cb[0]?.status}`,
      );
    else
      add(
        id,
        `${c.case}:provider-snapshot`,
        cb.length === 0 && p.state === 'pending_sender',
        `no callback; state ${p.state}`,
      );
  }
}

async function verifyCrash(dir: string, id: string): Promise<void> {
  const sums = JSON.parse(readFileSync(join(dir, 'checksums.json'), 'utf8')) as {
    files: { path: string; sha256: string }[];
  };
  const bad = sums.files.filter(
    (f) => !existsSync(join(dir, f.path)) || sha(readFileSync(join(dir, f.path))) !== f.sha256,
  ).length;
  add(id, 'checksums', bad === 0, `${sums.files.length} files; ${bad} changed/missing`);
  const run = JSON.parse(readFileSync(join(dir, 'crash.json'), 'utf8'));
  const { receiving, payout, recipient } = run.accounts as Record<string, string>;
  const feed = await fullHistory(payout as string);
  const outgoing =
    feed !== 'unavailable' && !('incomplete' in feed)
      ? feed.records.filter((r) => r.type === 'payment' && r.from === payout)
      : null;
  for (const c of run.cases as any[]) {
    const tag = `${c.case}(${c.crash_point})`;
    const tx = await horizon(`/transactions/${c.customer_tx.hash}`);
    if (tx === 'unavailable' || tx.status !== 200)
      add(id, `${tag}:customer-tx`, 'unavailable', 'chain unreadable / reset');
    else {
      const ops = await horizon(`/transactions/${c.customer_tx.hash}/operations?limit=200`);
      if (ops === 'unavailable' || ops.status !== 200)
        add(id, `${tag}:customer-tx`, 'unavailable', 'operations unreadable');
      else {
        const rec = ops.json._embedded.records as any[];
        const hits = rec.filter(
          (o) =>
            o.type === 'payment' &&
            o.to === receiving &&
            o.asset_type === 'native' &&
            stroops(o.amount) === stroops(c.expected_amount),
        );
        add(
          id,
          `${tag}:customer-tx`,
          tx.json.successful === true && hits.length === 1,
          `ledger ${tx.json.ledger}, declared amount to receiving account: ${hits.length} matching operation(s)`,
        );
      }
    }
    if (outgoing === null) {
      add(id, `${tag}:payout-once`, 'unavailable', 'payout account unreadable');
      continue;
    }
    const mine = outgoing.filter((r) => r.transaction_hash === c.outbound_tx_hash);
    const ok =
      c.final_state === 'FINAL_CONFIRMED' &&
      mine.length === 1 &&
      mine[0].to === recipient &&
      stroops(mine[0].amount) === stroops(c.expected_amount);
    add(
      id,
      `${tag}:payout-once`,
      ok,
      `exactly ${mine.length} on-chain payment(s) carry the confirmed hash ${String(c.outbound_tx_hash).slice(0, 12)}…, ${mine[0]?.amount} XLM`,
    );
  }
  if (outgoing !== null)
    add(
      id,
      'payout-account:total',
      outgoing.length === (run.cases as any[]).length,
      `payout account sent ${outgoing.length} payment(s) for ${(run.cases as any[]).length} obligations despite kills, resumes and re-approvals`,
    );
  add(
    id,
    'harness-verdict',
    run.all_pass === true,
    `the run's own all_pass flag: ${run.all_pass} (informational; the checks above are independent)`,
  );
}

/**
 * SP-ANCHOR-1 runs (evidence/anchor): records from SDF's reference anchor. The anchor's records are authenticated
 * snapshots we cannot re-fetch without the run's throwaway key; what anyone can re-check is the ledger side. For
 * each case this re-derives, from fresh Horizon reads alone, the facts each verdict rests on.
 */
async function verifyAnchor(dir: string, id: string): Promise<void> {
  const raw = JSON.parse(readFileSync(join(dir, 'checksums.json'), 'utf8'));
  const files = (Array.isArray(raw) ? raw : raw.files) as { path: string; sha256: string }[];
  const bad = files.filter(
    (f) => !existsSync(join(dir, f.path)) || sha(readFileSync(join(dir, f.path))) !== f.sha256,
  );
  const listed = new Set(files.map((f) => f.path).concat('checksums.json'));
  const extra = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .filter((p) => !listed.has(p));
  add(
    id,
    'checksums',
    bad.length === 0 && extra.length === 0,
    `${files.length} files; ${bad.length} changed/missing; ${extra.length} unlisted`,
  );
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  add(id, 'network', run.network === 'testnet', `declared network ${run.network}`);
  const user: string = run.user_account;
  for (const r of run.results as any[]) {
    const rec = r.anchor_record_raw;
    const dest: string = rec.withdraw_anchor_account;
    const want = decimalToStroops(rec.amount_in);
    if (want === null) {
      add(
        id,
        `${r.case}:record-amount`,
        false,
        `anchor amount_in ${JSON.stringify(rec.amount_in)} is not exact`,
      );
      continue;
    }
    const memo: string = rec.withdraw_memo;
    // every declared payment, read fresh
    const seen: { hash: string; to: string; amount: bigint; memoType: string; memo: string }[] = [];
    let unreadable = false;
    for (const p of r.payments as any[]) {
      const tx = await horizon(`/transactions/${p.hash}`);
      const ops = await horizon(`/transactions/${p.hash}/operations?limit=200`);
      const readable =
        tx !== 'unavailable' && ops !== 'unavailable' && tx.status === 200 && ops.status === 200;
      const res = checkDeclaredPayment(
        p,
        { source: user, destination: dest },
        readable ? tx.json : null,
        readable ? (ops.json._embedded.records as Record<string, unknown>[]) : null,
      );
      if (res.status === 'unavailable') {
        unreadable = true;
        add(id, `${r.case}:payment ${p.hash.slice(0, 12)}…`, 'unavailable', res.detail);
        continue;
      }
      add(id, `${r.case}:payment ${p.hash.slice(0, 12)}…`, res.status === 'ok', res.detail);
      if (res.status !== 'ok') continue;
      seen.push({
        hash: p.hash,
        to: dest,
        amount: res.stroops,
        memoType: readable ? tx.json.memo_type : '',
        memo: readable ? (tx.json.memo ?? '') : '',
      });
    }
    if (unreadable) {
      add(id, `${r.case}:payments`, 'unavailable', 'a declared payment could not be read');
      continue;
    }
    const exact = seen.filter(
      (x) => x.to === dest && x.memoType === 'id' && x.memo === memo && x.amount === want,
    );
    const rightMemoOtherAmount = seen.filter(
      (x) => x.memoType === 'id' && x.memo === memo && x.amount !== want,
    );
    const wrongMemo = seen.filter((x) => !(x.memoType === 'id' && x.memo === memo));
    // completeness: the user's whole history may hold a payment for this withdrawal that the run did
    // not declare. Every successful payment from the user to the anchor account with this memo must be declared.
    const hist = await fullHistory(user, '&join=transactions');
    if (hist === 'unavailable' || 'incomplete' in hist)
      add(
        id,
        `${r.case}:no-undeclared-payment`,
        'unavailable',
        'the user account history could not be read to its end',
      );
    else {
      const declaredHashes = new Set((r.payments as any[]).map((p) => p.hash));
      const forThis = hist.records.filter(
        (x) =>
          x.type === 'payment' &&
          x.transaction_successful === true &&
          x.from === user &&
          x.to === dest &&
          x.transaction?.memo_type === 'id' &&
          x.transaction?.memo === memo,
      );
      const undeclared = forThis.filter((x) => !declaredHashes.has(x.transaction_hash));
      add(
        id,
        `${r.case}:no-undeclared-payment`,
        undeclared.length === 0,
        undeclared.length === 0
          ? `complete user history (${hist.pages} page(s)): ${forThis.length} payment(s) with memo ${memo}, all declared`
          : `UNDECLARED payment(s) with memo ${memo}: ${undeclared.map((x) => x.transaction_hash.slice(0, 12)).join(', ')}`,
      );
    }
    // the facts each verdict rests on, derived from the ledger alone
    const v = r.verdict.classification + '/' + (r.verdict.reason ?? '-');
    const facts =
      exact.length >= 2
        ? v === 'REVIEW/AMBIGUOUS_ONE_TO_MANY'
        : exact.length === 1
          ? v === 'ALREADY_PROCESSED/-' || v === 'MATCHED/-'
          : rightMemoOtherAmount.length > 0
            ? v === 'REVIEW/AMOUNT_MISMATCH'
            : wrongMemo.length > 0
              ? v === 'REVIEW/MEMO_MISMATCH'
              : v === 'WAITING/-';
    add(
      id,
      `${r.case}:verdict-facts`,
      facts && r.verdict.proposal === false,
      `${exact.length} exact, ${rightMemoOtherAmount.length} right-memo/other-amount, ${wrongMemo.length} wrong-memo payment(s); declared ${v}, proposal ${r.verdict.proposal}`,
    );
    // what the anchor claimed about the ledger
    const claimed: string | null = r.anchor_stellar_transaction_id;
    if (claimed) {
      const tx = await horizon(`/transactions/${claimed}`);
      if (tx === 'unavailable') add(id, `${r.case}:anchor-claim`, 'unavailable', 'claimed hash unreadable');
      else
        add(
          id,
          `${r.case}:anchor-claim`,
          tx.status === 200 && exact.some((e) => e.hash === claimed),
          `anchor names ${claimed.slice(0, 12)}…, which is ${exact.some((e) => e.hash === claimed) ? 'one of the exact payments' : 'NOT an exact payment'}`,
        );
    }
    const pendingWithFunds = rec.status === 'pending_user_transfer_start' && seen.length > 0;
    if (pendingWithFunds)
      add(
        id,
        `${r.case}:provider-gap`,
        true,
        `anchor still "${rec.status}" while ${seen.length} payment(s) from the user reached ${dest.slice(0, 6)}… (observed discrepancy)`,
      );
  }
}

/** Saved runs of the /live page: the bytes, every transaction shown, and the payouts counted on the ledger again. */
async function verifyLive(dir: string, id = 'live page'): Promise<void> {
  const sums = JSON.parse(readFileSync(join(dir, 'checksums.json'), 'utf8')) as {
    files: { path: string; sha256: string }[];
  };
  const bad = sums.files.filter((f) => sha(readFileSync(join(dir, f.path))) !== f.sha256);
  const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
  add(
    id,
    'checksums',
    bad.length === 0 && files.length === sums.files.length,
    `${files.length} runs; ${bad.length} changed`,
  );
  for (const f of files) {
    const which = f.replace('.jsonl', '');
    const events = readFileSync(join(dir, f), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const accounts = Object.fromEntries(
      events.find((e) => e.type === 'start').accounts.map((a: any) => [a.role, a.address]),
    );
    const result = events.find((e) => e.type === 'result');
    const history = await fullHistory(accounts.payout);
    if (history === 'unavailable') add(id, `${which}:payouts`, 'unavailable', 'payout account not readable');
    else if ('incomplete' in history)
      add(id, `${which}:payouts`, false, 'the payout account history is incomplete');
    else {
      const out = history.records.filter((r) => r.from === accounts.payout && r.transaction_successful);
      const right =
        out.length === result.payoutsOnLedger &&
        out.length === (which === 'missed' ? 1 : 0) &&
        out.every((r) => r.transaction_hash === result.payout?.hash && r.to === accounts.recipient);
      add(id, `${which}:payouts`, right, `${out.length} payment(s) left Shortpaid's payout account`);
    }
    // every transaction the page links to exists and succeeded
    const hashes = new Set<string>(JSON.stringify(events).match(/(?<="hash":")[0-9a-f]{64}/g) ?? []);
    for (const hash of hashes) {
      const t = await horizon(`/transactions/${hash}`);
      if (t === 'unavailable') add(id, `${which}:${hash.slice(0, 8)}`, 'unavailable', 'not readable');
      else
        add(
          id,
          `${which}:${hash.slice(0, 8)}`,
          t.json?.successful === true,
          'shown by the page, on the ledger',
        );
    }
    if (which !== 'already-paid') continue;
    const e = result.earlier;
    const ops = await horizon(`/transactions/${e.tx.hash}/payments`);
    if (ops === 'unavailable') add(id, `${which}:earlier`, 'unavailable', 'not readable');
    else {
      const p = ops.json?._embedded.records[0];
      add(
        id,
        `${which}:earlier`,
        p?.from === accounts['provider-payout'] && p?.to === accounts.recipient && p?.amount === '2.0000000',
        'the provider had already paid the customer 2 XLM',
      );
    }
  }
}

if (anchorDir) {
  await verifyAnchor(anchorDir, `anchor-dir ${anchorDir}`);
} else {
  const root = 'evidence/runs';
  const runs = existsSync(root)
    ? readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory() && (!only || d === only))
    : [];
  if (runs.length === 0 && !existsSync('evidence/crash')) {
    console.error('no evidence runs found');
    process.exit(1);
  }
  for (const r of runs) await verifyRun(join(root, r), r);
  const crashRoot = 'evidence/crash';
  if (!only && existsSync(crashRoot))
    for (const r of readdirSync(crashRoot).filter((d) => statSync(join(crashRoot, d)).isDirectory()))
      await verifyCrash(join(crashRoot, r), r);

  const anchorRoot = 'evidence/anchor';
  if (!only && existsSync(anchorRoot))
    for (const r of readdirSync(anchorRoot).filter((d) => statSync(join(anchorRoot, d)).isDirectory()))
      await verifyAnchor(join(anchorRoot, r), r);
  if (!only && existsSync('evidence/live')) await verifyLive('evidence/live');
  const films = existsSync('evidence/video') ? readdirSync('evidence/video') : [];
  for (const d of films.filter((f) => f.startsWith('film-') && (!only || f === only)))
    await verifyLive(join('evidence/video', d), d);
}

const w = Math.max(...checks.map((c) => c.id.length));
console.log(
  `\nShortpaid evidence verification ${offline ? '(OFFLINE: checksums and saved-data consistency only)' : '(fresh reads from ' + HORIZON + ')'}\n`,
);
let last = '';
for (const c of checks) {
  if (c.run !== last) console.log(`\nrun ${(last = c.run)}`);
  console.log(`  ${c.status.padEnd(11)} ${c.id.padEnd(w)}  ${c.detail}`);
}
const fail = checks.filter((c) => c.status === 'FAIL');
const unavail = checks.filter((c) => c.status === 'UNAVAILABLE');
const pass = checks.filter((c) => c.status === 'PASS');
console.log(
  `\n${pass.length} passed, ${fail.length} failed, ${unavail.length} unavailable at ${new Date().toISOString()}`,
);
if (fail.length) {
  console.log('RESULT: MISMATCH - evidence does not match the ledger or has been altered');
  process.exit(1);
}
if (unavail.length) {
  console.log(
    'RESULT: HISTORICAL SNAPSHOT - saved bytes intact, but the live chain could not confirm everything. NOT verified live.',
  );
  process.exit(3);
}
console.log(
  'RESULT: LIVE VERIFIED - checksums intact and the public testnet ledger matches every declared transaction and operation',
);
