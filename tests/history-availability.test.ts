// Release-hardening finding C: unavailable, partial or inconsistent history is never evidence of absence. A 404 from
// Horizon for an account's payments can mean "no such account", "not ingested yet", "pruned" or "network reset"; none
// of those shows that no payout happened or that no other payment arrived.
import { afterEach, describe, expect, it } from 'vitest';
import { cursorAdvances, parseOrigin } from '@shortpaid/runner';
import { World } from './helpers/world.ts';

let w: World;
let open = false;
afterEach(async () => {
  if (open) await w.close();
  open = false;
});

async function approved() {
  const s = await w.createIntent('2.5000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  await w.recon.propose(s.intent.id);
  expect((await w.recon.approve(s.intent.id, 'operator')).ok).toBe(true);
  return s;
}
const paymentsOf = (acct: string) => `/accounts/${acct}/payments`;

describe('payout-history guard: 404 is not an empty history', () => {
  it('a 404 for the payout account on the first page: unknown, nothing is signed or sent', async () => {
    w = await World.create();
    open = true;
    const s = await approved();
    w.fh.faults.notFoundWhen = (m, p) => m === 'GET' && p === paymentsOf(w.payout.publicKey);
    const prior = await w.recon.priorPayoutOnLedger(
      JSON.parse(w.store.getRecovery(s.intent.id)!.immutablePayload!),
      null,
    );
    expect(prior.status).toBe('unknown');
    const out = await w.recon.execute(s.intent.id);
    expect(out.status).toBe('RETRY_LATER');
    expect(w.store.getRecovery(s.intent.id)!.signedEnvelopeXdr).toBeNull();
    expect(w.fh.submits).toBe(0);
    // once the history is readable again the recovery proceeds normally
    w.fh.faults.notFoundWhen = null;
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('a 404 after successful pages (history disappears mid-read): unknown', async () => {
    w = await World.create();
    open = true;
    const s = await approved();
    // 250 earlier payments from the payout account: the history spans two pages of 200
    for (let i = 0; i < 250; i++)
      w.fh.addPayment({
        from: w.payout.publicKey,
        to: w.customer.publicKey,
        amount: '0.0000001',
        memoType: 'none',
        memo: '',
      });
    w.fh.faults.notFoundWhen = (m, p, q) =>
      m === 'GET' && p === paymentsOf(w.payout.publicKey) && q.includes('cursor=');
    const prior = await w.recon.priorPayoutOnLedger(
      JSON.parse(w.store.getRecovery(s.intent.id)!.immutablePayload!),
      null,
    );
    expect(prior).toMatchObject({ status: 'unknown' });
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'RETRY_LATER' });
    expect(w.fh.submits).toBe(0);
  });

  it('a 404 during the re-check before the first submission: the envelope is not submitted', async () => {
    w = await World.create();
    open = true;
    const s = await approved();
    w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored')
        w.fh.faults.notFoundWhen = (m, path) => m === 'GET' && path === paymentsOf(w.payout.publicKey);
    });
    const out = await w.recon.execute(s.intent.id);
    expect(out.status).toBe('RETRY_LATER');
    expect(w.fh.submits).toBe(0);
    expect(w.store.getRecovery(s.intent.id)!.attempts).toBe(0);
  });

  it('a network reset that removed the payout account: unknown, nothing sent', async () => {
    w = await World.create();
    open = true;
    const s = await approved();
    const prior = JSON.parse(w.store.getRecovery(s.intent.id)!.immutablePayload!);
    w.fh.records = w.fh.records.filter((r) => r.from !== w.payout.publicKey && r.to !== w.payout.publicKey);
    w.fh.accounts.delete(w.payout.publicKey);
    expect((await w.recon.priorPayoutOnLedger(prior, null)).status).toBe('unknown');
  });

  it('the renewal guard treats a 404 the same way', async () => {
    w = await World.create();
    open = true;
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterProviderClaim') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    w.t += 16 * 60_000;
    w.newReconciler();
    expect((await w.recon.execute(s.intent.id)).status).toBe('REVIEW');
    w.fh.faults.notFoundWhen = (m, p) => m === 'GET' && p === paymentsOf(w.payout.publicKey);
    expect(await w.recon.renewApproval(s.intent.id, 'operator')).toMatchObject({
      ok: false,
      denial: 'PAYOUT_HISTORY_UNREADABLE',
    });
  });
});

describe('receiving-account scan: 404 is not the end of the feed', () => {
  it('a 404 for the receiving account mid-scan leaves coverage incomplete and supports no proposal', async () => {
    w = await World.create();
    open = true;
    const s = await w.createIntent('2.5000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    w.fh.faults.notFoundWhen = (m, p) => m === 'GET' && p === paymentsOf(w.receiving.publicKey);
    const sum = await w.recon.scan();
    expect(sum.ledger).not.toBe('ok');
    const v = sum.verdicts.find((x) => x.intentId === s.intent.id) as { proposal?: boolean } | undefined;
    expect(v?.proposal ?? false).toBe(false);
    await expect(w.recon.propose(s.intent.id)).rejects.toThrow();
  });

  it('a 404 after earlier successful scans does not hide a second payment for the same intent', async () => {
    w = await World.create();
    open = true;
    const s = await w.createIntent('2.5000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    expect((await w.recon.scan()).ledger).toBe('ok');
    w.customerPays(s); // the customer pays a second time
    w.fh.faults.notFoundWhen = (m, p) => m === 'GET' && p === paymentsOf(w.receiving.publicKey);
    const sum = await w.recon.scan();
    expect(sum.ledger).not.toBe('ok');
    expect(w.store.latestCoverage(`payments:${w.receiving.publicKey}`)?.complete ?? false).toBe(false);
  });

  it('a malformed history-origin record is treated as unknown origin, not as a crash or as complete history', async () => {
    w = await World.create();
    open = true;
    const s = await w.createIntent('2.5000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan();
    w.store.setCheckpoint(`history-origin:payments:${w.receiving.publicKey}`, '{not json');
    const sum = await w.recon.scan();
    const v = sum.verdicts.find((x) => x.intentId === s.intent.id) as {
      classification: string;
      proposal: boolean;
    };
    expect(v.classification).toBe('INCONCLUSIVE');
    expect(v.proposal).toBe(false);
  });
});

describe('paging and origin records are validated, not trusted', () => {
  it('a cursor must move forward: equal, missing or lower tokens do not advance', () => {
    expect(cursorAdvances(null, '100')).toBe(true);
    expect(cursorAdvances('100', '101')).toBe(true);
    expect(cursorAdvances('100', '100')).toBe(false);
    expect(cursorAdvances('100', '99')).toBe(false);
    expect(cursorAdvances('100', '')).toBe(false);
    expect(cursorAdvances('100', undefined)).toBe(false);
    // tokens beyond 2^53 are compared exactly
    expect(cursorAdvances('9007199254740993', '9007199254740992')).toBe(false);
  });

  it('only a well-formed origin record counts', () => {
    expect(parseOrigin('{"kind":"creation","at":"2026-12-01T00:00:00Z"}')).toEqual({
      kind: 'creation',
      at: '2026-12-01T00:00:00Z',
    });
    expect(parseOrigin('{"kind":"creation"}')).toBeNull();
    expect(parseOrigin('{"kind":"complete","at":"2026-12-01T00:00:00Z"}')).toBeNull();
    expect(parseOrigin('[]')).toBeNull();
    expect(parseOrigin('{oops')).toBeNull();
    expect(parseOrigin(null)).toBeNull();
  });
});
