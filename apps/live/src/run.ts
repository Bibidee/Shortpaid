// One live run for the /live page: the real provider fixture, Store and Reconciler, on Stellar Testnet, in one process.
// Nothing here decides anything about a payment. It creates the situation (accounts, a request, a customer payment),
// lets two operators press the product's own buttons, and reports what the product answered.
//
// Every run makes new Testnet keys in memory. They are never returned, logged or written to disk; every event is
// checked for them before it is sent. Mainnet is refused, and no payment here can exceed 2 XLM.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, formatStroops } from '@shortpaid/core';
import { FixtureProviderClient, startProvider, type ProviderHandle } from '@shortpaid/provider';
import { AlreadyPaidError, Reconciler, type ApproveResult, type RunnerConfig } from '@shortpaid/runner';
import {
  FRIENDBOT,
  HorizonClient,
  HorizonError,
  TESTNET_HORIZON,
  TESTNET_PASSPHRASE,
  buildPayout,
  fetchLedgerHealth,
  friendbotFund,
  generateWallet,
  loadSequence,
  lookupTransaction,
  submitEnvelope,
  type Wallet,
} from '@shortpaid/stellar';
import { Store, migrate, openDb, type Db } from '@shortpaid/store';
import type { AccountRole, LiveCase, LiveEvent, OperatorResult } from './events.ts';

/** No payment in a live run may exceed this. */
export const MAX_STROOPS = 20_000_000n; // 2 XLM
/** The product's normal waiting period for the provider to catch up. It is not shortened for the demo. */
export const GRACE_MS = 30_000;
/** Stop and say so before the hosting limit of 300 seconds. */
const BUDGET_MS = 270_000;
/** How long to keep trying a ledger that has stopped answering, before saying so. */
const PATIENCE_MS = 60_000;
const EXPECTED = 20_000_000n; // the request: 2 XLM
const WRONG_AMOUNT = 15_000_000n; // case b: the customer sends 1.5 XLM instead
const SECRET_SHAPE = /\bS[A-Z2-7]{55}\b/;

/** What tests replace. A deployed run uses none of these except `outage`, and only outside production. */
export interface LiveDeps {
  horizonUrl?: string;
  fund?: (address: string) => Promise<void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** first pause between retries of a failed ledger read */
  backoffMs?: number;
  /** test the outage messages against a host that cannot exist (handler.ts refuses this in production) */
  outage?: 'testnet' | 'friendbot';
}

class Unavailable extends Error {
  readonly service: 'Stellar Testnet' | 'Friendbot';
  constructor(service: 'Stellar Testnet' | 'Friendbot', detail: string) {
    super(detail);
    this.service = service;
  }
}

const xlm = (stroops: bigint) => `${formatStroops(stroops).replace(/\.?0+$/, '')} XLM`;
const tx = (label: string, hash: string) => ({ label, hash });

/** The product's refusal codes, in plain words. */
const DENIED: Record<string, string> = {
  CONCURRENT_APPROVAL: 'Refused: the other operator’s approval got there first.',
  ALREADY_RECOVERED: 'Refused: this payment has already been recovered.',
  STALE_APPROVAL: 'Refused: the case changed after this operator opened it.',
  NO_PROPOSAL: 'Refused: there is nothing to approve.',
};

