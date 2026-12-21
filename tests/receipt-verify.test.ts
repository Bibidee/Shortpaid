// The independent receipt verifier (scripts/receipt-verify.ts) against receipts issued by the runner. The verifier
// shares no code with the product; these tests run it against the offline fake Horizon (never evidence of chain facts).
import { afterEach, describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { canonicalJson } from '@shortpaid/core';
import { finalizeReceipt, signReceipt, type SignedReceipt } from '@shortpaid/receipts';
import { canon, decodeAccountId, exitCodeFor, verifyReceipt, type Claim } from '../scripts/receipt-verify.ts';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

/** what a holder of the receipt file has: JSON text (bigints already strings) */
const asFile = (s: SignedReceipt): unknown => JSON.parse(canonicalJson(s));
const classOf = (cs: Claim[], name: string) => cs.find((c) => c.claim === name)?.class;

async function resolvedWorld(): Promise<{ signed: SignedReceipt; intentId: string }> {
  w = await World.create();
  const s = await w.createIntent('2.5000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  await w.recon.propose(s.intent.id);
  await w.recon.approve(s.intent.id, 'operator');
  await w.recon.execute(s.intent.id);
  return { signed: w.recon.receipt(s.intent.id)!, intentId: s.intent.id };
}

const opts = () => ({
  horizon: w.fh.url,
  offline: false,
  maxPages: 50,
  issuerKey: w.issuer.publicKey,
  providerKey: w.provider.signingKey,
});

describe('independent implementation agrees with the product on formats', () => {
  it('canonical JSON and strkey decoding match', () => {
    const sample = { b: [1, { d: 'x', c: null }], a: '1', e: undefined, é: true, Z: 0 };
    expect(canon(sample)).toBe(canonicalJson(sample));
    const kp = Keypair.random();
    expect(decodeAccountId(kp.publicKey())?.equals(kp.rawPublicKey())).toBe(true);
    // a single changed character breaks the checksum
    const bad =
      kp.publicKey().slice(0, 10) + (kp.publicKey()[10] === 'A' ? 'B' : 'A') + kp.publicKey().slice(11);
    expect(decodeAccountId(bad)).toBeNull();
  });
});

describe('receipt-verify', () => {
  it('verifies a resolved recovery: chain facts re-read, signatures checked, issuer records only listed', async () => {
    const { signed } = await resolvedWorld();
    const cs = await verifyReceipt(asFile(signed), opts());
    expect(classOf(cs, 'receipt id')).toBe('INTERNALLY_CONSISTENT');
    expect(classOf(cs, 'issuer signature')).toBe('SIGNATURE_VERIFIED');
    expect(classOf(cs, 'provider acknowledgement')).toBe('SIGNATURE_VERIFIED');
    expect(classOf(cs, 'acknowledgement refers to this payout')).toBe('INTERNALLY_CONSISTENT');
    expect(classOf(cs, 'inbound payment')).toBe('CHAIN_VERIFIED');
    expect(classOf(cs, 'payout')).toBe('CHAIN_VERIFIED');
    expect(classOf(cs, 'no duplicate payout')).toBe('CHAIN_VERIFIED');
    expect(classOf(cs, 'issuer: approvedBy')).toBe('ISSUER_ASSERTION');
    expect(cs.some((c) => c.class === 'CONTRADICTED')).toBe(false);
    expect(exitCodeFor(cs)).toBe(0);
  });

  it('detects a receipt edited after issue', async () => {
    const { signed } = await resolvedWorld();
    const f = asFile(signed) as { receipt: { chainFacts: { outbound: { amountStroops: string } } } };
    f.receipt.chainFacts.outbound.amountStroops = '250000000';
    const cs = await verifyReceipt(f, opts());
    expect(classOf(cs, 'receipt id')).toBe('CONTRADICTED');
    expect(classOf(cs, 'issuer signature')).toBe('CONTRADICTED');
    expect(classOf(cs, 'payout')).toBe('CONTRADICTED');
    expect(exitCodeFor(cs)).toBe(1);
  });

  it('a validly signed receipt that lies about the ledger is still contradicted: a signature proves origin, not truth', async () => {
    const { signed } = await resolvedWorld();
    const { receiptId: _id, ...body } = signed.receipt;
    const lie = finalizeReceipt({
      ...body,
      chainFacts: {
        ...body.chainFacts,
        outbound: { ...body.chainFacts.outbound!, to: w.customer.publicKey },
      },
    });
    const cs = await verifyReceipt(asFile(signReceipt(lie, w.issuer.secret)), opts());
    expect(classOf(cs, 'receipt id')).toBe('INTERNALLY_CONSISTENT');
    expect(classOf(cs, 'issuer signature')).toBe('SIGNATURE_VERIFIED');
    expect(classOf(cs, 'payout')).toBe('CONTRADICTED');
    expect(exitCodeFor(cs)).toBe(1);
  });

  it('a receipt re-signed by another key fails when the issuer key is pinned', async () => {
    const { signed } = await resolvedWorld();
    const other = signReceipt(signed.receipt, Keypair.random().secret());
    const cs = await verifyReceipt(asFile(other), opts());
    expect(classOf(cs, 'issuer signature')).toBe('CONTRADICTED');
    // unpinned, the same receipt verifies as signed by that other key, and says the key is not pinned
    const { issuerKey: _k, ...unpinned } = opts();
    const cs2 = await verifyReceipt(asFile(other), unpinned);
    expect(cs2.find((c) => c.claim === 'issuer signature')?.detail).toMatch(/NOT pinned/);
  });

  it('a second payout with the same recovery memo anywhere in the payout history is a contradiction', async () => {
    const { signed } = await resolvedWorld();
    const ob = signed.receipt.chainFacts.outbound!;
    w.fh.addPayment({
      from: ob.from,
      to: ob.to,
      amount: '2.5000000',
      memoType: 'text',
      memo: ob.memoText,
      txHash: 'f'.repeat(64),
    });
    const cs = await verifyReceipt(asFile(signed), opts());
    expect(classOf(cs, 'no duplicate payout')).toBe('CONTRADICTED');
    // the explanation names both payouts, so a reader can look them up
    const detail = cs.find((c) => c.claim === 'no duplicate payout')?.detail ?? '';
    expect(detail).toMatch(/^2 payouts carry memo/);
    expect(detail).toContain(ob.txHash);
    expect(detail).toContain('f'.repeat(64));
    expect(exitCodeFor(cs)).toBe(1);
  });

  it('history beyond the page budget is INCOMPLETE, never a pass', async () => {
    const { signed } = await resolvedWorld();
    const ob = signed.receipt.chainFacts.outbound!;
    for (let i = 0; i < 205; i++)
      w.fh.addPayment({
        from: ob.from,
        to: w.customer.publicKey,
        amount: '0.0000001',
        memoType: 'text',
        memo: `x${i}`,
      });
    const cs = await verifyReceipt(asFile(signed), { ...opts(), maxPages: 1 });
    expect(classOf(cs, 'no duplicate payout')).toBe('INCOMPLETE');
    expect(exitCodeFor(cs)).toBe(3);
    expect(classOf(await verifyReceipt(asFile(signed), opts()), 'no duplicate payout')).toBe(
      'CHAIN_VERIFIED',
    );
  });

  it('offline, nothing on the ledger is claimed as verified', async () => {
    const { signed } = await resolvedWorld();
    const cs = await verifyReceipt(asFile(signed), { ...opts(), offline: true });
    expect(cs.some((c) => c.class === 'CHAIN_VERIFIED')).toBe(false);
    expect(classOf(cs, 'ledger')).toBe('UNAVAILABLE');
    expect(exitCodeFor(cs)).toBe(3);
  });

  it('an unreachable Horizon is UNAVAILABLE, not a failure of the receipt and not a pass', async () => {
    const { signed } = await resolvedWorld();
    const cs = await verifyReceipt(asFile(signed), { ...opts(), horizon: 'http://127.0.0.1:9' });
    expect(classOf(cs, 'ledger')).toBe('UNAVAILABLE');
    expect(exitCodeFor(cs)).toBe(3);
  });
});
