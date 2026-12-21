import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeHorizon } from '../../../tests/helpers/fake-horizon.ts';
import {
  HorizonClient,
  HorizonError,
  buildPayout,
  fetchLedgerHealth,
  fetchPaymentsPage,
  generateWallet,
  inspectEnvelope,
  TESTNET_PASSPHRASE,
  loadSequence,
  lookupTransaction,
  parsePaymentRecord,
  publicKeyOf,
  submitEnvelope,
} from './index.ts';

/** Shape captured from a real Horizon testnet response on 2026-12-18 (fields trimmed, values synthetic). */
const REAL_SHAPE = {
  _links: { self: { href: 'https://horizon-testnet.stellar.org/operations/27146100276269057' } },
  id: '27146100276269057',
  paging_token: '27146100276269057',
  transaction_successful: true,
  source_account: 'GC3Q5HWZEWU5NZJE5LODOO2DRX7QWKKS63UQQUZ6C2LE2ZKOPBDWVNL2',
  type: 'payment',
  created_at: '2026-12-18T20:31:15Z',
  transaction_hash: '636b32e7d013e4b14305260d80fb62c95502e598e08a6817d8b2c385db3d232e',
  asset_type: 'native',
  from: 'GC3Q5HWZEWU5NZJE5LODOO2DRX7QWKKS63UQQUZ6C2LE2ZKOPBDWVNL2',
  to: 'GBAKUJILMGHSWETCM2IP7QWPQVGGBQDKD5DK6MWKR5P72LOGI4C7LTNV',
  amount: '1.5000000',
  transaction: { memo_type: 'text', memo: 'sp-spike-1', ledger: 6320444, successful: true },
};

