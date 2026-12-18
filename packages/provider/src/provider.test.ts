import { HorizonClient, generateWallet } from '@shortpaid/stellar';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeHorizon } from '../../../tests/helpers/fake-horizon.ts';
import { tmpPath } from '../../../tests/helpers/fixtures.ts';
import { FixtureProviderClient, startProvider, type ProviderHandle } from './index.ts';

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);

describe('controlled provider fixture', () => {
  let t = Date.parse('2026-12-18T10:00:00Z');
  let fh: FakeHorizon;
  let p: ProviderHandle;
  let client: FixtureProviderClient;
  const receiving = generateWallet().publicKey;
  const customer = generateWallet().publicKey;
  const recipient = generateWallet().publicKey;

  beforeEach(async () => {
    t = Date.parse('2026-12-18T10:00:00Z');
    fh = await new FakeHorizon().start();
    fh.clock = () => t;
    fh.fund(receiving);
    fh.fund(customer);
    p = await startProvider({
      dbPath: tmpPath('provider.sqlite'),
      receivingAccount: receiving,
      horizon: new HorizonClient({ baseUrl: fh.url, timeoutMs: 500, retries: 0 }),
      autoTick: false,
      now: () => t,
      completionMs: 3000,
    });
    client = new FixtureProviderClient(p.url, p.providerToken);
  });
  afterEach(async () => {
    await p.close();
    await fh.stop();
  });

  const pay = (memo: string, amount: string) =>
    fh.addPayment({ from: customer, to: receiving, amount, memoType: 'text', memo });
  const advance = async (ms: number) => {
    t += ms;
    await p.tick();
  };

  it('healthy path: payment -> callback -> pending_receiver -> simulated completion', async () => {
    const snap = await client.createIntent('2.5000000', recipient);
    expect(snap.providerState).toBe('pending_sender');
    pay(snap.intent.memo.value, '2.5000000');
    await p.tick();
    expect((await client.getIntent(snap.intent.id))?.providerState).toBe('pending_receiver');
    await advance(3500);
    const done = await client.getIntent(snap.intent.id);
    expect(done?.providerState).toBe('completed');
    expect(done?.providerVersion).toBe(3);
  });

  it('drop fault: three attempts at +0/+2s/+4s, then abandoned; the intent stays pending_sender', async () => {
    const snap = await client.createIntent('1.5000000', recipient);
    await client.admin(p.adminToken, 'POST', { intent: snap.intent.id, mode: 'drop' });
    pay(snap.intent.memo.value, '1.5000000');
    await p.tick(); // attempt 1
    await advance(2000); // attempt 2
    await advance(2000); // attempt 3 -> abandoned
    await advance(60_000);
    const raw = (await client.rawRecord(snap.intent.id)) as {
      state: string;
      callbacks: { status: string; attempts: number }[];
      history: { note: string }[];
    };
    expect(raw.state).toBe('pending_sender');
    expect(raw.callbacks).toMatchObject([{ status: 'abandoned', attempts: 3 }]);
    expect(raw.history.map((h) => h.note)).toContain('callback abandoned after retries');
  });

  it('delay fault: stays pending inside the delay, then the callback applies', async () => {
    const snap = await client.createIntent('1.2500000', recipient);
    await client.admin(p.adminToken, 'POST', { intent: snap.intent.id, mode: 'delay', delay_ms: 12_000 });
    pay(snap.intent.memo.value, '1.2500000');
    await p.tick();
    await advance(10_000);
    expect((await client.getIntent(snap.intent.id))?.providerState).toBe('pending_sender');
    await advance(3000);
    expect((await client.getIntent(snap.intent.id))?.providerState).toBe('pending_receiver');
  });

  it('a payment with the wrong amount is not accepted by the provider', async () => {
    const snap = await client.createIntent('3.0000000', recipient);
    pay(snap.intent.memo.value, '2.9999999');
    await advance(10_000);
    expect((await client.getIntent(snap.intent.id))?.providerState).toBe('pending_sender');
  });

  it('recovery claim is atomic and idempotent per key; a stale version or another key is refused', async () => {
    const snap = await client.createIntent('1.0000000', recipient);
    const stale = await client.claimRecovery(snap.intent.id, 99, KEY_A);
    expect(stale.ok).toBe(false);
    const first = await client.claimRecovery(snap.intent.id, 1, KEY_A);
    expect(first).toMatchObject({ ok: true, idempotent: false });
    const again = await client.claimRecovery(snap.intent.id, 1, KEY_A);
    expect(again).toMatchObject({ ok: true, idempotent: true });
    const other = await client.claimRecovery(snap.intent.id, 1, KEY_B);
    expect(other).toMatchObject({ ok: false, code: 'PROVIDER_STATE_CHANGED' });
    const rec = await client.getIntent(snap.intent.id);
    expect(rec).toMatchObject({ providerState: 'pending_receiver', claimKey: KEY_A, providerVersion: 2 });
  });

  it('R16: if the provider processed the intent first, the recovery claim is refused', async () => {
    const snap = await client.createIntent('1.0000000', recipient);
    pay(snap.intent.memo.value, '1.0000000');
    await p.tick(); // callback applied normally
    const claim = await client.claimRecovery(snap.intent.id, 1, KEY_A);
    expect(claim).toMatchObject({ ok: false, code: 'PROVIDER_STATE_CHANGED' });
  });

  it('a late callback after our claim is ignored and does not undo the claim', async () => {
    const snap = await client.createIntent('1.0000000', recipient);
    await client.admin(p.adminToken, 'POST', { intent: snap.intent.id, mode: 'delay', delay_ms: 20_000 });
    pay(snap.intent.memo.value, '1.0000000');
    await p.tick();
    expect(await client.claimRecovery(snap.intent.id, 1, KEY_A)).toMatchObject({ ok: true });
    await advance(25_000);
    const rec = (await client.rawRecord(snap.intent.id)) as {
      state: string;
      claim_key: string;
      callbacks: { status: string }[];
    };
    expect(rec.state).toBe('pending_receiver');
    expect(rec.claim_key).toBe(KEY_A);
    expect(rec.callbacks[0]?.status).toBe('ignored');
  });

  it('completion needs the matching claim key and is idempotent for the same payout hash only', async () => {
    const snap = await client.createIntent('1.0000000', recipient);
    await client.claimRecovery(snap.intent.id, 1, KEY_A);
    const H1 = '1'.repeat(64);
    const H2 = '2'.repeat(64);
    expect(await client.completeRecovery(snap.intent.id, KEY_B, H1)).toMatchObject({
      ok: false,
      code: 'CLAIM_MISMATCH',
    });
    expect(await client.completeRecovery(snap.intent.id, KEY_A, H1)).toMatchObject({ ok: true });
    expect(await client.completeRecovery(snap.intent.id, KEY_A, H1)).toMatchObject({ ok: true });
    expect(await client.completeRecovery(snap.intent.id, KEY_A, H2)).toMatchObject({
      ok: false,
      code: 'ALREADY_COMPLETED_WITH_OTHER_HASH',
    });
  });

  it('authentication and input validation (R11 provider half)', async () => {
    const call = (path: string, init: RequestInit) => fetch(p.url + path, init);
    expect((await call('/intents', {})).status).toBe(401);
    expect((await call('/intents', { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
    // provider token must not open admin routes, and the admin token must not open provider routes
    expect(
      (await call('/admin/faults', { headers: { authorization: `Bearer ${p.providerToken}` } })).status,
    ).toBe(401);
    expect((await call('/intents', { headers: { authorization: `Bearer ${p.adminToken}` } })).status).toBe(
      401,
    );
    const post = (body: string) =>
      call('/intents', {
        method: 'POST',
        headers: { authorization: `Bearer ${p.providerToken}`, 'content-type': 'application/json' },
        body,
      });
    expect((await post('{not json')).status).toBe(400);
    expect((await post(JSON.stringify({ amount: '1', recipient, extra: 1 }))).status).toBe(400);
    expect((await post(JSON.stringify({ amount: '-1', recipient }))).status).toBe(400);
    expect((await post(JSON.stringify({ amount: '1.00000001', recipient }))).status).toBe(400);
    expect((await post('x'.repeat(20_000))).status).toBe(413);
    const out = await (await post(JSON.stringify({ amount: '1', recipient: 'bad' }))).text();
    expect(out).not.toMatch(/stack|node_modules|\/home\//);
  });

  it('restart keeps intents, events and history (SQLite)', async () => {
    const snap = await client.createIntent('1.0000000', recipient);
    const path = (p.db.raw as unknown as { location(): string }).location();
    await p.close();
    p = await startProvider({
      dbPath: path,
      receivingAccount: receiving,
      horizon: new HorizonClient({ baseUrl: fh.url, timeoutMs: 500, retries: 0 }),
      autoTick: false,
      now: () => t,
    });
    client = new FixtureProviderClient(p.url, p.providerToken);
    expect((await client.getIntent(snap.intent.id))?.providerState).toBe('pending_sender');
  });
});