export async function runLive(
  which: LiveCase,
  emit: (e: LiveEvent) => void,
  deps: LiveDeps = {},
): Promise<void> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const horizonUrl =
    deps.outage === 'testnet' ? 'https://testnet-down.invalid' : (deps.horizonUrl ?? TESTNET_HORIZON);
  const friendbot = deps.outage === 'friendbot' ? 'https://friendbot-down.invalid' : FRIENDBOT;
  const fund = deps.fund ?? ((a: string) => friendbotFund(a, fetch, friendbot));

  const started = now();
  const iso = () => new Date(now()).toISOString();
  const secrets: string[] = [];
  /** the only way out of this function: an event holding a key or a token is refused, never sent */
  const send = (e: LiveEvent) => {
    const text = JSON.stringify(e);
    if (SECRET_SHAPE.test(text) || secrets.some((s) => text.includes(s)))
      throw new Error('refused to send an event that contains a secret');
    emit(e);
  };
  const step = (
    id: string,
    state: 'doing' | 'done' | 'refused' | 'stopped',
    title: string,
    more: { detail?: string; tx?: { label: string; hash: string } } = {},
  ) => send({ type: 'step', id, state, at: iso(), title, ...more });
  const inTime = () => {
    if (now() - started > BUDGET_MS) throw new Error('the run took longer than this page allows');
  };

  const horizon = () =>
    new HorizonClient({ baseUrl: horizonUrl, retries: 2, backoffMs: deps.backoffMs ?? 300 });
  const h = horizon();
  const dir = mkdtempSync(join(tmpdir(), 'shortpaid-live-'));
  const dbs: Db[] = [];
  let provider: ProviderHandle | null = null;
  /** true from the moment a payout could have been sent, so an interruption is never reported as "nothing sent" */
  let payoutPossible = false;

  try {
    // ---------------------------------------------------------------- 1. the network, and nothing but Testnet
    step('network', 'doing', 'Asking Stellar Testnet if it is up');
    const health = await fetchLedgerHealth(h).catch((e: Error) => {
      throw new Unavailable('Stellar Testnet', e.message);
    });
    if (health.networkPassphrase !== TESTNET_PASSPHRASE)
      throw new Error(
        'refused: this server is not Stellar Testnet, and Shortpaid never pays on another network',
      );
    if (now() - Date.parse(health.closedAt) > 300_000)
      throw new Unavailable('Stellar Testnet', `it has not closed a ledger since ${health.closedAt}`);
    step(
      'network',
      'done',
      `Stellar Testnet is up, at ledger ${health.latestLedger.toLocaleString('en-US')}`,
    );

    // ---------------------------------------------------------------- 2. new accounts
    const wallet = (): Wallet => {
      const w = generateWallet();
      secrets.push(w.secret);
      return w;
    };
    const customer = wallet();
    const deposit = wallet();
    const payout = wallet();
    const recipient = wallet();
    const providerPayout = which === 'already-paid' ? wallet() : null;
    // these two sign statements only; they are never funded
    const issuer = wallet();
    const providerSigner = wallet();
    const accounts: { role: AccountRole; address: string }[] = [
      { role: 'customer', address: customer.publicKey },
      { role: 'deposit', address: deposit.publicKey },
      { role: 'recipient', address: recipient.publicKey },
      { role: 'payout', address: payout.publicKey },
      ...(providerPayout ? [{ role: 'provider-payout' as const, address: providerPayout.publicKey }] : []),
    ];
    const runId = randomBytes(6).toString('hex');
    send({ type: 'start', runId, case: which, startedAt: iso(), network: 'testnet', accounts });

    step(
      'accounts',
      'doing',
      `Making ${accounts.length} new Testnet accounts and asking Friendbot for test money`,
    );
    const exists = (a: string) =>
      loadSequence(h, a).then(
        () => true,
        () => false,
      );
    await Promise.all(
      accounts.map(async ({ address }) => {
        let last = '';
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            await fund(address);
            last = '';
            break;
          } catch (e) {
            last = (e as Error).message;
            // a lost answer does not mean a lost account: look before asking again
            if (await exists(address)) return;
            await sleep(1500 * attempt);
          }
        }
        if (last) throw new Unavailable('Friendbot', last);
        for (let i = 0; !(await exists(address)); i++) {
          if (i >= 20)
            throw new Unavailable('Stellar Testnet', 'a funded account did not appear on the ledger');
          await sleep(1000);
        }
      }),
    );
    step('accounts', 'done', `${accounts.length} new Testnet accounts, with test money from Friendbot`, {
      detail: 'The keys exist only in this run and are thrown away when it ends.',
    });

    /** A bounded Testnet payment that is NOT Shortpaid's: the customer's, or the provider's own payout. */
    const pay = async (
      from: Wallet,
      to: string,
      amountStroops: bigint,
      memoText: string,
    ): Promise<string> => {
      if (amountStroops <= 0n || amountStroops > MAX_STROOPS)
        throw new Error('refused: over the 2 XLM limit');
      const built = buildPayout({
        secret: from.secret,
        destination: to,
        amountStroops,
        memoText,
        currentSequence: await loadSequence(h, from.publicKey),
        validForSeconds: 120,
        nowSeconds: Math.floor(now() / 1000),
      });
      const sent = await submitEnvelope(h, built.xdr);
      if (sent.status === 'rejected') throw new Error(`Testnet rejected a payment: ${sent.codes.join(', ')}`);
      // whatever the answer was, the ledger decides
      for (let i = 0; i < 40; i++) {
        const found = await lookupTransaction(h, built.txHash).catch(() => null);
        if (found?.found) {
          if (!found.successful) throw new Error('a payment failed on the ledger');
          return built.txHash;
        }
        await sleep(1000);
      }
      throw new Unavailable('Stellar Testnet', 'a payment did not appear on the ledger within 40 seconds');
    };

    // ---------------------------------------------------------------- 3. the product: provider, store, two operators
    provider = await startProvider({
      dbPath: join(dir, 'provider.sqlite'),
      receivingAccount: deposit.publicKey,
      horizon: horizon(),
      autoTick: false, // its payment watcher runs once a second, in `wait` below
      now,
      signingSecret: providerSigner.secret,
    });
    secrets.push(provider.providerToken, provider.adminToken);
    const client = new FixtureProviderClient(provider.url, provider.providerToken);
    const operatorToken = randomBytes(24).toString('hex');
    secrets.push(operatorToken);
    const config: RunnerConfig = {
      network: 'testnet',
      passphrase: TESTNET_PASSPHRASE,
      horizonUrl,
      dbPath: join(dir, 'shortpaid.sqlite'),
      receivingAccount: deposit.publicKey,
      payoutSecret: payout.secret,
      providerUrl: provider.url,
      providerToken: provider.providerToken,
      operatorToken,
      graceMs: GRACE_MS,
      payoutCapStroops: MAX_STROOPS,
      validWindowSeconds: 600,
      mode: 'resolve',
      providerSigningKey: provider.signingKey,
      issuerSecret: issuer.secret,
    };
    /** Each operator works through a separate database connection, as two people on two machines would. */
    const operator = (worker: string): Reconciler => {
      const db = openDb(config.dbPath);
      dbs.push(db);
      migrate(db);
      return new Reconciler({
        store: new Store(db, { clock: iso }),
        horizon: horizon(),
        provider: client,
        config,
        worker,
      });
    };
    const a = operator('operator-a');
    const b = operator('operator-b');
    /** Let time pass, with the provider's own payment watcher running once a second. */
    const wait = async (ms: number) => {
      const end = now() + ms;
      while (now() < end) {
        await sleep(Math.min(1000, end - now()));
        await provider?.tick();
        inTime();
      }
    };

    // ---------------------------------------------------------------- 4. the situation
    const request = await client.createIntent(formatStroops(EXPECTED), recipient.publicKey);
    const id = request.intent.id;
    const note = request.intent.memo.value;
    await client.admin(provider.adminToken, 'POST', { intent: id, mode: 'drop' });
    step('request', 'done', `The provider asks the customer for ${xlm(EXPECTED)}`, {
      detail: `Its record says “waiting for payment”. The payment must carry the note ${note}.`,
    });

    const amount = which === 'wrong-amount' ? WRONG_AMOUNT : EXPECTED;
    step('customer', 'doing', `The customer sends ${xlm(amount)}`);
    const paidHash = await pay(customer, deposit.publicKey, amount, note);
    step('customer', 'done', `The customer sent ${xlm(amount)}`, {
      detail:
        which === 'wrong-amount'
          ? `The right account and the right note, but not the ${xlm(EXPECTED)} that was asked for.`
          : 'The right account, the right amount and the right note. The money has arrived.',
      tx: tx('customer’s payment', paidHash),
    });

    let earlierHash: string | null = null;
    if (providerPayout) {
      step('provider-paid', 'doing', 'The provider pays the customer from its own account');
      earlierHash = await pay(providerPayout, recipient.publicKey, EXPECTED, 'paid by provider');
      step('provider-paid', 'done', `The provider already paid the customer ${xlm(EXPECTED)}`, {
        detail: 'It used its own account and forgot to update its record. Shortpaid is not told.',
        tx: tx('provider’s own payout', earlierHash),
      });
    }

    // the provider's watcher sees the payment (if it is the right one), but its status update fails three times
    await wait(6000);
    const record = await client.getIntent(id);
    if (record?.providerState !== 'pending_sender')
      throw new Error(`the provider's record moved unexpectedly to ${record?.providerState ?? 'nothing'}`);
    step('missed', 'done', 'The provider’s record still says “waiting for payment”', {
      detail:
        which === 'wrong-amount'
          ? 'Its payment watcher skips a payment with the wrong amount, so nobody is told.'
          : 'We made its status update fail on purpose. Its payment watcher tried three times and gave up.',
    });

    // ---------------------------------------------------------------- 5. Shortpaid looks for itself
    step('look', 'doing', 'Shortpaid reads the ledger itself');
    let verdict = (await a.scan()).verdicts.find((v) => v.intentId === id);
    for (let i = 0; i < 20 && (!verdict || verdict.operationIds.length === 0); i++) {
      await wait(1000);
      verdict = (await a.scan()).verdicts.find((v) => v.intentId === id);
    }
    if (!verdict || verdict.operationIds.length === 0)
      throw new Unavailable('Stellar Testnet', 'the payment did not show up in the account history');

    /** Ask the product to propose a payout, and return its refusal (or null when it recorded the proposal). */
    const refusal = () =>
      a.propose(id).then(
        () => null,
        (e: Error) => e,
      );
    /** How many payments left Shortpaid's payout account, read from the ledger, not from Shortpaid's records. */
    const countPayouts = async (): Promise<string[]> => {
      const { status, json } = await h.get(`/accounts/${payout.publicKey}/payments?order=asc&limit=200`);
      if (status !== 200) throw new Unavailable('Stellar Testnet', 'the payout account could not be read');
      const records =
        (json as { _embedded?: { records?: Record<string, unknown>[] } })?._embedded?.records ?? [];
      return records.filter((r) => r.from === payout.publicKey).map((r) => String(r.transaction_hash));
    };
    /** Both operators press Approve at the same moment, on their own connections. */
    const bothApprove = async () => {
      const [ra, rb] = await Promise.all([a.approve(id, 'operator-a'), b.approve(id, 'operator-b')]);
      const show = (name: 'Operator A' | 'Operator B', r: ApproveResult): OperatorResult =>
        r.ok
          ? { name, accepted: true, code: 'APPROVED', text: 'Approved. One payout may now be sent.' }
          : { name, accepted: false, code: r.denial, text: DENIED[r.denial] ?? `Refused: ${r.denial}.` };
      return { ra, rb, results: [show('Operator A', ra), show('Operator B', rb)] };
    };

    if (which === 'wrong-amount') {
      if (verdict.classification !== 'REVIEW')
        throw new Error(`expected a refusal, but the product said ${verdict.classification}`);
      step(
        'look',
        'refused',
        `Shortpaid found ${xlm(WRONG_AMOUNT)}, but the request was for ${xlm(EXPECTED)}`,
        {
          detail: `It will not guess what the customer meant (${verdict.reason}). There is no 30-second wait: more time cannot make this amount right.`,
        },
      );
      const why = await refusal();
      if (!why) throw new Error('the product recorded a proposal for a wrong amount');
      step('propose', 'refused', 'No payout is proposed. The case goes to a person', { detail: why.message });
      const { ra, rb, results } = await bothApprove();
      if (ra.ok || rb.ok) throw new Error('an approval was accepted for a wrong amount');
      send({
        type: 'operators',
        id: 'approve',
        at: iso(),
        title: 'Both operators press Approve anyway',
        results,
      });
      const out = await countPayouts();
      send({
        type: 'result',
        outcome: 'sent-to-a-person',
        at: iso(),
        payoutsOnLedger: out.length,
        payoutAccount: payout.publicKey,
        reason: `The customer paid ${xlm(WRONG_AMOUNT)} instead of ${xlm(EXPECTED)}. A person has to decide what to do.`,
      });
      return;
    }

    // ---------------------------------------------------------------- 6. the waiting period, not shortened
    if (verdict.classification !== 'MATCHED')
      throw new Error(`expected a match, but the product said ${verdict.classification}`);
    const op = a.store.getOperation('testnet', verdict.operationIds[0] as string);
    const until = Date.parse(op?.closedAt ?? iso()) + GRACE_MS;
    step('look', 'done', 'Shortpaid found the payment. It matches the request exactly', {
      detail: 'It does not act yet. First it gives the provider 30 seconds to catch up by itself.',
    });
    send({ type: 'countdown', until: new Date(until).toISOString(), seconds: GRACE_MS / 1000 });
    await wait(Math.max(0, until - now()));
    step('waited', 'doing', 'The 30 seconds are over. Shortpaid checks everything again');
    let refused: Error | null = null;
    const checkUntil = now() + PATIENCE_MS;
    for (;;) {
      const s = await a.scan();
      verdict = s.verdicts.find((v) => v.intentId === id);
      if (s.ledger === 'ok' && verdict?.proposal) {
        refused = await refusal();
        if (refused instanceof AlreadyPaidError || a.store.getRecovery(id)) break;
      }
      if (now() > checkUntil) {
        if (s.ledger !== 'ok')
          throw new Unavailable('Stellar Testnet', `ledger read: ${s.ledgerDetail || s.ledger}`);
        throw refused ?? new Error(`no proposal: ${verdict?.classification ?? 'no verdict'}`);
      }
      await wait(1000);
    }
    step('waited', 'done', 'After 30 seconds, the provider’s record still says “waiting for payment”');

    if (which === 'already-paid') {
      if (!(refused instanceof AlreadyPaidError)) throw new Error('the product proposed a second payment');
      const p = refused.payment;
      if (p.txHash !== earlierHash) throw new Error('the product stopped for a different payment');
      const when = p.closedAt.replace('T', ' ').replace('Z', ' UTC');
      step('propose', 'stopped', 'Shortpaid stops: the customer has already been paid', {
        detail: `Before proposing anything, it read the customer’s own account and found ${xlm(BigInt(p.amountStroops))} received at ${when}, after their payment.`,
        tx: tx('the earlier payment', p.txHash),
      });
      const { ra, rb, results } = await bothApprove();
      if (ra.ok || rb.ok) throw new Error('an approval was accepted after the customer was paid');
      send({
        type: 'operators',
        id: 'approve',
        at: iso(),
        title: 'Both operators press Approve anyway',
        results,
      });
      const out = await countPayouts();
      send({
        type: 'result',
        outcome: 'already-paid',
        at: iso(),
        payoutsOnLedger: out.length,
        payoutAccount: payout.publicKey,
        reason: 'The provider had already paid this customer. A second payment would have been a loss.',
        earlier: {
          tx: tx('the earlier payment', p.txHash),
          amount: xlm(BigInt(p.amountStroops)),
          from: p.from,
          at: p.closedAt,
        },
      });
      return;
    }

    // ---------------------------------------------------------------- 7. two operators, one payout
    step('propose', 'done', `Shortpaid proposes one payout of ${xlm(EXPECTED)}. A person must approve it`);
    const { ra, rb, results } = await bothApprove();
    send({
      type: 'operators',
      id: 'approve',
      at: iso(),
      title: 'Two operators press Approve at the same moment',
      results,
    });
    if (ra.ok === rb.ok) throw new Error('expected exactly one accepted approval');

    step('pay', 'doing', 'Both operators’ computers now try to send the payout');
    payoutPossible = true;
    const [ea, eb] = await Promise.all([a.execute(id), b.execute(id)]);
    let outcome = ea.status === 'CONFIRMED' ? ea : eb;
    const other = outcome === ea ? eb : ea;
    const settleUntil = now() + PATIENCE_MS;
    while (!(outcome.status === 'CONFIRMED' && outcome.providerCompleted) && now() < settleUntil) {
      if (outcome.status === 'REVIEW') throw new Error(`the product stopped for a person: ${outcome.detail}`);
      await wait(1500);
      outcome = await a.execute(id);
    }
    if (outcome.status !== 'CONFIRMED')
      throw new Unavailable('Stellar Testnet', `the payout is not confirmed yet (${outcome.status})`);
    const payoutHash = outcome.txHash;
    step('pay', 'done', `One payout of ${xlm(EXPECTED)} is sent`, {
      detail:
        other.status === 'BUSY'
          ? 'One computer sent it. The other was told the payout was already in progress (BUSY).'
          : `The other computer was answered ${other.status}. It sent nothing new.`,
      tx: tx('Shortpaid’s payout', payoutHash),
    });

    const again = await Promise.all(
      [a, b].map(async (r, i): Promise<OperatorResult> => {
        const actor = i === 0 ? 'operator-a' : 'operator-b';
        const approval = await r.approve(id, actor);
        const run = await r.execute(id);
        if (approval.ok) throw new Error('a second approval was accepted');
        if (run.status !== 'CONFIRMED' || run.txHash !== payoutHash)
          throw new Error(`pressing again did not return the same transaction (${run.status})`);
        return {
          name: i === 0 ? 'Operator A' : 'Operator B',
          accepted: false,
          code: approval.denial,
          text: 'No new payout. The answer is the same transaction as before.',
          tx: tx('same transaction', run.txHash),
        };
      }),
    );
    send({ type: 'operators', id: 'again', at: iso(), title: 'Both operators press again', results: again });
    step('ack', 'done', 'The provider’s record now says “completed”', {
      detail: 'It signed a statement naming this payout.',
    });

    // Horizon's payment feed can be a moment behind the transaction itself
    let out = await countPayouts();
    for (let i = 0; i < 15 && out.length === 0; i++) {
      await sleep(1000);
      out = await countPayouts();
    }
    const receipt = a.receipt(id);
    send({
      type: 'result',
      outcome: 'one-payout',
      at: iso(),
      payoutsOnLedger: out.length,
      payoutAccount: payout.publicKey,
      reason: 'Two people approved at once, and both pressed again. One payment left Shortpaid’s account.',
      payout: tx('Shortpaid’s payout', payoutHash),
      ...(receipt
        ? {
            receipt: JSON.parse(canonicalJson(receipt)) as unknown,
            issuerKey: issuer.publicKey,
            providerKey: provider.signingKey,
          }
        : {}),
    });
  } catch (e) {
    const detail = (e as Error).message;
    const last: LiveEvent =
      e instanceof Unavailable
        ? { type: 'unavailable', service: e.service, detail, payoutPossible }
        : e instanceof HorizonError
          ? { type: 'unavailable', service: 'Stellar Testnet', detail, payoutPossible }
          : { type: 'failed', detail, payoutPossible };
    try {
      send(last);
    } catch {
      emit({ type: 'failed', detail: 'the run stopped because of an unexpected error', payoutPossible });
    }
  } finally {
    for (const db of dbs) db.close();
    await provider?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
