// Post-takeover review §8: durable provider-acknowledgement processing after a payout is confirmed on the ledger.
// Retryable failures back off; definitive conflicts and invalid statements are dead-lettered for an operator; nothing
// marks the provider "completed" on the strength of a statement that does not check out.
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderPort } from '@shortpaid/provider';
import { attest, DOMAINS } from '@shortpaid/receipts';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

type Complete = ProviderPort['completeRecovery'];
function withComplete(f: (real: Complete) => Complete): void {
  const real = w.client;
  const port: ProviderPort = {
    scope: real.scope,
    capabilities: real.capabilities,
    listIntents: () => real.listIntents(),
    getIntent: (id) => real.getIntent(id),
    claimRecovery: (...a) => real.claimRecovery(...a),
    completeRecovery: f((...a) => real.completeRecovery(...a)),
  };
  w.port = port;
  w.newReconciler();
}

async function approved() {
  const s = await w.createIntent('2.0000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  await w.recon.propose(s.intent.id);
  await w.recon.approve(s.intent.id, 'operator');
  return s;
}

describe('provider acknowledgement processing', () => {
  it('a validly signed statement about a DIFFERENT payout does not mark the provider completed; it is dead-lettered', async () => {
    w = await World.create();
    withComplete((real) => async (id, key, hash) => {
      const r = await real(id, key, hash);
      if (!r.ok || !r.acknowledgement) return r;
      const forged = attest(
        DOMAINS.providerAcknowledgement,
        { ...r.acknowledgement.statement, payoutTxHash: 'b'.repeat(64) },
        w.providerSigner.secret,
      );
      return { ...r, acknowledgement: forged };
    });
    const s = await approved();
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'CONFIRMED', providerCompleted: false });
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(rec.providerCompletedAt).toBeNull();
    expect(w.recon.health().outcomes.acknowledgementDeadLetter).toBe(1);
    expect(w.store.acknowledgementStatus(s.intent.id)).toMatchObject({
      deadLetter: true,
      last: { outcome: 'invalid' },
    });
    expect(w.recon.receipt(s.intent.id)!.receipt.disposition).toBe('CHAIN_CONFIRMED_ACK_PENDING');
  });

  it('a definitive provider conflict is dead-lettered and not retried automatically', async () => {
    w = await World.create();
    let calls = 0;
    withComplete(() => async () => {
      calls++;
      return { ok: false, code: 'ALREADY_COMPLETED_WITH_OTHER_HASH' };
    });
    const s = await approved();
    await w.recon.execute(s.intent.id);
    w.t += 3_600_000;
    await w.recon.resumeAll();
    await w.recon.resumeAll();
    expect(calls).toBe(1);
    expect(w.store.acknowledgementStatus(s.intent.id)).toMatchObject({
      deadLetter: true,
      last: { outcome: 'conflict', code: 'ALREADY_COMPLETED_WITH_OTHER_HASH' },
    });
  });

  it('an unavailable provider is retried with backoff, then acknowledged', async () => {
    w = await World.create();
    let down = true;
    let calls = 0;
    withComplete((real) => async (...a) => {
      calls++;
      return down ? { ok: false, code: 'PROVIDER_UNAVAILABLE' } : real(...a);
    });
    const s = await approved();
    await w.recon.execute(s.intent.id);
    expect(calls).toBe(1);
    await w.recon.resumeAll(); // immediately: backing off
    expect(calls).toBe(1);
    w.t += 31_000;
    await w.recon.resumeAll();
    expect(calls).toBe(2);
    expect(w.store.acknowledgementStatus(s.intent.id)).toMatchObject({ deadLetter: false, attempts: 2 });
    down = false;
    w.t += 61_000;
    const out = await w.recon.resumeAll();
    expect(out[s.intent.id]).toMatchObject({ providerCompleted: true });
    expect(w.store.getRecovery(s.intent.id)?.providerAckAttestation).not.toBeNull();
  });

  it('an operator can retry a dead-lettered acknowledgement once the provider side is fixed', async () => {
    w = await World.create();
    let broken = true;
    withComplete(
      (real) =>
        async (...a) =>
          broken ? { ok: false, code: 'PROVIDER_STATE_CHANGED' } : real(...a),
    );
    const s = await approved();
    await w.recon.execute(s.intent.id);
    expect(w.store.acknowledgementStatus(s.intent.id).deadLetter).toBe(true);
    broken = false;
    const r = await w.recon.retryAcknowledgement(s.intent.id, 'operator');
    expect(r).toMatchObject({ providerCompleted: true });
    expect(w.store.listAudit().some((e) => e.event === 'ACK_RETRY_REQUESTED' && e.actor === 'operator')).toBe(
      true,
    );
    expect(w.recon.health().outcomes.acknowledgementDeadLetter).toBe(0);
  });
});