describe('parsePaymentRecord', () => {
  it('maps a real-shaped payment record to a ledger operation with exact stroops', () => {
    const p = parsePaymentRecord(REAL_SHAPE, 'testnet')!;
    expect(p.op).toMatchObject({
      operationId: '27146100276269057',
      txHash: REAL_SHAPE.transaction_hash,
      type: 'payment',
      destination: REAL_SHAPE.to,
      asset: { type: 'native' },
      amountStroops: 15_000_000n,
      memo: { type: 'text', value: 'sp-spike-1' },
      success: true,
      closedAt: '2026-12-18T20:31:15Z',
    });
    expect(p.ledger).toBe(6320444);
    expect(p.rawEvidenceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(parsePaymentRecord(REAL_SHAPE, 'testnet')!.rawEvidenceHash).toBe(p.rawEvidenceHash);
    expect(parsePaymentRecord({ ...REAL_SHAPE, amount: '1.5000001' }, 'testnet')!.rawEvidenceHash).not.toBe(
      p.rawEvidenceHash,
    );
  });

  it('skips non-receipt operation types such as create_account', () => {
    expect(parsePaymentRecord({ ...REAL_SHAPE, type: 'create_account' }, 'testnet')).toBeNull();
  });

  it('keeps path payments (flagged unsupported by the matcher) and reports muxed destinations', () => {
    expect(
      parsePaymentRecord({ ...REAL_SHAPE, type: 'path_payment_strict_receive' }, 'testnet')!.op.type,
    ).toBe('path_payment_strict_receive');
    const muxed = parsePaymentRecord({ ...REAL_SHAPE, to_muxed: 'M' + 'A'.repeat(68) }, 'testnet')!;
    expect(muxed.op.destination.startsWith('M')).toBe(true);
  });

  it('records issued assets exactly and failed transactions as failed', () => {
    const p = parsePaymentRecord(
      {
        ...REAL_SHAPE,
        asset_type: 'credit_alphanum4',
        asset_code: 'USDC',
        asset_issuer: 'GISSUER',
        transaction_successful: false,
      },
      'testnet',
    )!;
    expect(p.op.asset).toEqual({ type: 'credit_alphanum4', code: 'USDC', issuer: 'GISSUER' });
    expect(p.op.success).toBe(false);
  });

  it('rejects malformed amounts and records lacking the joined transaction', () => {
    expect(() => parsePaymentRecord({ ...REAL_SHAPE, amount: '1.50000001' }, 'testnet')).toThrow(RangeError);
    expect(() => parsePaymentRecord({ ...REAL_SHAPE, transaction: undefined }, 'testnet')).toThrow(
      /join=transactions/,
    );
  });
});

describe('Horizon client against the fake', () => {
  let fh: FakeHorizon;
  let t = Date.parse('2026-12-18T10:00:00Z');
  const acct = generateWallet().publicKey;
  const cust = generateWallet().publicKey;
  beforeEach(async () => {
    fh = await new FakeHorizon().start();
    fh.clock = () => t;
    fh.fund(acct);
    fh.fund(cust);
  });
  afterEach(async () => fh.stop());

  it('pages in ascending order with a cursor and reports the last raw token', async () => {
    for (let i = 0; i < 5; i++)
      fh.addPayment({ from: cust, to: acct, amount: '1.0000000', memoType: 'text', memo: `m${i}` });
    const h = new HorizonClient({ baseUrl: fh.url, retries: 0 });
    // like Horizon, the feed starts with the account's create_account: it fills a slot but is not a payment item
    const p1 = await fetchPaymentsPage(h, acct, 'testnet', null, 2);
    expect(p1.rawCount).toBe(2);
    expect(p1.items.map((i) => i.op.memo.value)).toEqual(['m0']);
    const p2 = await fetchPaymentsPage(h, acct, 'testnet', p1.nextCursor, 2);
    expect(p2.items.map((i) => i.op.memo.value)).toEqual(['m1', 'm2']);
    const p3 = await fetchPaymentsPage(h, acct, 'testnet', p2.nextCursor, 2);
    expect(p3.items.map((i) => i.op.memo.value)).toEqual(['m3', 'm4']);
    const p4 = await fetchPaymentsPage(h, acct, 'testnet', p3.nextCursor, 2);
    expect(p4.items).toEqual([]);
    expect(p4.nextCursor).toBe(p3.nextCursor);
  });

  it('retries transient failures a bounded number of times, then reports a typed error', async () => {
    const h = new HorizonClient({ baseUrl: fh.url, retries: 2, backoffMs: 1, timeoutMs: 150 });
    fh.faults.http503Next = 2;
    await expect(fetchLedgerHealth(h)).resolves.toMatchObject({
      networkPassphrase: 'Test SDF Network ; September 2015',
    });
    fh.faults.timeoutNext = 3;
    const before = h.requests;
    await expect(fetchLedgerHealth(h)).rejects.toMatchObject({ kind: 'timeout' });
    expect(h.requests - before).toBe(3); // first try + 2 retries, no more
  });

  it('treats a missing account as an empty feed and bad JSON as bad_response', async () => {
    const h = new HorizonClient({ baseUrl: fh.url, retries: 0 });
    const none = await fetchPaymentsPage(h, generateWallet().publicKey, 'testnet', null);
    expect(none.items).toEqual([]);
    const bad = new HorizonClient({
      baseUrl: fh.url,
      retries: 0,
      fetchImpl: async () => new Response('<html>', { status: 200 }),
    });
    await expect(fetchLedgerHealth(bad)).rejects.toBeInstanceOf(HorizonError);
  });

  describe('payout building and submission', () => {
    const payer = generateWallet();
    const dest = generateWallet().publicKey;
    beforeEach(() => {
      fh.fund(payer.publicKey);
    });

    const build = async (amount = 25_000_000n, valid = 600) => {
      const h = new HorizonClient({ baseUrl: fh.url, retries: 0 });
      return {
        h,
        built: buildPayout({
          secret: payer.secret,
          destination: dest,
          amountStroops: amount,
          memoText: 'sp:test',
          currentSequence: await loadSequence(h, payer.publicKey),
          validForSeconds: valid,
          nowSeconds: Math.floor(t / 1000),
        }),
      };
    };

    it('builds a deterministic signed envelope bound to destination, amount, memo and time bounds', async () => {
      const { built } = await build();
      const again = (await build()).built;
      expect(again.txHash).toBe(built.txHash);
      expect(built.txHash).toMatch(/^[0-9a-f]{64}$/);
      expect(built.maxTime).toBe(Math.floor(t / 1000) + 600);
      expect(publicKeyOf(payer.secret)).toBe(payer.publicKey);
    });

    it('submit success is confirmed by lookup; a duplicate submission is refused by the sequence number, never applied twice', async () => {
      const { h, built } = await build();
      const r = await submitEnvelope(h, built.xdr);
      expect(r).toMatchObject({ status: 'success', hash: built.txHash });
      const again = await submitEnvelope(h, built.xdr);
      expect(again).toEqual({ status: 'rejected', codes: ['tx_bad_seq'] });
      expect(await lookupTransaction(h, built.txHash)).toMatchObject({ found: true, successful: true });
      expect(fh.records.filter((x) => x.txHash === built.txHash)).toHaveLength(1);
    });

    it('lost submit response is reported as unknown while the transaction is in fact applied', async () => {
      const { h, built } = await build();
      fh.faults.loseSubmitResponseNext = 1;
      const r = await submitEnvelope(h, built.xdr);
      expect(r.status).toBe('unknown');
      expect(await lookupTransaction(h, built.txHash)).toMatchObject({ found: true, successful: true });
    });

    it('a timed-out submit is unknown; an unsent envelope is not found; an expired envelope is rejected too late', async () => {
      const { h, built } = await build(25_000_000n, 60);
      const slow = new HorizonClient({ baseUrl: fh.url, retries: 0, timeoutMs: 100 });
      fh.faults.timeoutNext = 1;
      expect((await submitEnvelope(slow, built.xdr)).status).toBe('unknown');
      expect(await lookupTransaction(h, built.txHash)).toEqual({ found: false });
      t += 120_000;
      expect(await submitEnvelope(h, built.xdr)).toEqual({ status: 'rejected', codes: ['tx_too_late'] });
    });
  });
});

describe('stored envelope inspection (takeover §11)', () => {
  const kp = generateWallet();
  const to = generateWallet().publicKey;
  const built = buildPayout({
    secret: kp.secret,
    destination: to,
    amountStroops: 15_000_000n,
    memoText: 'sp:abc',
    currentSequence: '100',
    validForSeconds: 600,
    nowSeconds: 1_800_000_000,
  });
  const expect0 = {
    passphrase: TESTNET_PASSPHRASE,
    source: kp.publicKey,
    destination: to,
    amountStroops: 15_000_000n,
    memoText: 'sp:abc',
    txHash: built.txHash,
    envelopeHash: built.envelopeHash,
  };
  it('accepts exactly the approved envelope', () => {
    expect(inspectEnvelope(built.xdr, expect0)).toEqual([]);
  });
  it('rejects a different amount, destination, memo, network or a swapped envelope', () => {
    expect(inspectEnvelope(built.xdr, { ...expect0, amountStroops: 15_000_001n })).not.toEqual([]);
    expect(inspectEnvelope(built.xdr, { ...expect0, destination: generateWallet().publicKey })).not.toEqual(
      [],
    );
    expect(inspectEnvelope(built.xdr, { ...expect0, memoText: 'sp:abd' })).not.toEqual([]);
    expect(
      inspectEnvelope(built.xdr, {
        ...expect0,
        passphrase: 'Public Global Stellar Network ; September 2015',
      }),
    ).not.toEqual([]);
    const other = buildPayout({
      ...{
        secret: kp.secret,
        destination: to,
        memoText: 'sp:abc',
        currentSequence: '100',
        validForSeconds: 600,
        nowSeconds: 1_800_000_000,
      },
      amountStroops: 15_000_001n,
    });
    expect(inspectEnvelope(other.xdr, expect0)).not.toEqual([]);
  });
  it('rejects an envelope signed by another key and garbage bytes', () => {
    const forged = buildPayout({
      secret: generateWallet().secret,
      destination: to,
      amountStroops: 15_000_000n,
      memoText: 'sp:abc',
      currentSequence: '100',
      validForSeconds: 600,
      nowSeconds: 1_800_000_000,
    });
    expect(
      inspectEnvelope(forged.xdr, { ...expect0, txHash: forged.txHash, envelopeHash: forged.envelopeHash }),
    ).toContain('source account differs');
    expect(inspectEnvelope('AAAA', expect0).length).toBeGreaterThan(0);
  });
});
