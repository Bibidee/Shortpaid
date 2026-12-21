// Post-takeover review §6: the end of the available pages is not historical completeness. A pruned history only
// reaches its boundary; nothing older than it may be concluded from absence.
import { afterEach, describe, expect, it } from 'vitest';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

describe('history that does not reach the account creation', () => {
  it('inbound: a duplicate hidden behind a retention boundary cannot make a pruned single candidate look unambiguous', async () => {
    w = await World.create();
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    const first = w.customerPays(s);
    w.t += 1000;
    w.customerPays(s); // a duplicate payment for the same intent
    // the server's retention now starts at the second payment: the account creation and the first payment are gone
    w.fh.prunedBelowId = BigInt(first.id) + 1n;
    await w.runPastGrace();
    await w.recon.scan();
    const m = w.store.getMatch(s.intent.id)!;
    expect(m.classification).toBe('INCONCLUSIVE');
    expect(m.reason).toBe('LEDGER_HISTORY_BOUNDARY');
    expect(m.proposal).toBe(false);
    await expect(w.recon.propose(s.intent.id)).rejects.toThrow();
  });

  it('inbound: an intent created after the boundary is evaluated normally', async () => {
    w = await World.create();
    w.fh.prunedBelowId = BigInt(w.fh.nextId); // everything before now is pruned, including the account creation
    // the oldest record the server still has: the history reaches back to here
    w.fh.addPayment({
      from: w.customer.publicKey,
      to: w.receiving.publicKey,
      amount: '1.0000000',
      memoType: 'text',
      memo: 'older',
    });
    w.t += 1000;
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    w.t += 1000;
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan();
    expect(w.store.getMatch(s.intent.id)).toMatchObject({ classification: 'MATCHED', proposal: true });
  });

  it('payout: a payout history that does not reach the payout account creation sends nothing', async () => {
    w = await World.create();
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    // the payout account's creation (and anything before now) is pruned
    w.fh.prunedBelowId = BigInt(w.fh.nextId);
    const out = await w.recon.execute(s.intent.id);
    expect(out.status).toBe('RETRY_LATER');
    expect(w.store.getRecovery(s.intent.id)?.lastError).toMatch(/does not reach its creation/);
    expect(w.payoutsOnLedger()).toBe(0);
  });
});
