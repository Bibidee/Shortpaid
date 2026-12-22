// Release finding D1: the provider claim lifecycle. A claim taken for a recovery that ended without a payout is not
// stranded forever: an operator can release it, but only when the ledger shows that nothing was paid and nothing signed
// can still apply. Never automatically, never on unreadable evidence, and only by the holder of the claim.
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '@shortpaid/store';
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

/** claimed, then the approval expired before anything was signed: REVIEW with the claim held, then closed */
async function closedWithClaimHeld() {
  const s = await approved();
  const dying = w.newReconciler((p) => {
    if (p === 'afterProviderClaim') throw new Error('CRASH');
  });
  await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
  w.t += 16 * 60_000;
  w.newReconciler();
  expect((await w.recon.execute(s.intent.id)).status).toBe('REVIEW');
  expect(await w.recon.resolveReview(s.intent.id, 'operator', 'handled by the provider')).toMatchObject({
    ok: true,
    providerClaimRetained: true,
  });
  return s;
}

describe('claim release', () => {
  it('releases a claim held by a recovery closed without payout; the provider handles the obligation again', async () => {
    w = await World.create();
    const s = await closedWithClaimHeld();
    expect((await w.client.getIntent(s.intent.id))?.providerState).toBe('pending_receiver');
    const r = await w.recon.releaseClaim(
      s.intent.id,
      'operator',
      'expired before signing; provider takes over',
    );
    expect(r).toEqual({ ok: true, mode: 'provider', idempotent: false });
    const p = await w.client.getIntent(s.intent.id);
    expect(p?.providerState).toBe('pending_sender');
    expect(p?.claimKey ?? null).toBeNull();
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(rec.providerClaimReleasedAt).not.toBeNull();
    expect(JSON.parse(rec.providerClaimRelease!)).toMatchObject({ mode: 'provider', actor: 'operator' });
    expect(w.store.listAudit(s.intent.id).some((e) => e.event === 'PROVIDER_CLAIM_RELEASED')).toBe(true);
    // released once: a second release is refused here, and the closed case stays closed
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'again')).toMatchObject({
      ok: false,
      denial: 'ALREADY_RELEASED',
    });
    expect(() =>
      w.store.db.run("UPDATE recoveries SET state='REVIEW' WHERE intent_id=?", s.intent.id),
    ).toThrow(/stays closed/);
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('a lost answer is retried idempotently: the provider says already released by this key', async () => {
    w = await World.create();
    const s = await closedWithClaimHeld();
    const key = Store.claimKeyOf(w.store.getRecovery(s.intent.id)!);
    // the provider released, but the answer never reached the runner
    expect(await w.client.releaseClaim(s.intent.id, key, 'first try, answer lost')).toMatchObject({
      ok: true,
    });
    expect(w.store.getRecovery(s.intent.id)!.providerClaimReleasedAt).toBeNull();
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'retry')).toEqual({
      ok: true,
      mode: 'provider',
      idempotent: true,
    });
    // a released key can never claim again
    expect(await w.client.claimRecovery(s.intent.id, 99, key)).toMatchObject({ ok: false });
  });

  it('only the holder can release: another key is refused by the provider', async () => {
    w = await World.create();
    const s = await closedWithClaimHeld();
    expect(await w.client.releaseClaim(s.intent.id, 'a'.repeat(64), 'not mine')).toMatchObject({
      ok: false,
      code: 'CLAIM_MISMATCH',
    });
    expect((await w.client.getIntent(s.intent.id))?.providerState).toBe('pending_receiver');
  });

  it('is refused while the recovery is open, before close-review, and for a claim never taken', async () => {
    w = await World.create();
    const s = await approved();
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'too early')).toMatchObject({
      ok: false,
      denial: 'NOT_CLOSED',
    });
    // closed before any claim: nothing to release
    w.store.db.run("UPDATE recoveries SET state='REVOKED' WHERE intent_id=?", s.intent.id);
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'nothing held')).toMatchObject({
      ok: false,
      denial: 'NO_CLAIM_HELD',
    });
  });

  it('is refused, and the claim kept, when a payout for the obligation is on the ledger', async () => {
    w = await World.create();
    const s = await closedWithClaimHeld();
    const payload = JSON.parse(w.store.getRecovery(s.intent.id)!.immutablePayload!) as {
      memoText: string;
    };
    // another deployment paid this obligation
    w.fh.addPayment({
      from: w.payout.publicKey,
      to: w.recipient.publicKey,
      amount: '2.5000000',
      memoType: 'text',
      memo: payload.memoText,
    });
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'paid elsewhere')).toMatchObject({
      ok: false,
      denial: 'PAYOUT_ON_LEDGER',
    });
    expect((await w.client.getIntent(s.intent.id))?.providerState).toBe('pending_receiver');
  });

  it('is refused while the payout history is unreadable, and while the ledger cannot be read', async () => {
    w = await World.create();
    const s = await closedWithClaimHeld();
    w.fh.faults.notFoundWhen = (m, p) => m === 'GET' && p === `/accounts/${w.payout.publicKey}/payments`;
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'release it')).toMatchObject({
      ok: false,
      denial: 'PAYOUT_HISTORY_UNREADABLE',
    });
    w.fh.faults.notFoundWhen = null;
    w.fh.faults.http503Next = 50;
    expect((await w.recon.releaseClaim(s.intent.id, 'operator', 'release it')).ok).toBe(false);
    w.fh.faults.http503Next = 0;
    expect((await w.client.getIntent(s.intent.id))?.providerState).toBe('pending_receiver');
  });

  it('a signed, never-submitted envelope: closing and releasing both wait until the ledger is past its time bound', async () => {
    w = await World.create({ validWindowSeconds: 600 });
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    const rec = w.store.getRecovery(s.intent.id)!;
    // the approval ends; the envelope is held (release finding A)
    w.t += 16 * 60_000;
    w.newReconciler();
    expect((await w.recon.execute(s.intent.id)).status).toBe('REVIEW');
    w.t = Date.parse(rec.validUntil!) + 15_000;
    expect(await w.recon.resolveReview(s.intent.id, 'operator', 'expired unsubmitted')).toMatchObject({
      ok: true,
    });
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'dead envelope')).toMatchObject({ ok: true });
    expect(w.fh.submits).toBe(0);
  });

  it('defense in depth: the release itself refuses while a stored envelope could still apply', async () => {
    w = await World.create({ validWindowSeconds: 600 });
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    // a database that lost its transition rules (an older schema, an edited file) closed it with a live envelope
    w.store.db.exec('DROP TRIGGER recoveries_state_guard');
    w.store.db.run("UPDATE recoveries SET state='REVOKED' WHERE intent_id=?", s.intent.id);
    w.newReconciler();
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'too early')).toMatchObject({
      ok: false,
      denial: 'ENVELOPE_STILL_VALID',
    });
    expect((await w.client.getIntent(s.intent.id))?.providerState).toBe('pending_receiver');
  });

  it('a provider that cannot release keeps the claim; the operator records a manual release after the same checks', async () => {
    w = await World.create();
    const s = await closedWithClaimHeld();
    // the same fixture, seen through a port that does not declare release
    const { releaseClaim: _omit, ...rest } = Object.getOwnPropertyDescriptors(
      Object.getPrototypeOf(w.client),
    );
    void _omit;
    const noRelease = Object.create(Object.getPrototypeOf(Object.getPrototypeOf(w.client)), rest);
    Object.assign(noRelease, w.client, {
      capabilities: w.client.capabilities.filter((c) => c !== 'resolve.release'),
    });
    w.port = noRelease;
    w.newReconciler();
    expect(await w.recon.releaseClaim(s.intent.id, 'operator', 'release it')).toMatchObject({
      ok: false,
      denial: 'MANUAL_RELEASE_REQUIRED',
    });
    expect(
      await w.recon.releaseClaim(s.intent.id, 'operator', 'released at the provider by ticket 42', {
        manual: true,
      }),
    ).toEqual({ ok: true, mode: 'manual', idempotent: false });
    expect(JSON.parse(w.store.getRecovery(s.intent.id)!.providerClaimRelease!)).toMatchObject({
      mode: 'manual',
    });
  });

  it('two operators releasing at once: exactly one release is recorded', async () => {
    w = await World.create();
    const s = await closedWithClaimHeld();
    const other = w.extraReconciler('worker-b');
    try {
      const [a, b] = await Promise.all([
        w.recon.releaseClaim(s.intent.id, 'op-a', 'operator A releases'),
        other.recon.releaseClaim(s.intent.id, 'op-b', 'operator B releases'),
      ]);
      expect([a.ok, b.ok].filter(Boolean).length, JSON.stringify([a, b])).toBeGreaterThanOrEqual(1);
      expect(
        w.store.listAudit(s.intent.id).filter((e) => e.event === 'PROVIDER_CLAIM_RELEASED'),
      ).toHaveLength(1);
    } finally {
      other.close();
    }
  });

  it('nothing is released automatically: expiry, closing and resuming leave the claim held', async () => {
    w = await World.create();
    const s = await closedWithClaimHeld();
    await w.recon.resumeAll();
    await w.recon.scan();
    w.t += 24 * 3_600_000;
    await w.recon.resumeAll();
    expect((await w.client.getIntent(s.intent.id))?.providerState).toBe('pending_receiver');
    expect(w.store.getRecovery(s.intent.id)!.providerClaimReleasedAt).toBeNull();
  });
});
