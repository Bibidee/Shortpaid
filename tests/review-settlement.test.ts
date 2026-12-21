// Post-takeover review §8: a case stopped in REVIEW whose signed envelope later settles must reach its true outcome:
// confirmed, acknowledged by the provider, and never left looking unresolved (or closable as "no payout").
import { afterEach, describe, expect, it } from 'vitest';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

/** a recovery in REVIEW holding a signed envelope that was never seen on the ledger */
async function reviewWithEnvelope() {
  const s = await w.createIntent('2.0000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  await w.recon.propose(s.intent.id);
  await w.recon.approve(s.intent.id, 'operator');
  // every submission is lost and every lookup fails until attempts run out: REVIEW, outcome unknown
  w.fh.faults.timeoutSubmitNext = 100;
  for (let i = 0; i < 6 && w.store.getRecovery(s.intent.id)!.state !== 'REVIEW'; i++)
    await w.recon.execute(s.intent.id);
  w.fh.faults.timeoutSubmitNext = 0;
  const rec = w.store.getRecovery(s.intent.id)!;
  return { s, rec };
}

describe('REVIEW cases whose envelope settles later', () => {
  it('the settled payout is confirmed and acknowledged, not left in REVIEW', async () => {
    w = await World.create();
    const { s, rec } = await reviewWithEnvelope();
    expect(rec.state).toBe('REVIEW');
    expect(rec.signedEnvelopeXdr).not.toBeNull();
    expect(w.payoutsOnLedger()).toBe(0);
    // the envelope reaches the ledger after all (delayed propagation or a rebroadcast)
    const res = await fetch(`${w.fh.url}/transactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ tx: rec.signedEnvelopeXdr! }).toString(),
    });
    expect(res.status).toBe(200);
    expect(w.payoutsOnLedger()).toBe(1);

    const out = await w.recon.resumeAll();
    expect(out[s.intent.id]).toMatchObject({ status: 'CONFIRMED', providerCompleted: true });
    const after = w.store.getRecovery(s.intent.id)!;
    expect(after.state).toBe('FINAL_CONFIRMED');
    expect(after.providerCompletedAt).not.toBeNull();
    expect(w.store.listAudit().some((e) => e.event === 'REVIEW_SETTLED_ON_LEDGER')).toBe(true);
    expect(w.recon.receipt(s.intent.id)!.receipt.disposition).toBe('RESOLVED');
    expect(w.payoutsOnLedger()).toBe(1);
  });

  it('a REVIEW case whose envelope never applied stays in REVIEW and builds nothing new', async () => {
    w = await World.create();
    const { s, rec } = await reviewWithEnvelope();
    const out = await w.recon.resumeAll();
    expect(out[s.intent.id]?.status ?? 'REVIEW').toBe('REVIEW');
    const after = w.store.getRecovery(s.intent.id)!;
    expect(after.state).toBe('REVIEW');
    expect(after.signedEnvelopeXdr).toBe(rec.signedEnvelopeXdr);
    expect(w.payoutsOnLedger()).toBe(0);
  });
});
