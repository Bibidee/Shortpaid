// Post-takeover review §5: the logical obligation is the inbound ledger payment, not the provider's identifier for it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderPort } from '@shortpaid/provider';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

describe('obligation identity survives provider re-identification and database loss', () => {
  it('a provider that reissues the paid obligation under a new id, plus a restored database, cannot get it paid twice', async () => {
    w = await World.create();
    const s = await w.createIntent('3.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    expect(await w.recon.execute(s.intent.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);

    // The provider migrates its records: the same obligation (destination, memo, amount, recipient) reappears under a
    // new id as a fresh pending intent, and the old id is gone. Shortpaid's database is restored from before the recovery.
    const real = w.client;
    const NEW_ID = 'ext-reissued';
    const reissued = async () => {
      const x = (await real.getIntent(s.intent.id))!;
      return {
        ...x,
        intent: { ...x.intent, id: NEW_ID, externalId: NEW_ID },
        providerState: 'pending_sender',
        providerVersion: 1,
        claimKey: null,
      };
    };
    const migrated: ProviderPort = {
      scope: real.scope,
      capabilities: real.capabilities,
      listIntents: async () => [await reissued()],
      getIntent: async (id) => (id === NEW_ID ? reissued() : null),
      claimRecovery: async (_id, _v, claimKey) => ({
        ok: true,
        idempotent: false,
        snapshot: { ...(await reissued()), providerState: 'pending_receiver', providerVersion: 2, claimKey },
      }),
      completeRecovery: async () => ({ ok: false, code: 'PROVIDER_UNAVAILABLE' }),
    };
    w.dbPath = w.dbPath + '.restored';
    w.newReconciler();
    (w.recon as unknown as { provider: ProviderPort }).provider = migrated;
    await w.recon.scan();
    const m = w.store.getMatch(NEW_ID);
    if (m?.classification === 'MATCHED' && m.proposal) {
      // the first layer already refuses: the customer has received this amount since their own payment
      await expect(w.recon.propose(NEW_ID)).rejects.toThrow(/CUSTOMER_ALREADY_PAID/);
      // and if the proposal had been recorded just before that payout was visible, the payout-memo guard still stops it
      vi.spyOn(w.recon, 'customerAlreadyPaid').mockResolvedValueOnce({ status: 'none' });
      await w.recon.propose(NEW_ID);
      const a = await w.recon.approve(NEW_ID, 'operator');
      if (a.ok) {
        const out = await w.recon.execute(NEW_ID);
        expect(out.status).toBe('REFUSED');
        expect(w.store.getRecovery(NEW_ID)?.lastError).toMatch(/PRIOR_PAYOUT_ON_LEDGER/);
      }
    }
    expect(w.payoutsOnLedger()).toBe(1);
  });
});
