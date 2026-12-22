// Release-hardening finding A: the approval authorizes signing and the FIRST submission, and only inside its window.
// Reconciling or re-submitting an envelope whose earlier submission may have happened is not a new authorization and
// stays possible after the window, but only for that same immutable envelope.
import { afterEach, describe, expect, it } from 'vitest';
import type { CrashPoint } from '@shortpaid/runner';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

async function approved(amount = '2.5000000') {
  const s = await w.createIntent(amount);
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  await w.recon.propose(s.intent.id);
  expect((await w.recon.approve(s.intent.id, 'operator')).ok).toBe(true);
  return s;
}
const notAfterOf = (id: string) =>
  Date.parse((JSON.parse(w.store.getRecovery(id)!.immutablePayload!) as { notAfter: string }).notAfter);

describe('approval expiry between the window check and signing', () => {
  it('expires during the sender sequence lookup: nothing is signed or sent', async () => {
    w = await World.create();
    const s = await approved();
    const payoutAccountPath = `/accounts/${w.payout.publicKey}`;
    w.fh.onRequest = (method, path) => {
      if (method === 'GET' && path === payoutAccountPath) w.t = notAfterOf(s.intent.id) + 1000;
    };
    const out = await w.recon.execute(s.intent.id);
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(rec.signedEnvelopeXdr).toBeNull();
    expect(w.fh.submits).toBe(0);
    expect(w.payoutsOnLedger()).toBe(0);
    expect(out.status).toBe('REVIEW');
    expect(rec.lastError).toMatch(/^APPROVAL_EXPIRED/);
    // nothing was signed, so the operator may renew on fresh evidence
    w.fh.onRequest = null;
    expect((await w.recon.renewApproval(s.intent.id, 'operator')).ok).toBe(true);
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('is not signed when the remaining window is too short to submit in', async () => {
    w = await World.create();
    const s = await approved();
    w.t = notAfterOf(s.intent.id) - 5_000;
    const out = await w.recon.execute(s.intent.id);
    expect(out.status).toBe('REVIEW');
    expect(w.store.getRecovery(s.intent.id)!.signedEnvelopeXdr).toBeNull();
    expect(w.fh.submits).toBe(0);
  });
});

describe('the envelope cannot outlive its authorization', () => {
  it('the signed envelope is valid on the ledger no later than the approval window', async () => {
    w = await World.create({ validWindowSeconds: 3600 });
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(Date.parse(rec.validUntil!)).toBeLessThanOrEqual(notAfterOf(s.intent.id));
  });
});

describe('first submission after the approval expired', () => {
  async function signedThenCrashed(validWindowSeconds: number) {
    w = await World.create({ validWindowSeconds });
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    expect(w.store.getRecovery(s.intent.id)!.attempts).toBe(0);
    return s;
  }

  it('signed in time, crash before the first submission, resumed after expiry: the envelope is never submitted', async () => {
    const s = await signedThenCrashed(3600);
    w.t = notAfterOf(s.intent.id) + 60_000;
    w.newReconciler();
    const out = await w.recon.execute(s.intent.id);
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(w.fh.submits).toBe(0);
    expect(w.payoutsOnLedger()).toBe(0);
    expect(out.status).toBe('REVIEW');
    expect(rec.state).toBe('REVIEW');
    expect(rec.attempts).toBe(0);
    expect(rec.lastError).toMatch(/APPROVAL_EXPIRED_BEFORE_FIRST_SUBMISSION/);
    // resumeAll and a later execute do not submit it either
    await w.recon.resumeAll();
    await w.recon.execute(s.intent.id);
    expect(w.fh.submits).toBe(0);
    // a renewal cannot revive a signed envelope
    expect(await w.recon.renewApproval(s.intent.id, 'operator')).toMatchObject({ ok: false });
    // once the ledger is past the envelope's time bound it can be closed as unpaid
    w.t = Date.parse(rec.validUntil!) + 15_000; // the close needs the ledger 10 s past the bound
    const closed = await w.recon.resolveReview(s.intent.id, 'operator', 'expired before submission');
    expect(closed, JSON.stringify(closed)).toMatchObject({
      ok: true,
    });
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('expires during the ledger re-check immediately before the first submission: not submitted', async () => {
    w = await World.create({ validWindowSeconds: 3600 });
    const s = await approved();
    let armed = false;
    const paymentsPath = `/accounts/${w.payout.publicKey}/payments`;
    w.fh.onRequest = (method, path) => {
      if (armed && method === 'GET' && path === paymentsPath) w.t = notAfterOf(s.intent.id) + 1000;
    };
    w.newReconciler((p: CrashPoint) => {
      if (p === 'afterEnvelopeStored') armed = true;
    });
    const out = await w.recon.execute(s.intent.id);
    expect(w.fh.submits).toBe(0);
    expect(w.payoutsOnLedger()).toBe(0);
    expect(out.status).toBe('REVIEW');
    expect(w.store.getRecovery(s.intent.id)!.lastError).toMatch(/APPROVAL_EXPIRED_BEFORE_FIRST_SUBMISSION/);
  });

  it('a second worker picking the case up after expiry does not submit it', async () => {
    const s = await signedThenCrashed(3600);
    w.t = notAfterOf(s.intent.id) + 1000;
    const other = w.extraReconciler('worker-b');
    try {
      const out = await other.recon.execute(s.intent.id);
      expect(out.status).toBe('REVIEW');
    } finally {
      other.close();
    }
    expect(w.fh.submits).toBe(0);
  });

  it('within the window the same crash resumes normally and pays once', async () => {
    const s = await signedThenCrashed(600);
    w.newReconciler();
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
  });
});

describe('an earlier submission of unknown outcome is reconciled after the approval expired', () => {
  it('applied but the answer was lost: confirmed after expiry, nothing new built', async () => {
    w = await World.create();
    const s = await approved();
    w.fh.faults.loseSubmitResponseNext = 1;
    w.newReconciler((p) => {
      if (p === 'afterSubmitBeforeRecord') throw new Error('CRASH');
    });
    await expect(w.recon.execute(s.intent.id)).rejects.toThrow('CRASH');
    const hash = w.store.getRecovery(s.intent.id)!.outboundTxHash;
    expect(w.store.getRecovery(s.intent.id)!.attempts).toBe(1);
    w.t = notAfterOf(s.intent.id) + 60_000;
    w.newReconciler();
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.store.getRecovery(s.intent.id)!.outboundTxHash).toBe(hash);
    expect(w.payoutsOnLedger()).toBe(1);
    expect(w.fh.submits).toBe(1);
  });

  it('never applied and the envelope expired with the approval: REVIEW, no second envelope', async () => {
    w = await World.create();
    const s = await approved();
    w.fh.faults.timeoutSubmitNext = 2; // the client retries once: drop both, so nothing is applied
    w.newReconciler((p) => {
      if (p === 'afterSubmitBeforeRecord') throw new Error('CRASH');
    });
    await w.recon.execute(s.intent.id).catch(() => undefined);
    const before = w.store.getRecovery(s.intent.id)!;
    expect(w.payoutsOnLedger()).toBe(0);
    expect(before.attempts).toBe(1);
    w.t = Math.max(notAfterOf(s.intent.id), Date.parse(before.validUntil!)) + 60_000;
    w.newReconciler();
    const out = await w.recon.execute(s.intent.id);
    expect(out.status).toBe('REVIEW');
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(rec.outboundTxHash).toBe(before.outboundTxHash);
    expect(rec.signedEnvelopeXdr).toBe(before.signedEnvelopeXdr);
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('submitted once with unknown outcome inside the window: the SAME envelope may be re-sent after approval expiry while it is still valid', async () => {
    // The envelope's time bound never exceeds the approval window, so this can only happen with clock skew between
    // the runner and the ledger. The re-send is of the same immutable envelope; no new payout is ever built.
    w = await World.create();
    const s = await approved();
    w.fh.faults.timeoutSubmitNext = 2; // the client retries once: drop both, so nothing is applied
    w.newReconciler((p) => {
      if (p === 'afterSubmitBeforeRecord') throw new Error('CRASH');
    });
    await w.recon.execute(s.intent.id).catch(() => undefined);
    const before = w.store.getRecovery(s.intent.id)!;
    expect(w.payoutsOnLedger()).toBe(0);
    // runner clock jumps past the approval while the ledger clock has not reached the envelope's bound
    const ledgerClock = Date.parse(before.validUntil!) - 30_000;
    w.fh.clock = () => ledgerClock;
    w.t = notAfterOf(s.intent.id) + 1000;
    w.newReconciler();
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.store.getRecovery(s.intent.id)!.outboundTxHash).toBe(before.outboundTxHash);
    expect(w.payoutsOnLedger()).toBe(1);
  });
});
