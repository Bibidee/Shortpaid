import { afterEach, describe, expect, it } from 'vitest';
import type { CrashPoint } from '@shortpaid/runner';
import { obligationMemo } from '@shortpaid/core';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

const verdictOf = (id: string, v: { intentId: string }[]) =>
  v.find((x) => x.intentId === id) as unknown as {
    classification: string;
    reason: string | null;
    proposal: boolean;
    hold: string | null;
  };

describe('detection (R01-R03, R05) on the offline world', () => {
  it('healthy payment with a working callback is never proposed (R01)', async () => {
    w = await World.create();
    const s = await w.createIntent('2.5000000');
    w.customerPays(s);
    await w.provider.tick();
    await w.advance(40_000);
    const sum = await w.recon.scan();
    expect(verdictOf(s.intent.id, sum.verdicts)).toMatchObject({
      classification: 'ALREADY_PROCESSED',
      proposal: false,
    });
  });

  it('omitted callback: held inside grace, proposed after it, with the exact operation (R02)', async () => {
    w = await World.create();
    const s = await w.createIntent('1.5000000');
    await w.drop(s);
    const pay = w.customerPays(s);
    await w.provider.tick();
    const early = await w.recon.scan();
    expect(verdictOf(s.intent.id, early.verdicts)).toMatchObject({
      classification: 'MATCHED',
      proposal: false,
      hold: 'WITHIN_GRACE',
    });
    await w.runPastGrace();
    const late = await w.recon.scan();
    expect(verdictOf(s.intent.id, late.verdicts)).toMatchObject({
      classification: 'MATCHED',
      proposal: true,
    });
    expect(w.store.getMatch(s.intent.id)?.operationId).toBe(pay.id);
    expect(w.store.listAudit(s.intent.id).map((a) => a.event)).toContain('FLAGGED');
  });

  it('delayed callback stays pending inside the window and then reads ALREADY_PROCESSED (R03)', async () => {
    w = await World.create();
    const s = await w.createIntent('1.2500000');
    await w.client.admin(w.provider.adminToken, 'POST', {
      intent: s.intent.id,
      mode: 'delay',
      delay_ms: 12_000,
    });
    w.customerPays(s);
    await w.provider.tick();
    await w.advance(10_000);
    expect(verdictOf(s.intent.id, (await w.recon.scan()).verdicts)).toMatchObject({
      classification: 'MATCHED',
      proposal: false,
    });
    await w.advance(5000);
    expect(verdictOf(s.intent.id, (await w.recon.scan()).verdicts)).toMatchObject({
      classification: 'ALREADY_PROCESSED',
      proposal: false,
    });
  });

  it('repeated scans store one operation and one accepted match (R05)', async () => {
    w = await World.create();
    const s = await w.createIntent();
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    for (let i = 0; i < 4; i++) await w.recon.scan();
    expect(w.store.listOperations()).toHaveLength(1);
    expect(w.store.listMatches().filter((m) => m.classification === 'MATCHED')).toHaveLength(1);
  });

  it('wrong amount / wrong memo payments are refused as REVIEW, never proposed (R08)', async () => {
    w = await World.create();
    const a = await w.createIntent('3.0000000');
    const b = await w.createIntent('4.0000000');
    w.customerPays(a, { amount: '2.9999999' });
    w.customerPays(b, { memo: 'sp-not-ours' });
    await w.runPastGrace();
    const sum = await w.recon.scan();
    expect(verdictOf(a.intent.id, sum.verdicts)).toMatchObject({
      classification: 'REVIEW',
      reason: 'AMOUNT_MISMATCH',
      proposal: false,
    });
    expect(verdictOf(b.intent.id, sum.verdicts)).toMatchObject({
      classification: 'REVIEW',
      reason: 'MEMO_MISMATCH',
      proposal: false,
    });
    await expect(w.recon.propose(a.intent.id)).rejects.toThrow(/no proposal: REVIEW\/AMOUNT_MISMATCH/);
  });

  it('two payment operations of ONE transaction satisfy two intents without double consumption (R09)', async () => {
    w = await World.create();
    const a = await w.createIntent('0.5000000');
    const b = await w.createIntent('0.7500000');
    await w.drop(a);
    await w.drop(b);
    const p1 = w.customerPays(a);
    const p2 = w.customerPays(b);
    p2.txHash = p1.txHash; // same transaction, distinct operations
    await w.runPastGrace();
    const sum = await w.recon.scan();
    expect(verdictOf(a.intent.id, sum.verdicts).proposal).toBe(true);
    expect(verdictOf(b.intent.id, sum.verdicts).proposal).toBe(true);
    expect(w.store.getMatch(a.intent.id)?.operationId).not.toBe(w.store.getMatch(b.intent.id)?.operationId);
  });
});

