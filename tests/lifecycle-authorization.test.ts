// Post-takeover review §7: authorization across interruptions. An approval authorizes building and FIRST submitting a
// payout only inside its validity window; recovering an envelope that was already signed stays possible afterwards.
import { afterEach, describe, expect, it } from 'vitest';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

async function approved() {
  const s = await w.createIntent('2.5000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  await w.recon.propose(s.intent.id);
  const a = await w.recon.approve(s.intent.id, 'operator');
  expect(a.ok).toBe(true);
  return s;
}

describe('approval expiry after the provider claim', () => {
  it('claim succeeds, crash before the envelope is built, approval expires: nothing is built or sent', async () => {
    w = await World.create();
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterProviderClaim') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    expect(w.store.getRecovery(s.intent.id)?.providerClaimedAt).not.toBeNull();
    w.t += 16 * 60_000; // the 15-minute approval window has passed
    w.newReconciler();
    const out = await w.recon.execute(s.intent.id);
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(rec.signedEnvelopeXdr).toBeNull();
    expect(w.fh.submits).toBe(0);
    expect(w.payoutsOnLedger()).toBe(0);
    expect(out.status).toBe('REVIEW');
    expect(rec.state).toBe('REVIEW');
    expect(rec.lastError).toMatch(/APPROVAL_EXPIRED/);
  });
});

async function expiredAfterClaim() {
  const s = await approved();
  const dying = w.newReconciler((p) => {
    if (p === 'afterProviderClaim') throw new Error('CRASH');
  });
  await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
  w.t += 16 * 60_000;
  w.newReconciler();
  expect((await w.recon.execute(s.intent.id)).status).toBe('REVIEW');
  return s;
}

describe('renewing an approval that expired before anything was signed', () => {
  it('a renewal on fresh evidence authorizes exactly the approved payout, once', async () => {
    w = await World.create();
    const s = await expiredAfterClaim();
    const approvedPayload = w.store.getRecovery(s.intent.id)!.immutablePayload;
    const r = await w.recon.renewApproval(s.intent.id, 'operator-2');
    expect(r.ok).toBe(true);
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(rec.state).toBe('AUTHORIZED');
    expect(rec.immutablePayload).toBe(approvedPayload); // the payout itself is not re-decided
    expect(w.store.listAudit().some((e) => e.event === 'APPROVAL_RENEWED' && e.actor === 'operator-2')).toBe(
      true,
    );
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
    // a renewal is not a second authorization: nothing more can be renewed or run
    expect(await w.recon.renewApproval(s.intent.id, 'operator-2')).toMatchObject({ ok: false });
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('is refused when another payment for the obligation appeared, and nothing is signed', async () => {
    w = await World.create();
    const s = await expiredAfterClaim();
    w.customerPays(s);
    const r = await w.recon.renewApproval(s.intent.id, 'operator');
    expect(r).toMatchObject({ ok: false, denial: 'CONFLICTING_PAYMENT' });
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('REVIEW');
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('is refused when the payout account already shows a payout for this obligation (restored database)', async () => {
    w = await World.create();
    const s = await expiredAfterClaim();
    const p = JSON.parse(w.store.getRecovery(s.intent.id)!.immutablePayload!) as {
      from: string;
      to: string;
      memoText: string;
    };
    w.fh.addPayment({ from: p.from, to: p.to, amount: '2.5000000', memoType: 'text', memo: p.memoText });
    expect(await w.recon.renewApproval(s.intent.id, 'operator')).toMatchObject({
      ok: false,
      denial: 'PRIOR_PAYOUT_ON_LEDGER',
    });
  });

  it('is refused when the ledger cannot be read completely', async () => {
    w = await World.create();
    const s = await expiredAfterClaim();
    w.fh.faults.http503Next = 50;
    expect(await w.recon.renewApproval(s.intent.id, 'operator')).toMatchObject({ ok: false });
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('REVIEW');
  });

  it('the database refuses REVIEW -> AUTHORIZED once an envelope was ever signed', async () => {
    w = await World.create();
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    w.newReconciler();
    w.store.db.run("UPDATE recoveries SET state='SUBMISSION_PENDING' WHERE intent_id=?", s.intent.id);
    // force the case into REVIEW the way a lost submission would, then try to reopen it directly
    w.store.db.run("UPDATE recoveries SET state='REVIEW' WHERE intent_id=?", s.intent.id);
    expect(() =>
      w.store.db.run("UPDATE recoveries SET state='AUTHORIZED' WHERE intent_id=?", s.intent.id),
    ).toThrow(/never signed a payout/);
    expect(await w.recon.renewApproval(s.intent.id, 'operator')).toMatchObject({ denial: 'NOT_RENEWABLE' });
  });
});

describe('after expiry, an envelope that was already signed is still settled, never replaced', () => {
  it('signed and submitted before a crash: the resume after expiry confirms it, it does not stop it', async () => {
    w = await World.create();
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterSubmitBeforeRecord') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    w.t += 16 * 60_000;
    w.newReconciler();
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('signed but never submitted, then its own time bound passes: REVIEW, and no second envelope is built', async () => {
    w = await World.create();
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'beforeSubmit') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    const signed = w.store.getRecovery(s.intent.id)!.signedEnvelopeXdr;
    w.t += 16 * 60_000;
    w.newReconciler();
    const out = await w.recon.execute(s.intent.id);
    expect(out.status).toBe('REVIEW');
    expect(w.store.getRecovery(s.intent.id)!.signedEnvelopeXdr).toBe(signed);
    expect(w.payoutsOnLedger()).toBe(0);
    expect(await w.recon.renewApproval(s.intent.id, 'operator')).toMatchObject({ denial: 'NOT_RENEWABLE' });
  });
});
