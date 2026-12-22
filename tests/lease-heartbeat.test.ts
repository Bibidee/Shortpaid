// Release finding D2: the execution lease under real expiry. A live worker keeps its lease through slow steps with a
// heartbeat; a worker that stops (paused, killed) loses it; whoever claims next bumps the fence, and every later write
// or external step of the stale worker is refused. Exactly one payout in every interleaving.
import { afterEach, describe, expect, it } from 'vitest';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function approved() {
  const s = await w.createIntent('2.5000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  await w.recon.propose(s.intent.id);
  expect((await w.recon.approve(s.intent.id, 'operator')).ok).toBe(true);
  return s;
}

describe('execution lease: renewal, heartbeat and fencing', () => {
  it('renewal is a compare-and-set on the fence and the holder', async () => {
    w = await World.create();
    const s = await approved();
    const id = s.intent.id;
    const fa = w.store.claimExecution(id, 'a', 60_000)!;
    expect(w.store.renewExecution(id, 'a', fa, 60_000)).toBe(true);
    expect(w.store.renewExecution(id, 'b', fa, 60_000)).toBe(false);
    expect(w.store.renewExecution(id, 'a', fa - 1, 60_000)).toBe(false);
    // the lease runs out; renewal still works while nobody else claimed (the fence proves no one acted)
    w.t += 61_000;
    expect(w.store.renewExecution(id, 'a', fa, 60_000)).toBe(true);
    w.t += 61_000;
    const fb = w.store.claimExecution(id, 'b', 60_000)!;
    expect(fb).toBeGreaterThan(fa);
    expect(w.store.renewExecution(id, 'a', fa, 60_000)).toBe(false);
    w.store.releaseExecution(id, fb);
  });

  it('a live worker keeps its lease through a submission slower than the lease; a second worker is BUSY', async () => {
    w = await World.create();
    const s = await approved();
    w.newReconciler(undefined, 'worker-a');
    // worker A with the default 60 s lease and a fast heartbeat (real time), on a fake clock
    const a = w.extraReconciler('worker-a', { leaseMs: 60_000, heartbeatMs: 10 });
    const b = w.extraReconciler('worker-b');
    let bResult: unknown = null;
    let first = true;
    w.fh.onRequest = async (method, path) => {
      if (method !== 'POST' || path !== '/transactions' || !first) return;
      first = false;
      // the submission takes 3 lease lengths; A's heartbeat renews meanwhile
      for (let i = 0; i < 3; i++) {
        w.t += 61_000;
        await sleep(40);
      }
      bResult = await b.recon.execute(s.intent.id);
    };
    try {
      expect((await a.recon.execute(s.intent.id)).status).toBe('CONFIRMED');
      expect(bResult).toEqual({ status: 'BUSY' });
    } finally {
      a.close();
      b.close();
    }
    expect(w.payoutsOnLedger()).toBe(1);
    expect(w.fh.submits).toBe(1);
  });

  it('a paused worker (no heartbeat) loses the lease; the next worker takes over and the stale one is refused', async () => {
    w = await World.create();
    const s = await approved();
    const a = w.extraReconciler('worker-a', { heartbeatMs: 0 });
    const b = w.extraReconciler('worker-b');
    let bResult: unknown = null;
    let first = true;
    w.fh.onRequest = async (method, path) => {
      if (method !== 'POST' || path !== '/transactions' || !first) return;
      first = false;
      // A is paused in the middle of its submission for longer than the lease
      w.t += 61_000;
      bResult = await b.recon.execute(s.intent.id);
    };
    try {
      expect(await a.recon.execute(s.intent.id)).toEqual({ status: 'STALE_WORKER' });
      expect(bResult).toMatchObject({ status: 'CONFIRMED' });
    } finally {
      a.close();
      b.close();
    }
    // the stale worker's late request was the same stored envelope: one payout
    expect(w.payoutsOnLedger()).toBe(1);
    expect(w.store.getRecovery(s.intent.id)!.state).toBe('FINAL_CONFIRMED');
  });

  it('a worker that lost its lease before signing never signs or stores an envelope', async () => {
    w = await World.create();
    const s = await approved();
    const id = s.intent.id;
    const a = w.extraReconciler('worker-a', { heartbeatMs: 0 });
    let first = true;
    w.fh.onRequest = (method, path) => {
      // A loads its sequence number; meanwhile its lease runs out and another worker claims (and stops)
      if (
        method !== 'GET' ||
        !path.startsWith(`/accounts/${w.payout.publicKey}`) ||
        path.includes('/') === false
      )
        return;
      if (path !== `/accounts/${w.payout.publicKey}` || !first) return;
      first = false;
      w.t += 61_000;
      const fb = w.store.claimExecution(id, 'worker-b', 60_000);
      expect(fb).not.toBeNull();
    };
    try {
      expect(await a.recon.execute(id)).toEqual({ status: 'STALE_WORKER' });
    } finally {
      a.close();
    }
    expect(first).toBe(false);
    expect(w.store.getRecovery(id)!.signedEnvelopeHash).toBeNull();
    expect(w.store.listAudit(id).some((e) => e.event === 'ENVELOPE_SIGNED')).toBe(false);
    expect(w.fh.submits).toBe(0);
  });

  it('the stale worker cannot release the new holder’s lease', async () => {
    w = await World.create();
    const s = await approved();
    const id = s.intent.id;
    const fa = w.store.claimExecution(id, 'a', 60_000)!;
    w.t += 61_000;
    const fb = w.store.claimExecution(id, 'b', 60_000)!;
    w.store.releaseExecution(id, fa);
    expect(w.store.getRecovery(id)!.claimedBy).toBe('b');
    expect(w.store.claimExecution(id, 'c', 60_000)).toBeNull();
    w.store.releaseExecution(id, fb);
  });
});
