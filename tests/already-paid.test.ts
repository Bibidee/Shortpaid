// The provider already paid the customer from its own account, but its record still says pending. Shortpaid must not pay
// again: it reads what the customer has received since their own payment, whoever sent it.
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderIntentSnapshot } from '@shortpaid/store';
import { creditTo, generateWallet } from '@shortpaid/stellar';
import { startOperatorServer, type AlreadyPaidError } from '@shortpaid/runner';
import type { FakeRecord } from './helpers/fake-horizon.ts';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

/** the provider's own treasury: not the Shortpaid payout account, and no Shortpaid memo */
const treasury = generateWallet().publicKey;
const providerPays = (o: Partial<FakeRecord> = {}) =>
  w.fh.addPayment({ from: treasury, to: w.recipient.publicKey, amount: '2.0000000', ...o });

async function missedPayment(): Promise<ProviderIntentSnapshot> {
  const s = await w.createIntent('2.0000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  return s;
}

describe('the customer was already paid by someone else', () => {
  it('before a proposal: refuses to propose, and shows the operator the earlier transaction and the reason', async () => {
    w = await World.create();
    const s = await missedPayment();
    const id = s.intent.id;
    const earlier = providerPays();
    const e = (await w.recon.propose(id).catch((x: unknown) => x)) as AlreadyPaidError;
    expect(e.name).toBe('AlreadyPaidError');
    expect(e.message).toContain(earlier.txHash);
    expect(e.payment).toMatchObject({ txHash: earlier.txHash, from: treasury, stage: 'before-proposal' });
    expect(w.store.getRecovery(id)).toBeUndefined();

    const api = await startOperatorServer(w.recon, { token: 'o'.repeat(32) });
    try {
      const headers = { authorization: `Bearer ${'o'.repeat(32)}` };
      const refused = await fetch(`${api.url}/api/cases/${id}/propose`, { method: 'POST', headers });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        code: 'CUSTOMER_ALREADY_PAID',
        detail: expect.stringContaining('after their own payment'),
        earlierPayment: { txHash: earlier.txHash },
      });
      const view = (await (await fetch(`${api.url}/api/cases/${id}`, { headers })).json()) as {
        earlierPayment: { txHash: string };
      };
      expect(view.earlierPayment.txHash).toBe(earlier.txHash);
    } finally {
      await api.close();
    }
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('after the approval: stops for review before claiming, signing or sending anything', async () => {
    w = await World.create();
    const id = (await missedPayment()).intent.id;
    await w.recon.propose(id);
    expect((await w.recon.approve(id, 'operator')).ok).toBe(true);
    const earlier = providerPays();
    const out = await w.recon.execute(id);
    expect(out).toMatchObject({ status: 'REVIEW', detail: expect.stringContaining(earlier.txHash) });
    const rec = w.store.getRecovery(id)!;
    expect(rec).toMatchObject({ state: 'REVIEW', providerClaimedAt: null, signedEnvelopeXdr: null });
    expect(rec.lastError).toMatch(/^CUSTOMER_ALREADY_PAID/);
    expect(w.recon.earlierPayment(id)).toMatchObject({ txHash: earlier.txHash, stage: 'before-claim' });
    // pressing again changes nothing, and the operator can close the case as "no payout by Shortpaid"
    expect(await w.recon.execute(id)).toMatchObject({ status: 'REVIEW' });
    expect(await w.recon.resolveReview(id, 'operator', 'paid by the provider')).toMatchObject({ ok: true });
    expect([w.fh.submits, w.payoutsOnLedger()]).toEqual([0, 0]);
  });

  it('after signing, before the first submission: the signed payout is never submitted', async () => {
    w = await World.create();
    const id = (await missedPayment()).intent.id;
    await w.recon.propose(id);
    await w.recon.approve(id, 'operator');
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(id)).rejects.toThrow('CRASH');
    const earlier = providerPays();
    w.t += 61_000;
    w.newReconciler();
    expect(await w.recon.execute(id)).toMatchObject({
      status: 'REVIEW',
      detail: expect.stringContaining('never submitted'),
    });
    expect(w.recon.earlierPayment(id)).toMatchObject({
      txHash: earlier.txHash,
      stage: 'before-first-submit',
    });
    expect([w.fh.submits, w.payoutsOnLedger()]).toEqual([0, 0]);
  });

  it('an expired approval cannot be renewed once the customer has been paid', async () => {
    w = await World.create();
    const id = (await missedPayment()).intent.id;
    await w.recon.propose(id);
    await w.recon.approve(id, 'operator');
    const dying = w.newReconciler((p) => {
      if (p === 'afterProviderClaim') throw new Error('CRASH');
    });
    await expect(dying.execute(id)).rejects.toThrow('CRASH');
    w.t += 16 * 60_000; // past the 15-minute approval window, with the provider claim held
    w.newReconciler();
    expect(await w.recon.execute(id)).toMatchObject({ status: 'REVIEW' });
    const earlier = providerPays();
    expect(await w.recon.renewApproval(id, 'operator')).toEqual({
      ok: false,
      denial: 'CUSTOMER_ALREADY_PAID',
      detail: earlier.txHash,
    });
    expect([w.fh.submits, w.payoutsOnLedger()]).toEqual([0, 0]);
  });

  it('finds it however it arrived, and on any page of a busy customer account', async () => {
    w = await World.create();
    const id = (await missedPayment()).intent.id;
    for (let i = 0; i < 230; i++) providerPays({ amount: '0.1000000' });
    const earlier = providerPays({ type: 'path_payment_strict_receive' });
    await expect(w.recon.propose(id)).rejects.toThrow(earlier.txHash);
    const g = w.recipient.publicKey;
    const raw = {
      id: '7',
      transaction_successful: true,
      transaction_hash: 'ab',
      created_at: '2026-12-18T10:00:00Z',
      transaction: { memo_type: 'none' },
    };
    const credit = { amountStroops: 20_000_000n, from: treasury, asset: { type: 'native' } };
    expect(
      creditTo(g, { ...raw, type: 'create_account', account: g, funder: treasury, starting_balance: '2' }),
    ).toMatchObject(credit);
    expect(
      creditTo(g, {
        ...raw,
        type: 'payment',
        asset_type: 'native',
        from: treasury,
        to: g,
        to_muxed: 'M…',
        amount: '2.0000000',
      }),
    ).toMatchObject(credit);
  });

  it('if the customer history cannot be read, nothing is proposed and nothing is sent', async () => {
    w = await World.create();
    const id = (await missedPayment()).intent.id;
    const unreadable = (_m: string, path: string) => path === `/accounts/${w.recipient.publicKey}/payments`;
    w.fh.faults.notFoundWhen = unreadable;
    await expect(w.recon.propose(id)).rejects.toThrow(/cannot rule out that the customer was already paid/);
    expect(w.store.getRecovery(id)).toBeUndefined();
    w.fh.faults.notFoundWhen = null;
    await w.recon.propose(id);
    await w.recon.approve(id, 'operator');
    w.fh.faults.notFoundWhen = unreadable;
    expect(await w.recon.execute(id)).toMatchObject({ status: 'RETRY_LATER' });
    expect(w.store.getRecovery(id)).toMatchObject({ state: 'AUTHORIZED', providerClaimedAt: null });
    expect(w.payoutsOnLedger()).toBe(0);
    w.fh.faults.notFoundWhen = null;
    expect(await w.recon.execute(id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
  });
});

describe('payments that do not mean the customer was already paid', () => {
  it('an older payment, another amount, another asset, a failed payment: the recovery goes ahead once', async () => {
    w = await World.create();
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    providerPays(); // before the customer paid: cannot be the payout for it
    w.customerPays(s);
    await w.runPastGrace();
    providerPays({ amount: '2.0000001' });
    providerPays({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: treasury });
    providerPays({ success: false });
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('a Shortpaid payout for a different payment of the same customer and amount does not block this one', async () => {
    w = await World.create();
    const a = await w.createIntent('2.0000000');
    const b = await w.createIntent('2.0000000');
    for (const s of [a, b]) {
      await w.drop(s);
      w.customerPays(s);
    }
    await w.runPastGrace();
    for (const s of [a, b]) {
      await w.recon.propose(s.intent.id);
      await w.recon.approve(s.intent.id, 'operator');
      expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    }
    expect(w.payoutsOnLedger()).toBe(2);
    // the same transfer sent by hand, without that memo, is not explained by the ledger: it counts
    const c = await missedPayment();
    providerPays({ from: w.payout.publicKey });
    await expect(w.recon.propose(c.intent.id)).rejects.toThrow(/CUSTOMER_ALREADY_PAID/);
  });
});
