/* eslint-disable @typescript-eslint/no-explicit-any -- these tests edit receipt JSON as untyped data, the way a tamperer would */
// The independent receipt verifier (scripts/receipt-verify.ts) against receipts issued by the runner. The verifier
// shares no code with the product; these tests run it against the offline fake Horizon (never evidence of chain facts).
import { afterEach, describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { canonicalJson } from '@shortpaid/core';
import { attest, DOMAINS, finalizeReceipt, signReceipt, type SignedReceipt } from '@shortpaid/receipts';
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
    expect(classOf(cs, 'schema')).toBe('INTERNALLY_CONSISTENT');
    expect(classOf(cs, 'disposition')).toBe('INTERNALLY_CONSISTENT');
    expect(classOf(cs, 'payout bound to this obligation')).toBe('INTERNALLY_CONSISTENT');
    expect(classOf(cs, 'inbound payment')).toBe('CHAIN_VERIFIED');
    expect(classOf(cs, 'payout')).toBe('CHAIN_VERIFIED');
    expect(classOf(cs, 'payouts with the receipt memo')).toBe('CHAIN_VERIFIED');
    expect(classOf(cs, 'payouts for this obligation')).toBe('CHAIN_VERIFIED');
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
    expect(classOf(cs, 'payouts with the receipt memo')).toBe('CONTRADICTED');
    expect(classOf(cs, 'payouts for this obligation')).toBe('CONTRADICTED');
    // the explanation names both payouts, so a reader can look them up
    const detail = cs.find((c) => c.claim === 'payouts with the receipt memo')?.detail ?? '';
    expect(detail).toMatch(/^2 payouts carrying memo/);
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
    expect(classOf(cs, 'payouts for this obligation')).toBe('INCOMPLETE');
    expect(exitCodeFor(cs)).toBe(3);
    expect(classOf(await verifyReceipt(asFile(signed), opts()), 'payouts for this obligation')).toBe(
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

// Independently reported (post-takeover review): each of these returned exit 0 at revision 0afb5b0.
describe('receipt-verify: reported false verifications', () => {
  /** re-issue a lying receipt with a valid id and a valid (pinned) issuer signature */
  const relabel = (signed: SignedReceipt, f: (b: Omit<SignedReceipt['receipt'], 'receiptId'>) => void) => {
    const { receiptId: _id, ...body } = structuredClone(signed.receipt);
    f(body);
    return asFile(signReceipt(finalizeReceipt(body), w.issuer.secret));
  };

  it('R1: a declared non-native asset for a native XLM payout is contradicted', async () => {
    const { signed } = await resolvedWorld();
    const usdc = { type: 'credit_alphanum4' as const, code: 'USDC', issuer: w.customer.publicKey };
    const f = relabel(signed, (b) => {
      b.chainFacts.outbound!.asset = usdc;
    });
    const cs = await verifyReceipt(f, opts());
    expect(classOf(cs, 'payout')).toBe('CONTRADICTED');
    expect(exitCodeFor(cs)).toBe(1);
    const g = relabel(signed, (b) => {
      b.obligation.asset = usdc;
    });
    const cs2 = await verifyReceipt(g, opts());
    expect(classOf(cs2, 'inbound payment')).toBe('CONTRADICTED');
    expect(exitCodeFor(cs2)).toBe(1);
  });

  it('R2: RESOLVED while the signed acknowledgement says the provider is not completed is contradicted', async () => {
    const { signed } = await resolvedWorld();
    const ack = signed.receipt.providerAcknowledgement!;
    // a genuine provider signature over a "pending_receiver" statement for the same claim and payout
    const pendingAck = attest(
      DOMAINS.providerAcknowledgement,
      { ...ack.statement, state: 'pending_receiver' },
      w.providerSigner.secret,
    );
    const f = relabel(signed, (b) => {
      b.providerAcknowledgement = pendingAck;
    });
    const cs = await verifyReceipt(f, opts());
    expect(classOf(cs, 'provider acknowledgement')).toBe('SIGNATURE_VERIFIED');
    expect(classOf(cs, 'disposition')).toBe('CONTRADICTED');
    expect(exitCodeFor(cs)).toBe(1);
  });

  it('R3: RESOLVED while the issuer records the recovery as REVIEW is contradicted', async () => {
    const { signed } = await resolvedWorld();
    const f = relabel(signed, (b) => {
      b.issuerAssertions.recoveryState = 'REVIEW';
    });
    const cs = await verifyReceipt(f, opts());
    expect(classOf(cs, 'disposition')).toBe('CONTRADICTED');
    expect(exitCodeFor(cs)).toBe(1);
  });

  it('R4: a payment operation whose source differs from the declared payout account is contradicted', async () => {
    const { signed } = await resolvedWorld();
    const ob = signed.receipt.chainFacts.outbound!;
    const rec = w.fh.records.find((r) => r.txHash === ob.txHash)!;
    rec.txSource = ob.from; // the transaction is still sourced by the payout account ...
    rec.from = w.customer.publicKey; // ... but the money came out of someone else's account
    const cs = await verifyReceipt(asFile(signed), opts());
    expect(classOf(cs, 'payout')).toBe('CONTRADICTED');
    expect(cs.find((c) => c.claim === 'payout')?.detail).toMatch(/operation source/);
    expect(exitCodeFor(cs)).toBe(1);
  });
});

describe('receipt-verify: structure, cross-field consistency and exact chain identity', () => {
  const relabel = (signed: SignedReceipt, f: (b: Omit<SignedReceipt['receipt'], 'receiptId'>) => void) => {
    const { receiptId: _id, ...body } = structuredClone(signed.receipt);
    f(body);
    return asFile(signReceipt(finalizeReceipt(body), w.issuer.secret));
  };
  const detail = (cs: Claim[], name: string) => cs.find((c) => c.claim === name)?.detail ?? '';

  it('unknown schema versions are UNSUPPORTED; malformed or missing fields are refused before any check', async () => {
    const { signed } = await resolvedWorld();
    const f = asFile(signed) as { receipt: Record<string, unknown> };
    const v9 = structuredClone(f);
    v9.receipt.schema = 'shortpaid.resolution-receipt/9';
    let cs = await verifyReceipt(v9, opts());
    expect(classOf(cs, 'schema')).toBe('UNSUPPORTED');
    expect(exitCodeFor(cs)).toBe(1);
    for (const mutate of [
      (r: any) => delete r.disposition,
      (r: any) => (r.disposition = 'PAID'),
      (r: any) => (r.obligation.amountStroops = '2.5'),
      (r: any) => (r.obligation.destination = 'GABC'),
      (r: any) => (r.chainFacts.outbound.memoText = 'x'.repeat(29)),
      (r: any) => delete r.bindings,
      (r: any) => (r.obligation.memo = 'sp-1'),
      (r: any) => (r.providerAcknowledgement.statement = null),
    ]) {
      const m = structuredClone(f);
      mutate(m.receipt);
      cs = await verifyReceipt(m, opts());
      expect(classOf(cs, 'schema')).toBe('CONTRADICTED');
      expect(cs).toHaveLength(1);
      expect(exitCodeFor(cs)).toBe(1);
    }
  });

  it('the inbound memo type is part of its identity: the same digits as an id memo are not the text memo', async () => {
    const { signed } = await resolvedWorld();
    const f = relabel(signed, (b) => {
      b.obligation.memo = { type: 'hash', value: 'ab'.repeat(32) };
    });
    expect(classOf(await verifyReceipt(f, opts()), 'inbound payment')).toBe('CONTRADICTED');
  });

  it('a credit asset must match code AND issuer', async () => {
    const { signed } = await resolvedWorld();
    const op = w.fh.records.find((r) => r.id === signed.receipt.chainFacts.inbound.operationId)!;
    Object.assign(op, {
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: w.receiving.publicKey,
    });
    const sameCodeOtherIssuer = relabel(signed, (b) => {
      b.obligation.asset = { type: 'credit_alphanum4', code: 'USDC', issuer: w.customer.publicKey };
    });
    const cs = await verifyReceipt(sameCodeOtherIssuer, opts());
    expect(classOf(cs, 'inbound payment')).toBe('CONTRADICTED');
    expect(detail(cs, 'inbound payment')).toContain(w.receiving.publicKey);
    const exact = relabel(signed, (b) => {
      b.obligation.asset = { type: 'credit_alphanum4', code: 'USDC', issuer: w.receiving.publicKey };
    });
    expect(classOf(await verifyReceipt(exact, opts()), 'inbound payment')).toBe('CHAIN_VERIFIED');
  });

  it('the payout must be the one this obligation and recovery key call for', async () => {
    const { signed } = await resolvedWorld();
    const cases: [(b: any) => void, RegExp][] = [
      [(b) => (b.obligation.amountStroops = 30_000_000n), /differs from the obligation/],
      [(b) => (b.bindings.memoRule = 'recovery-key-1'), /not the recovery key's memo/],
      [(b) => (b.obligation.key = '0'.repeat(64)), /not the key of inbound operation/],
      [(b) => (b.obligation.recipient = w.customer.publicKey), /obligation's recipient/],
      [(b) => (b.obligation.intentId = 'another-intent'), /different intent/],
    ];
    for (const [mutate, why] of cases) {
      const cs = await verifyReceipt(relabel(signed, mutate), opts());
      expect(classOf(cs, 'payout bound to this obligation')).toBe('CONTRADICTED');
      expect(detail(cs, 'payout bound to this obligation')).toMatch(why);
      expect(exitCodeFor(cs)).toBe(1);
    }
  });

  it('dispositions and recovery states must agree in every direction', async () => {
    const { signed } = await resolvedWorld();
    const cases: ((b: any) => void)[] = [
      (b) => (b.disposition = 'CHAIN_CONFIRMED_ACK_PENDING'), // carries a completed ack
      (b) => {
        b.disposition = 'NOT_EXECUTED'; // a payout and an ack on a "not executed" receipt
        b.issuerAssertions.recoveryState = 'REVOKED';
      },
      (b) => (b.providerAcknowledgement = null), // RESOLVED without the provider
      (b) => {
        b.disposition = 'OUTCOME_UNRESOLVED';
        b.issuerAssertions.recoveryState = 'UNKNOWN_OUTCOME';
        b.chainFacts.outbound = null;
        b.providerAcknowledgement = null;
        b.uncertainty = [];
      },
    ];
    for (const mutate of cases) {
      const cs = await verifyReceipt(relabel(signed, mutate), opts());
      expect(classOf(cs, 'disposition')).toBe('CONTRADICTED');
      expect(exitCodeFor(cs)).toBe(1);
    }
  });

  it('an open envelope is read from the ledger: settled before issue is a contradiction, after issue is superseded', async () => {
    const { signed } = await resolvedWorld();
    const hash = signed.receipt.chainFacts.outbound!.txHash;
    const open = (issuedAt: string) =>
      relabel(signed, (b) => {
        b.disposition = 'OUTCOME_UNRESOLVED';
        b.issuerAssertions.recoveryState = 'UNKNOWN_OUTCOME';
        b.chainFacts.outbound = null;
        b.chainFacts.openEnvelope = { txHash: hash, validUntil: new Date(w.t + 600_000).toISOString() };
        b.providerAcknowledgement = null;
        b.issuedAt = issuedAt;
      });
    // the fake ledger reports created_at = its clock now; a receipt issued later knew (or should have known)
    let cs = await verifyReceipt(open(new Date(w.t + 60_000).toISOString()), opts());
    expect(classOf(cs, 'open envelope')).toBe('CONTRADICTED');
    cs = await verifyReceipt(open(new Date(w.t - 60_000).toISOString()), opts());
    expect(classOf(cs, 'open envelope')).toBe('INCOMPLETE');
    expect(exitCodeFor(cs)).toBe(3);
    // an envelope the ledger has never seen is never reported as "did not pay"
    const unseen = relabel(signed, (b) => {
      b.disposition = 'REVIEW';
      b.issuerAssertions.recoveryState = 'REVIEW';
      b.chainFacts.outbound = null;
      b.chainFacts.openEnvelope = { txHash: 'a'.repeat(64), validUntil: new Date(w.t - 1000).toISOString() };
      b.providerAcknowledgement = null;
    });
    cs = await verifyReceipt(unseen, { ...opts(), now: () => w.t });
    expect(classOf(cs, 'open envelope')).toBe('INCOMPLETE');
    expect(detail(cs, 'open envelope')).toMatch(/does not prove it never applied/);
  });

  it('unpinned signers are named as unpinned; a signature never upgrades an issuer assertion', async () => {
    const { signed } = await resolvedWorld();
    const { issuerKey: _i, providerKey: _p, ...unpinned } = opts();
    const cs = await verifyReceipt(asFile(signed), unpinned);
    expect(detail(cs, 'issuer signature')).toMatch(/NOT pinned/);
    expect(detail(cs, 'provider acknowledgement')).toMatch(/NOT pinned/);
    expect(classOf(cs, 'issuer: approvedBy')).toBe('ISSUER_ASSERTION');
    expect(classOf(cs, 'issuer: stored records')).toBe('ISSUER_ASSERTION');
  });
});

describe('receipt-verify: pruned payout history', () => {
  it('a payout history that does not start at the account creation is INCOMPLETE, never "no duplicate"', async () => {
    const { signed } = await resolvedWorld();
    const ob = signed.receipt.chainFacts.outbound!;
    const payoutTx = w.fh.records.find((r) => r.txHash === ob.txHash)!;
    w.fh.prunedBelowId = BigInt(payoutTx.id); // creation (and everything before the payout) pruned
    const cs = await verifyReceipt(asFile(signed), opts());
    expect(classOf(cs, 'payouts for this obligation')).toBe('INCOMPLETE');
    expect(exitCodeFor(cs)).toBe(3);
  });
});

describe('receipt-verify: duplicate payouts across memo generations (release finding B)', () => {
  it('a legacy recovery-key-memo payout plus the obligation-memo payout for the same obligation is a contradiction', async () => {
    const { signed } = await resolvedWorld();
    const r = signed.receipt as any;
    expect(r.bindings.memoRule).toBe('obligation-1');
    const ob = r.chainFacts.outbound;
    // the memo an older runner (before obligation memos) put on a payout for this recovery
    const legacyMemo = `sp:${r.issuerAssertions.idempotencyKey.slice(0, 16)}`;
    expect(legacyMemo).not.toBe(ob.memoText);
    w.fh.addPayment({
      from: ob.from,
      to: ob.to,
      amount: '2.5000000',
      memoType: 'text',
      memo: legacyMemo,
      txHash: 'e'.repeat(64),
    });
    const cs = await verifyReceipt(asFile(signed), opts());
    // memo level: still only one payment carries the receipt's own memo
    expect(classOf(cs, 'payouts with the receipt memo')).toBe('CHAIN_VERIFIED');
    // obligation level: two payouts for one obligation
    expect(classOf(cs, 'payouts for this obligation')).toBe('CONTRADICTED');
    expect(cs.find((c) => c.claim === 'payouts for this obligation')?.detail).toContain('e'.repeat(64));
    expect(exitCodeFor(cs)).toBe(1);
  });

  it('a v1 receipt (recovery-key memo) is contradicted by a later obligation-memo payout for the same inbound payment', async () => {
    const { signed } = await resolvedWorld();
    const r = signed.receipt as any;
    const obligationMemo = `sp:${r.obligation.key.slice(0, 16)}`;
    w.fh.addPayment({
      from: r.chainFacts.outbound.from,
      to: r.chainFacts.outbound.to,
      amount: '2.5000000',
      memoType: 'text',
      memo: obligationMemo === r.chainFacts.outbound.memoText ? 'sp:0000000000000000' : obligationMemo,
      txHash: 'd'.repeat(64),
    });
    // the runner's payout already carries the obligation memo, so add a legacy one too and expect 2 identified
    w.fh.addPayment({
      from: r.chainFacts.outbound.from,
      to: r.chainFacts.outbound.to,
      amount: '2.5000000',
      memoType: 'text',
      memo: `sp:${r.issuerAssertions.idempotencyKey.slice(0, 16)}`,
      txHash: 'c'.repeat(64),
    });
    const cs = await verifyReceipt(asFile(signed), opts());
    expect(classOf(cs, 'payouts for this obligation')).toBe('CONTRADICTED');
  });

  it('the obligation-level claim names its scope: the memos it could derive', async () => {
    const { signed } = await resolvedWorld();
    const cs = await verifyReceipt(asFile(signed), opts());
    const c = cs.find((x) => x.claim === 'payouts for this obligation');
    expect(c?.class).toBe('CHAIN_VERIFIED');
    expect(c?.detail).toMatch(/obligation memo/);
    expect(c?.detail).toMatch(/recovery-key memo/);
    expect(c?.detail).toMatch(/cannot be derived/);
  });
});
