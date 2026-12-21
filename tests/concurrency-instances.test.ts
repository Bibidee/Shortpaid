// Post-takeover review §5/§20: two Shortpaid deployments with independent databases acting on the same obligation at
// the same time (a second instance, or a restored copy started while the original still runs).
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderPort } from '@shortpaid/provider';
import { World } from './helpers/world.ts';

let w: World;
const closers: (() => void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) c();
  await w?.close();
});

async function prepared() {
  const s = await w.createIntent('2.0000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  return s;
}

describe('independent instances on the same obligation', () => {
  it('B passes its ledger check, A pays, then B claims and builds: B must not pay a second time', async () => {
    w = await World.create();
    const s = await prepared();
    // instance B pauses inside its provider claim until A has paid
    let releaseB!: () => void;
    const aPaid = new Promise<void>((r) => (releaseB = r));
    const real = w.client;
    const slowClaim: ProviderPort = {
      scope: real.scope,
      capabilities: real.capabilities,
      listIntents: () => real.listIntents(),
      getIntent: (id) => real.getIntent(id),
      claimRecovery: async (...a) => {
        await aPaid;
        return real.claimRecovery(...a);
      },
      completeRecovery: (...a) => real.completeRecovery(...a),
    };
    const b = w.independentInstance({ provider: slowClaim });
    closers.push(b.close);
    await b.recon.scan();
    await b.recon.propose(s.intent.id);
    expect((await b.recon.approve(s.intent.id, 'operator-b')).ok).toBe(true);
    await w.recon.propose(s.intent.id);
    expect((await w.recon.approve(s.intent.id, 'operator-a')).ok).toBe(true);

    const bRun = b.recon.execute(s.intent.id); // passes the ledger check, then waits in the claim
    await new Promise((r) => setTimeout(r, 50));
    const a = await w.recon.execute(s.intent.id);
    expect(a.status).toBe('CONFIRMED');
    releaseB();
    const bOut = await bRun;
    expect(w.payoutsOnLedger()).toBe(1);
    expect(bOut.status).not.toBe('CONFIRMED');
  });

  it('both instances racing from the start: exactly one payout', async () => {
    w = await World.create();
    const s = await prepared();
    const b = w.independentInstance();
    closers.push(b.close);
    await b.recon.scan();
    await b.recon.propose(s.intent.id);
    await b.recon.approve(s.intent.id, 'operator-b');
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator-a');
    const outs = await Promise.all([w.recon.execute(s.intent.id), b.recon.execute(s.intent.id)]);
    expect(w.payoutsOnLedger()).toBe(1);
    expect(outs.filter((o) => o.status === 'CONFIRMED').length).toBeLessThanOrEqual(1);
  });
});

describe('when the provider does not enforce claims', () => {
  it('the payout history is re-read before the first submission: the second instance stops in REVIEW', async () => {
    w = await World.create();
    const s = await prepared();
    let release!: () => void;
    const aPaid = new Promise<void>((r) => (release = r));
    const real = w.client;
    // a provider that accepts every claim (no compare-and-set): only the ledger can exclude a second payout
    const lax = (wait: boolean): ProviderPort => ({
      scope: real.scope,
      capabilities: real.capabilities,
      listIntents: () => real.listIntents(),
      getIntent: (id) => real.getIntent(id),
      claimRecovery: async (id, _v, claimKey) => {
        if (wait) await aPaid;
        const x = (await real.getIntent(id))!;
        return { ok: true, idempotent: false, snapshot: { ...x, claimKey } };
      },
      completeRecovery: async () => ({ ok: false, code: 'PROVIDER_UNAVAILABLE' }),
    });
    w.port = lax(false);
    w.newReconciler();
    const b = w.independentInstance({ provider: lax(true) });
    closers.push(b.close);
    await b.recon.scan();
    await b.recon.propose(s.intent.id);
    await b.recon.approve(s.intent.id, 'operator-b');
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator-a');
    const bRun = b.recon.execute(s.intent.id);
    await new Promise((r) => setTimeout(r, 50));
    expect((await w.recon.execute(s.intent.id)).status).toBe('CONFIRMED');
    release();
    const bOut = await bRun;
    expect(w.payoutsOnLedger()).toBe(1);
    expect(bOut.status).toBe('REVIEW');
    expect(b.store.getRecovery(s.intent.id)?.lastError).toMatch(/PRIOR_PAYOUT_ON_LEDGER/);
  });
});
