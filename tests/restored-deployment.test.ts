// Release finding E: a restored database running beside the original. A restore starts a new deployment epoch; an
// approval inherited from before it never starts a payout by itself. Only an explicit takeover (the operator confirms
// the original is stopped) can authorize it again, and the takeover claims under a fresh key, so the provider's
// compare-and-set lets at most one of the two deployments hold the claim. Signed envelopes are only reconciled.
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
  expect((await w.recon.approve(s.intent.id, 'operator')).ok).toBe(true);
  return s;
}

describe('restored deployment ownership', () => {
  it('reproduction: an inherited approval in a restored copy does not pay by itself (fails closed to REVIEW)', async () => {
    w = await World.create();
    const s = await approved();
    const r = w.restoredInstance();
    try {
      expect(r.store.deploymentEpoch()).toBe(1);
      expect(r.store.getRecovery(s.intent.id)!.ownerEpoch).toBe(0);
      const out = await r.recon.execute(s.intent.id);
      expect(out.status).toBe('REVIEW');
      expect(r.store.getRecovery(s.intent.id)!.lastError).toMatch(/INHERITED_FROM_BACKUP/);
      expect(r.recon.health().deployment).toEqual({ epoch: 1, inheritedOpen: 1 });
      // the original, still running, pays once
      expect((await w.recon.execute(s.intent.id)).status).toBe('CONFIRMED');
    } finally {
      r.close();
    }
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('takeover needs --original-stopped; if the original still claims first, the provider refuses the takeover', async () => {
    w = await World.create();
    const s = await approved();
    const r = w.restoredInstance();
    try {
      expect((await r.recon.execute(s.intent.id)).status).toBe('REVIEW');
      expect(await r.recon.renewApproval(s.intent.id, 'operator')).toMatchObject({
        ok: false,
        denial: 'TAKEOVER_REQUIRED',
      });
      // the operator was wrong: the original is still running and claims under the inherited key
      const orig = w.newReconciler((p) => {
        if (p === 'afterProviderClaim') throw new Error('PAUSE');
      });
      await expect(orig.execute(s.intent.id)).rejects.toThrow('PAUSE');
      const t = await r.recon.renewApproval(s.intent.id, 'operator', { originalStopped: true });
      expect(t).toMatchObject({ ok: false, denial: 'PROVIDER_CLAIM_NOT_CONFIRMED' });
      // the takeover moved the recovery to the restored epoch with its own key; it can never claim the original's
      const rec = r.store.getRecovery(s.intent.id)!;
      expect(rec.ownerEpoch).toBe(1);
      expect(rec.takeoverClaimKey).toMatch(/^[0-9a-f]{64}$/);
      expect((await r.recon.execute(s.intent.id)).status).toBe('REVIEW');
      expect(w.fh.submits).toBe(0);
      // the original finishes its payout
      w.newReconciler();
      w.t += 61_000;
      expect((await w.recon.execute(s.intent.id)).status).toBe('CONFIRMED');
    } finally {
      r.close();
    }
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('a real takeover (original stopped) pays once; an original started again later is refused by the provider', async () => {
    w = await World.create();
    const s = await approved();
    const r = w.restoredInstance();
    try {
      expect((await r.recon.execute(s.intent.id)).status).toBe('REVIEW');
      expect(await r.recon.renewApproval(s.intent.id, 'operator', { originalStopped: true })).toMatchObject({
        ok: true,
      });
      const paid = await r.recon.execute(s.intent.id);
      expect(
        paid.status,
        JSON.stringify(paid) + JSON.stringify(r.store.listAudit(s.intent.id).slice(-4)),
      ).toBe('CONFIRMED');
      expect(r.store.listAudit(s.intent.id).some((e) => e.event === 'DEPLOYMENT_TAKEOVER')).toBe(true);
    } finally {
      r.close();
    }
    // the stopped original comes back with its stale approval
    const late = await w.recon.execute(s.intent.id);
    expect(['REFUSED', 'REVIEW']).toContain(late.status);
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('a claim taken before the backup cannot be taken over; it can only be closed and released (original stopped)', async () => {
    w = await World.create();
    const s = await approved();
    const orig = w.newReconciler((p) => {
      if (p === 'afterProviderClaim') throw new Error('CRASH');
    });
    await expect(orig.execute(s.intent.id)).rejects.toThrow('CRASH');
    const r = w.restoredInstance();
    try {
      expect((await r.recon.execute(s.intent.id)).status).toBe('REVIEW');
      expect(await r.recon.renewApproval(s.intent.id, 'operator', { originalStopped: true })).toMatchObject({
        ok: false,
        denial: 'INHERITED_CLAIM',
      });
      expect(
        await r.recon.resolveReview(s.intent.id, 'operator', 'restored; provider handles it'),
      ).toMatchObject({
        ok: true,
      });
      expect(await r.recon.releaseClaim(s.intent.id, 'operator', 'restored copy')).toMatchObject({
        ok: false,
        denial: 'INHERITED_CLAIM',
      });
      expect(
        await r.recon.releaseClaim(s.intent.id, 'operator', 'original stopped; release', {
          inheritedAcknowledged: true,
        }),
      ).toMatchObject({ ok: true, mode: 'provider' });
    } finally {
      r.close();
    }
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('an envelope signed before the backup is only reconciled: original and restored copy confirm the same payout', async () => {
    w = await World.create();
    const s = await approved();
    const orig = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(orig.execute(s.intent.id)).rejects.toThrow('CRASH');
    const signed = w.store.getRecovery(s.intent.id)!.signedEnvelopeHash;
    const r = w.restoredInstance();
    try {
      expect((await r.recon.execute(s.intent.id)).status).toBe('CONFIRMED');
      expect(r.store.getRecovery(s.intent.id)!.signedEnvelopeHash).toBe(signed);
    } finally {
      r.close();
    }
    w.newReconciler();
    w.t += 61_000;
    expect((await w.recon.execute(s.intent.id)).status).toBe('CONFIRMED');
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('new approvals in the restored deployment belong to its epoch; ownership only moves forward', async () => {
    w = await World.create();
    const r = w.restoredInstance();
    try {
      const s = await w.createIntent('1.0000000');
      await w.drop(s);
      w.customerPays(s);
      await w.runPastGrace();
      await r.recon.scan();
      await r.recon.propose(s.intent.id);
      expect((await r.recon.approve(s.intent.id, 'operator')).ok).toBe(true);
      expect(r.store.getRecovery(s.intent.id)!.ownerEpoch).toBe(1);
      expect(() =>
        r.store.db.run('UPDATE recoveries SET owner_epoch = 0 WHERE intent_id = ?', s.intent.id),
      ).toThrow(/ownership only moves forward/);
      expect(() => r.store.db.run('DELETE FROM deployment_epochs')).toThrow(/append-only/);
      expect((await r.recon.execute(s.intent.id)).status).toBe('CONFIRMED');
    } finally {
      r.close();
    }
  });
});