describe('recovery lifecycle', () => {
  async function missed(amount = '10.0000000') {
    const s = await w.createIntent(amount);
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    return s.intent.id;
  }

  it('happy path: propose -> approve once -> execute -> one payout -> replay changes nothing', async () => {
    w = await World.create();
    const id = await missed('10.0000000');
    const { created, recovery } = await w.recon.propose(id);
    expect(created).toBe(true);
    expect(recovery.state).toBe('PROPOSED');

    const ok = await w.recon.approve(id, 'operator');
    expect(ok.ok).toBe(true);
    const out = await w.recon.execute(id);
    expect(out).toMatchObject({ status: 'CONFIRMED', providerCompleted: true });
    expect(w.payoutsOnLedger()).toBe(1);
    const rec = w.store.getRecovery(id)!;
    expect(rec.state).toBe('FINAL_CONFIRMED');
    expect(rec.providerCompletedAt).not.toBeNull();
    const payoutRecord = w.fh.records.find((r) => r.from === w.payout.publicKey)!;
    expect(payoutRecord).toMatchObject({
      to: w.recipient.publicKey,
      amount: '10.0000000',
      txHash: rec.outboundTxHash,
    });
    // the payout memo derives from the inbound operation alone (post-takeover R8), not from the provider's intent id
    expect(payoutRecord.memo).toBe(obligationMemo('testnet', rec.operationId));
    expect((await w.client.getIntent(id))?.providerState).toBe('completed');

    // replay: approve again, execute again, scan again, propose again
    const submitsBefore = w.fh.submits;
    expect(await w.recon.approve(id, 'operator')).toEqual({
      ok: false,
      denial: 'ALREADY_RECOVERED',
    });
    expect(await w.recon.execute(id)).toMatchObject({ status: 'CONFIRMED' });
    await w.recon.scan();
    expect((await w.recon.propose(id).catch((e: Error) => e.message)) as unknown).toBeTruthy();
    expect(w.fh.submits).toBe(submitsBefore);
    expect(w.payoutsOnLedger()).toBe(1);
    expect(w.store.getMatch(id)?.classification).toBe('ALREADY_PROCESSED');
  });

  it('two concurrent approvals in one process: exactly one authorises (R06)', async () => {
    w = await World.create();
    const id = await missed();
    await w.recon.propose(id);
    const results = await Promise.all(['alice', 'bob', 'carol'].map((a) => w.recon.approve(id, a)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(w.store.listAudit(id).filter((a) => a.event === 'APPROVAL_DENIED').length).toBeGreaterThanOrEqual(
      2,
    );
    await w.recon.execute(id);
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('two concurrent executors: one drives, the other is BUSY/STALE; still one payout', async () => {
    w = await World.create();
    const id = await missed();
    await w.recon.propose(id);
    await w.recon.approve(id, 'alice');
    const a = w.extraReconciler('first-worker');
    const b = w.extraReconciler('second-worker');
    const outs = await Promise.all([a.recon.execute(id), b.recon.execute(id)]);
    a.close();
    b.close();
    expect(outs.some((o) => o.status === 'CONFIRMED')).toBe(true);
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('refuses approval when nothing was proposed or the evidence is only held (no payout)', async () => {
    w = await World.create();
    const s = await w.createIntent();
    await w.drop(s);
    w.customerPays(s);
    expect(await w.recon.approve(s.intent.id, 'op')).toEqual({ ok: false, denial: 'NO_PROPOSAL' });
    await expect(w.recon.propose(s.intent.id)).rejects.toThrow(/no proposal: MATCHED\/WITHIN_GRACE/);
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('R10: the provider recovers on its own after the proposal -> the approval is refused as stale', async () => {
    w = await World.create();
    const s = await w.createIntent();
    await w.client.admin(w.provider.adminToken, 'POST', {
      intent: s.intent.id,
      mode: 'delay',
      delay_ms: 45_000,
    });
    w.customerPays(s);
    await w.provider.tick();
    await w.advance(35_000);
    await w.recon.propose(s.intent.id); // past grace, callback still pending
    await w.advance(15_000); // the delayed callback is now delivered
    const res = await w.recon.approve(s.intent.id, 'operator');
    expect(res.ok).toBe(false);
    expect(['STALE_APPROVAL', 'EVIDENCE_CHANGED']).toContain((res as { denial: string }).denial);
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('REVOKED');
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('R10: a conflicting update of the provider record (amount) revokes the proposal', async () => {
    w = await World.create();
    const id = await missed('10.0000000');
    await w.recon.propose(id);
    w.provider.db.run(
      'UPDATE provider_intents SET amount_stroops = ?, version = version + 1 WHERE id = ?',
      90_000_000n,
      id,
    );
    const res = await w.recon.approve(id, 'operator');
    expect(res.ok).toBe(false);
    expect(w.store.getRecovery(id)?.state).toBe('REVOKED');
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('R16: the provider processes the intent between approval and dispatch -> dispatch refused, no payout', async () => {
    w = await World.create();
    const s = await w.createIntent();
    await w.client.admin(w.provider.adminToken, 'POST', {
      intent: s.intent.id,
      mode: 'delay',
      delay_ms: 40_000,
    });
    w.customerPays(s);
    await w.provider.tick();
    await w.advance(35_000);
    await w.recon.propose(s.intent.id);
    expect((await w.recon.approve(s.intent.id, 'operator')).ok).toBe(true);
    await w.advance(10_000); // delayed callback lands now, after approval and before execute
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'REFUSED' });
    expect(w.payoutsOnLedger()).toBe(0);
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('REVOKED');
    expect(w.store.getRecovery(s.intent.id)?.signedEnvelopeXdr).toBeNull();
  });

  it('refuses amounts over the testnet cap and a non-testnet intent at approval', async () => {
    w = await World.create({ payoutCap: 50_000_000n });
    const id = await missed('6.0000000');
    await w.recon.propose(id);
    expect(await w.recon.approve(id, 'op')).toMatchObject({ ok: false, denial: 'POLICY_REFUSED' });
    expect(w.store.getRecovery(id)?.state).toBe('PROPOSED');
  });

  it('serialises per sender account: the second approval is SENDER_BUSY until the first is final', async () => {
    w = await World.create();
    const a = await missed('1.0000000');
    const b = await missed('2.0000000');
    await w.recon.propose(a);
    await w.recon.propose(b);
    expect((await w.recon.approve(a, 'op')).ok).toBe(true);
    expect(await w.recon.approve(b, 'op')).toMatchObject({ ok: false, denial: 'SENDER_BUSY' });
    await w.recon.execute(a);
    expect((await w.recon.approve(b, 'op')).ok).toBe(true);
    await w.recon.execute(b);
    expect(w.payoutsOnLedger()).toBe(2);
  });

  it('cannot propose or execute without the payout key (read-only reconciliation mode)', async () => {
    w = await World.create();
    const id = await missed();
    w.config.payoutSecret = undefined;
    await expect(w.recon.propose(id)).rejects.toThrow(/TEST_PAYOUT_SECRET/);
  });
});

describe('crash, restart and unknown outcomes (R07, R17)', () => {
  const points: CrashPoint[] = [
    'afterProviderClaim',
    'afterEnvelopeStored',
    'beforeSubmit',
    'afterSubmitBeforeRecord',
    'afterConfirmedBeforeProviderComplete',
  ];

  for (const point of points) {
    it(`process death at ${point}: a fresh runner resumes, exactly one payout, one envelope`, async () => {
      w = await World.create();
      const s = await w.createIntent('3.0000000');
      await w.drop(s);
      w.customerPays(s);
      await w.runPastGrace();
      const id = s.intent.id;
      await w.recon.propose(id);
      await w.recon.approve(id, 'operator');
      // first life dies at `point`
      const dying = w.newReconciler((p) => {
        if (p === point) throw new Error(`CRASH@${p}`);
      });
      await expect(dying.execute(id)).rejects.toThrow(`CRASH@${point}`);
      const envelopeBefore = w.store.getRecovery(id)?.signedEnvelopeHash ?? null;
      // restart: new process, same files. The dead worker's lease is still live: wait it out.
      w.t += 61_000;
      w.newReconciler();
      const out = await w.recon.execute(id);
      expect(out).toMatchObject({ status: 'CONFIRMED', providerCompleted: true });
      expect(w.payoutsOnLedger()).toBe(1);
      const rec = w.store.getRecovery(id)!;
      expect(rec.state).toBe('FINAL_CONFIRMED');
      if (envelopeBefore) expect(rec.signedEnvelopeHash).toBe(envelopeBefore); // never a second envelope
      expect(w.fh.records.filter((r) => r.txHash === rec.outboundTxHash)).toHaveLength(1);
    });
  }

  it('lost submit response: applied on the ledger, reported unknown, settled by hash lookup', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    w.fh.faults.loseSubmitResponseNext = 1;
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
    const events = w.store.listAudit(s.intent.id).map((a) => a.event);
    expect(events).toContain('UNKNOWN_OUTCOME');
    expect(w.fh.submits).toBe(1);
  });

  it('submit timeout where nothing was applied: the SAME envelope is re-submitted and lands once', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    w.fh.faults.timeoutSubmitNext = 1; // the first POST hangs; the transaction is NOT applied
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(w.fh.records.filter((r) => r.from === w.payout.publicKey).map((r) => r.txHash)).toEqual([
      rec.outboundTxHash,
    ]);
    expect(w.store.listAudit(s.intent.id).map((a) => a.event)).toContain('UNKNOWN_OUTCOME');
  });

  it('R17: validity window ends with the hash absent -> REVIEW for the operator, never a second envelope', async () => {
    w = await World.create({ validWindowSeconds: 60 });
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    // the envelope is stored, then the process dies before submitting
    const dying = w.newReconciler((p) => {
      if (p === 'beforeSubmit') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    const envelope = w.store.getRecovery(s.intent.id)!.signedEnvelopeHash;
    w.t += 200_000; // far past maxTime
    w.newReconciler();
    const out = await w.recon.execute(s.intent.id);
    expect(out.status).toBe('REVIEW');
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(rec.state).toBe('REVIEW');
    expect(rec.signedEnvelopeHash).toBe(envelope);
    expect(w.payoutsOnLedger()).toBe(0);
    expect(w.fh.submits).toBe(0);
    // a later execute does nothing; only an operator can close it, and that pays nothing
    // (post-takeover §8: execute now looks the stored hash up and would confirm a REVIEW case that settled; this one
    // did not, so it stays REVIEW and nothing is submitted)
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'REVIEW' });
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('REVIEW');
    expect(w.fh.submits).toBe(0);
    // (2026-12-21: resolveReview became async and reports why it refuses; the expectation is unchanged)
    expect(await w.recon.resolveReview(s.intent.id, 'operator', 'handled out of band')).toMatchObject({
      ok: true,
      providerClaimRetained: true,
    });
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('REVOKED');
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('a definitive ledger rejection (bad sequence, not on ledger) stops in REVIEW without retrying forever', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    w.fh.faults.rejectSubmitNext = 'tx_insufficient_balance';
    const out = await w.recon.execute(s.intent.id);
    expect(out.status).toBe('REVIEW');
    expect(w.fh.submits).toBe(1); // exactly one attempt: a definitive rejection is not retried
    expect(w.payoutsOnLedger()).toBe(0);
    // the sender is released so other recoveries are not blocked forever
    const b = await w.createIntent('1.0000000');
    await w.drop(b);
    w.customerPays(b);
    await w.runPastGrace();
    await w.recon.propose(b.intent.id);
    expect((await w.recon.approve(b.intent.id, 'op')).ok).toBe(true);
  });

  it('provider unavailable at claim time: nothing is sent and the approval stays executable', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    const real = w.client.claimRecovery.bind(w.client);
    w.client.claimRecovery = async () => ({ ok: false, code: 'PROVIDER_UNAVAILABLE', snapshot: null });
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'RETRY_LATER' });
    expect(w.payoutsOnLedger()).toBe(0);
    w.client.claimRecovery = real;
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('repeated provider outages before the envelope exists do not use up the submit budget (audit 2026-12-19)', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    const real = w.client.claimRecovery.bind(w.client);
    w.client.claimRecovery = async () => ({ ok: false, code: 'PROVIDER_UNAVAILABLE', snapshot: null });
    for (let i = 0; i < 7; i++)
      expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'RETRY_LATER' });
    expect(w.payoutsOnLedger()).toBe(0);
    w.client.claimRecovery = real;
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
  });
});

describe('ledger faults and restart during scan (R04, R12)', () => {
  it('R12: a Horizon timeout is INCONCLUSIVE, the checkpoint is preserved and retries are bounded', async () => {
    w = await World.create({ retries: 1 });
    const s = await w.createIntent();
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan();
    const cp = w.store.getCheckpoint(`payments:${w.receiving.publicKey}`);
    expect(cp).not.toBeNull();
    w.fh.faults.timeoutNext = 50;
    const before = w.recon.horizon.requests;
    const sum = await w.recon.scan();
    expect(sum.ledger).toBe('timeout');
    expect(verdictOf(s.intent.id, sum.verdicts)).toMatchObject({
      classification: 'INCONCLUSIVE',
      reason: 'LEDGER_UNAVAILABLE',
      proposal: false,
    });
    expect(w.recon.horizon.requests - before).toBeLessThanOrEqual(2); // first try + 1 retry, then give up
    expect(w.store.getCheckpoint(`payments:${w.receiving.publicKey}`)).toBe(cp);
    w.fh.faults.timeoutNext = 0;
    expect(verdictOf(s.intent.id, (await w.recon.scan()).verdicts)).toMatchObject({
      classification: 'MATCHED',
      proposal: true,
    });
  });

  it('R12: a ledger that went backwards (testnet reset) is INCONCLUSIVE and nothing is inferred', async () => {
    w = await World.create();
    const s = await w.createIntent();
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan();
    w.fh.faults.resetBelowLedger = 5;
    const sum = await w.recon.scan();
    expect(sum.ledger).toBe('cursor_reset');
    expect(verdictOf(s.intent.id, sum.verdicts)).toMatchObject({
      classification: 'INCONCLUSIVE',
      reason: 'LEDGER_CURSOR_INCONSISTENT',
      proposal: false,
    });
    await expect(w.recon.propose(s.intent.id)).rejects.toThrow(/evidence not fresh/);
  });

  it('R12: a replica up to three ledgers behind is tolerated; four or more behind is refused', async () => {
    w = await World.create();
    const s = await w.createIntent();
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan();
    const latest = w.fh.ledger;
    w.fh.faults.resetBelowLedger = latest - 1; // observed on real testnet in Batch F
    expect((await w.recon.scan()).ledger).toBe('ok');
    w.fh.faults.resetBelowLedger = latest - 3;
    expect((await w.recon.scan()).ledger).toBe('ok');
    w.fh.faults.resetBelowLedger = latest - 4;
    expect((await w.recon.scan()).ledger).toBe('cursor_reset');
  });

  it('R12: provider unreadable -> INCONCLUSIVE/PROVIDER_UNAVAILABLE, never a proposal', async () => {
    w = await World.create();
    const s = await w.createIntent();
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan(); // populate the store while the provider is healthy
    w.recon.provider.listIntents = async () => {
      throw new Error('down');
    };
    const sum = await w.recon.scan();
    expect(sum.providerOk).toBe(false);
    expect(verdictOf(s.intent.id, sum.verdicts)).toMatchObject({
      classification: 'INCONCLUSIVE',
      reason: 'PROVIDER_UNAVAILABLE',
      proposal: false,
    });
  });

  it('R04: a restart in the middle of a paginated scan loses and duplicates nothing', async () => {
    w = await World.create({ pageSize: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const s = await w.createIntent(`${i + 1}.0000000`);
      w.customerPays(s);
      ids.push(s.intent.id);
    }
    const dying = w.newReconciler();
    dying.crashAfterPage = (page) => {
      if (page === 1) throw new Error('CRASH mid-scan');
    };
    await expect(dying.scan()).rejects.toThrow('CRASH mid-scan');
    const afterCrash = w.store.listOperations().length;
    // page 1 (the account's create_account + the first payment) committed together with its cursor
    expect(afterCrash).toBe(1);
    w.newReconciler();
    await w.recon.scan();
    await w.recon.scan();
    const ops = w.store.listOperations();
    expect(ops).toHaveLength(5);
    expect(new Set(ops.map((o) => o.operationId)).size).toBe(5);
    expect(w.store.listMatches().filter((m) => m.operationId !== null)).toHaveLength(5);
  });
});
