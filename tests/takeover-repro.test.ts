// Reproductions of the takeover review hypotheses (2026-12-21). Each test states the CORRECT behaviour; a test that
// fails against a revision is the reproduction of the defect at that revision (see docs/takeover/defects.md).
import { afterEach, describe, expect, it } from 'vitest';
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
