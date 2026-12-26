// Reproductions of the takeover review hypotheses (2026-12-21). Each test states the CORRECT behaviour; a test that
// fails against a revision is the reproduction of the defect at that revision (see docs/takeover/defects.md).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderPort } from '@shortpaid/provider';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

describe('H1 ledger coverage', () => {
  it('a scan that stops at its page budget is not reported as complete, and nothing is proposed from it', async () => {
    // page size 2, budget 1 page: the intent's payment is on page 1, a duplicate with the same memo is on page 3
    w = await World.create({ pageSize: 2, maxPagesPerScan: 1 });
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    const other1 = await w.createIntent('1.0000000');
    const other2 = await w.createIntent('1.1000000');
    w.customerPays(s); // page 1
    w.customerPays(other1); // page 1
    w.customerPays(other2); // page 2
    w.customerPays(s); // page 2: second, identical payment for the same intent -> must be AMBIGUOUS
    await w.runPastGrace();
    const sum = await w.recon.scan();
    const v = sum.verdicts.find((x) => x.intentId === s.intent.id)!;
    expect(sum.ledger).not.toBe('ok');
    expect(v.proposal).toBe(false);
    expect(v).toMatchObject({ classification: 'INCONCLUSIVE', reason: 'LEDGER_COVERAGE_INCOMPLETE' });
    expect(w.store.latestCoverage(`payments:${w.receiving.publicKey}`)?.complete).toBe(false);
    // later scans finish the feed: the second payment is found and the intent is refused as ambiguous
    let last = sum;
    for (let i = 0; i < 5 && last.ledger !== 'ok'; i++) last = await w.recon.scan();
    expect(last.ledger).toBe('ok');
    expect(last.verdicts.find((x) => x.intentId === s.intent.id)).toMatchObject({
      classification: 'REVIEW',
      reason: 'AMBIGUOUS_ONE_TO_MANY',
      proposal: false,
    });
    await expect(w.recon.propose(s.intent.id)).rejects.toThrow(/AMBIGUOUS_ONE_TO_MANY/);
  });
});

describe('H2 provider acknowledgement after FINAL_CONFIRMED', () => {
  it('a crash after ledger confirmation: the restarted runner persists the provider acknowledgement once', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    const id = s.intent.id;
    await w.recon.propose(id);
    await w.recon.approve(id, 'operator');
    const dying = w.newReconciler((p) => {
      if (p === 'afterConfirmedBeforeProviderComplete') throw new Error('CRASH');
    });
    await expect(dying.execute(id)).rejects.toThrow('CRASH');
    expect(w.store.getRecovery(id)?.state).toBe('FINAL_CONFIRMED');
    w.t += 61_000;
    w.newReconciler();
    const out = await w.recon.execute(id);
    expect(out).toMatchObject({ status: 'CONFIRMED', providerCompleted: true });
    expect(w.store.getRecovery(id)?.providerCompletedAt).not.toBeNull();
    // a further resume has nothing left to do
    expect(await w.recon.resumeAll()).toEqual({});
    expect(w.payoutsOnLedger()).toBe(1);
  });
});

describe('H3 provider listing completeness', () => {
  async function setup(getIntentWorks: boolean) {
    w = await World.create();
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    const healthy = await w.createIntent('1.0000000');
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan(); // s is observed pending_sender here
    const real = w.client;
    // the provider's listing endpoint now truncates and omits s
    const truncated: ProviderPort = {
      scope: real.scope,
      capabilities: real.capabilities,
      listIntents: async () => (await real.listIntents()).filter((x) => x.intent.id === healthy.intent.id),
      getIntent: async (id) => {
        if (!getIntentWorks) throw new Error('record endpoint unavailable');
        return real.getIntent(id);
      },
      claimRecovery: (...a) => real.claimRecovery(...a),
      completeRecovery: (...a) => real.completeRecovery(...a),
    };
    (w.recon as unknown as { provider: ProviderPort }).provider = truncated;
    w.t += 600_000; // the stored observation of s is now 10 minutes old
    return { id: s.intent.id, sum: await w.recon.scan() };
  }

  it('an intent omitted from a successful listing and not re-readable is PROVIDER_UNAVAILABLE, never proposed', async () => {
    const { id, sum } = await setup(false);
    expect(sum.verdicts.find((x) => x.intentId === id)).toMatchObject({
      classification: 'INCONCLUSIVE',
      reason: 'PROVIDER_UNAVAILABLE',
      proposal: false,
    });
    await expect(w.recon.propose(id)).rejects.toThrow();
    expect(w.store.listAudit().map((e) => e.event)).toContain('PROVIDER_LISTING_INCOMPLETE');
  });

  it('an omitted intent that the provider confirms individually is current evidence again', async () => {
    const { id, sum } = await setup(true);
    expect(sum.verdicts.find((x) => x.intentId === id)).toMatchObject({
      classification: 'MATCHED',
      proposal: true,
    });
  });
});

describe('H7 per-provider detection policy in the runner', () => {
  it('a runner configured with an uncalibrated policy observes but refuses to propose or approve', async () => {
    w = await World.create();
    w.config.policy = {
      schema: 'shortpaid.detection-policy/1',
      name: 'uncalibrated',
      providerScope: 'fixture',
      network: 'testnet',
      graceMs: 30_000,
      calibration: null,
    };
    w.newReconciler();
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    const sum = await w.recon.scan();
    expect(sum.verdicts.find((x) => x.intentId === s.intent.id)).toMatchObject({ classification: 'MATCHED' });
    await expect(w.recon.propose(s.intent.id)).rejects.toThrow(/POLICY_UNCALIBRATED/);
  });

  it('the proposal records the complete policy and its digest', async () => {
    w = await World.create();
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    const { recovery } = await w.recon.propose(s.intent.id);
    const p = JSON.parse(recovery.proposalPayload);
    expect(p.policy.name).toBe('fixture-controlled');
    expect(p.policyDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(p.policyVersion).toBe(`fixture-controlled#${p.policyDigest.slice(0, 16)}`);
  });
});

describe('H4 evidence revalidated between approval and every external effect', () => {
  async function approved(amount = '3.0000000') {
    const s = await w.createIntent(amount);
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    expect((await w.recon.approve(s.intent.id, 'operator')).ok).toBe(true);
    return s;
  }

  it('a second payment for the intent appearing after approval revokes it before the provider claim', async () => {
    w = await World.create();
    const s = await approved();
    w.customerPays(s); // duplicate arrives after approval
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'REFUSED' });
    expect(w.store.getRecovery(s.intent.id)).toMatchObject({ state: 'REVOKED', providerClaimedAt: null });
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('a second payment appearing after the claim stops the FIRST submission (REVIEW, envelope never sent)', async () => {
    w = await World.create();
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    w.customerPays(s); // duplicate lands while the runner is down
    w.t += 61_000;
    w.newReconciler();
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'REVIEW' });
    expect(w.store.getRecovery(s.intent.id)?.lastError).toMatch(/CONFLICTING_PAYMENT/);
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('an approval not used within its validity window is revoked, not executed', async () => {
    w = await World.create();
    const s = await approved();
    w.t += 16 * 60_000;
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'REFUSED' });
    expect(w.store.getRecovery(s.intent.id)?.lastError).toMatch(/validity window/);
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('a stored envelope altered in the database is refused before submission', async () => {
    w = await World.create();
    const s = await approved();
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    // an attacker with write access drops the immutability trigger and swaps the envelope for a different payout
    const rec = w.store.getRecovery(s.intent.id)!;
    const { buildPayout } = await import('@shortpaid/stellar');
    const forged = buildPayout({
      secret: w.payout.secret,
      destination: w.customer.publicKey,
      amountStroops: 30_000_000n,
      memoText: JSON.parse(rec.immutablePayload!).memoText,
      currentSequence: '1',
      validForSeconds: 600,
      nowSeconds: Math.floor(w.t / 1000),
    });
    w.store.db.exec('DROP TRIGGER recoveries_immutable');
    w.store.db.run('UPDATE recoveries SET signed_envelope_xdr=? WHERE intent_id=?', forged.xdr, s.intent.id);
    w.t += 61_000;
    w.newReconciler();
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'REVIEW' });
    expect(w.store.getRecovery(s.intent.id)?.lastError).toMatch(/ENVELOPE_MISMATCH/);
    expect(w.payoutsOnLedger()).toBe(0);
    expect(w.fh.records.some((r) => r.to === w.customer.publicKey && r.from === w.payout.publicKey)).toBe(
      false,
    );
  });
});

describe('H5 duplicate protection that survives losing the database', () => {
  it('a fresh database with an amnesiac provider still refuses to pay an obligation already paid on the ledger', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);

    // total loss of local state, and a provider restored from a backup that forgot the claim
    w.dbPath = w.dbPath + '.restored';
    const real = w.client;
    const pending = async (id: string) => {
      const x = (await real.getIntent(id))!;
      return { ...x, providerState: 'pending_sender', claimKey: null };
    };
    const amnesiac: ProviderPort = {
      scope: real.scope,
      capabilities: real.capabilities,
      listIntents: async () => Promise.all((await real.listIntents()).map((x) => pending(x.intent.id))),
      getIntent: pending,
      claimRecovery: async (id) => ({ ok: true, idempotent: false, snapshot: await pending(id) }),
      completeRecovery: (...a) => real.completeRecovery(...a),
    };
    w.newReconciler();
    (w.recon as unknown as { provider: ProviderPort }).provider = amnesiac;
    await w.recon.scan();
    // the first layer already refuses: the customer has received this amount since their own payment
    await expect(w.recon.propose(s.intent.id)).rejects.toThrow(/CUSTOMER_ALREADY_PAID/);
    // and if the proposal had been recorded just before that payout was visible, the payout-memo guard still stops it
    vi.spyOn(w.recon, 'customerAlreadyPaid').mockResolvedValueOnce({ status: 'none' });
    await w.recon.propose(s.intent.id);
    expect((await w.recon.approve(s.intent.id, 'operator')).ok).toBe(true);
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'REFUSED' });
    expect(w.store.getRecovery(s.intent.id)?.lastError).toMatch(/PRIOR_PAYOUT_ON_LEDGER/);
    expect(w.payoutsOnLedger()).toBe(1);
  });
});

describe('H6 closing a review never strands a live envelope', () => {
  it('an operator cannot close a REVIEW recovery while its stored envelope is still valid', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    const dying = w.newReconciler((p) => {
      if (p === 'afterEnvelopeStored') throw new Error('CRASH');
    });
    await expect(dying.execute(s.intent.id)).rejects.toThrow('CRASH');
    w.customerPays(s); // conflicting payment: the next run stops in REVIEW with a still-valid envelope
    w.t += 61_000;
    w.newReconciler();
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'REVIEW' });
    expect(await w.recon.resolveReview(s.intent.id, 'operator', 'x')).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/ENVELOPE_STILL_VALID/),
    });
    w.t += 700_000; // past the 600 s validity window
    expect(await w.recon.resolveReview(s.intent.id, 'operator', 'refunded at provider')).toMatchObject({
      ok: true,
      providerClaimRetained: true,
    });
    expect(w.payoutsOnLedger()).toBe(0);
  });
});
