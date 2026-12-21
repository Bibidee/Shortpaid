// Exception reports and resolution receipts produced by the runner (takeover §12, §13).
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalJson } from '@shortpaid/core';
import {
  DOMAINS,
  receiptIdValid,
  reportIdValid,
  shareReport,
  verifyAttestation,
  verifyReceiptSignature,
} from '@shortpaid/receipts';
import { generateWallet } from '@shortpaid/stellar';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
});

async function recovered(world: World, amount = '2.5000000') {
  const s = await world.createIntent(amount);
  await world.drop(s);
  world.customerPays(s);
  await world.runPastGrace();
  await world.recon.propose(s.intent.id);
  await world.recon.approve(s.intent.id, 'operator');
  return s;
}

describe('resolution receipt from the runner', () => {
  it('a completed recovery yields a signed receipt with ledger facts and the provider’s signed acknowledgement', async () => {
    w = await World.create();
    const s = await recovered(w);
    const out = await w.recon.execute(s.intent.id);
    expect(out).toMatchObject({ status: 'CONFIRMED', providerCompleted: true });

    const signed = w.recon.receipt(s.intent.id)!;
    const r = signed.receipt;
    expect(receiptIdValid(r)).toBe(true);
    expect(verifyReceiptSignature(signed)).toBe(true);
    expect(signed.issuer?.signer).toBe(w.issuer.publicKey);
    expect(r.disposition).toBe('RESOLVED');
    expect(r.scope).toMatchObject({ providerKind: 'controlled-fixture', payoutKind: 'testnet-xlm-proxy' });
    expect(r.chainFacts.outbound).toMatchObject({
      txHash: out.status === 'CONFIRMED' ? out.txHash : '',
      from: w.payout.publicKey,
      to: w.recipient.publicKey,
      amountStroops: 25_000_000n,
    });
    expect(r.chainFacts.inbound.txHash).toBe(
      w.store.getOperation('testnet', r.chainFacts.inbound.operationId)?.txHash,
    );
    expect(r.chainFacts.inbound.txHash).toBeTruthy();
    // the provider's acknowledgement is its own signed statement, about exactly this claim and payout
    const ack = r.providerAcknowledgement!;
    expect(verifyAttestation(ack, DOMAINS.providerAcknowledgement)).toBe(true);
    expect(ack.signer).toBe(w.provider.signingKey);
    expect(ack.statement).toMatchObject({
      intentId: s.intent.id,
      claimKey: r.issuerAssertions.claimKey,
      payoutTxHash: r.chainFacts.outbound!.txHash,
      state: 'completed',
    });
    // the receipt says what it is not
    expect(r.uncertainty.join('\n')).toMatch(/controlled fixture/);
    expect(r.uncertainty.join('\n')).toMatch(/not fiat delivery/);
    expect(r.issuerAssertions.policyDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(r.issuerAssertions.coverage?.complete).toBe(true);
    // it names the exception report it was issued with
    const report = w.recon.report(s.intent.id, r.issuedAt)!;
    expect(r.exceptionReportId).toBe(report.reportId);
    // once a recovery exists, the report never recommends proposing another
    expect(report.resolution).toMatchObject({ recommendedAction: 'NONE', recoveryState: 'FINAL_CONFIRMED' });
    expect(reportIdValid(report)).toBe(true);
  });

  it('each approval claims the provider with its own random key, never the shared recovery key', async () => {
    w = await World.create();
    const s = await recovered(w);
    await w.recon.execute(s.intent.id);
    const r = w.recon.receipt(s.intent.id)!.receipt;
    expect(r.issuerAssertions.claimKey).toMatch(/^[0-9a-f]{64}$/);
    expect(r.issuerAssertions.claimKey).not.toBe(r.issuerAssertions.idempotencyKey);
    expect(r.providerAcknowledgement?.statement.claimKey).toBe(r.issuerAssertions.claimKey);
  });

  it('the receipt binds the obligation as proposed, not the intent record as it is now', async () => {
    w = await World.create();
    const s = await recovered(w);
    await w.recon.execute(s.intent.id);
    const before = w.recon.receipt(s.intent.id)!.receipt;
    // the local copy of the provider record changes after the fact (a later refresh, an edit, a bad restore)
    w.store.db.run(
      'UPDATE intents SET expected_stroops = ?, destination = ? WHERE id = ?',
      99n,
      w.customer.publicKey,
      s.intent.id,
    );
    const after = w.recon.receipt(s.intent.id)!.receipt;
    expect(after.obligation).toEqual(before.obligation);
    expect(after.obligation.amountStroops).toBe(25_000_000n);
    expect(after.bindings).toEqual(before.bindings);
    const rec = w.store.getRecovery(s.intent.id)!;
    expect(after.bindings.approvalDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(after.chainFacts.inbound.ledger).toBeGreaterThan(0);
    expect(rec.proposalPayload).toContain(after.obligation.recipient);
  });

  it('an acknowledgement from an unpinned signer is not stored and the receipt says so', async () => {
    w = await World.create();
    w.config = { ...w.config, providerSigningKey: generateWallet().publicKey };
    w.recon = w.newReconciler();
    const s = await recovered(w);
    // (post-takeover R12: before, the provider was still recorded as completed on this statement; it no longer is)
    expect(await w.recon.execute(s.intent.id)).toMatchObject({
      status: 'CONFIRMED',
      providerCompleted: false,
    });
    expect(w.store.getRecovery(s.intent.id)?.providerCompletedAt).toBeNull();
    expect(w.store.acknowledgementStatus(s.intent.id)).toMatchObject({
      deadLetter: true,
      last: { outcome: 'invalid', code: 'UNEXPECTED_SIGNER' },
    });
    const r = w.recon.receipt(s.intent.id)!.receipt;
    expect(r.providerAcknowledgement).toBeNull();
    expect(r.disposition).toBe('CHAIN_CONFIRMED_ACK_PENDING');
    expect(r.uncertainty.join('\n')).toMatch(/has not acknowledged/);
  });

  it('a stored acknowledgement cannot be replaced afterwards', async () => {
    w = await World.create();
    const s = await recovered(w);
    await w.recon.execute(s.intent.id);
    expect(() =>
      w.store.db.run("UPDATE recoveries SET provider_ack_attestation='{}' WHERE intent_id=?", s.intent.id),
    ).toThrow(/immutable/);
  });

  it('an approved recovery that has not run is PENDING, with no outbound chain fact', async () => {
    w = await World.create();
    const s = await recovered(w);
    const r = w.recon.receipt(s.intent.id)!.receipt;
    expect(r.disposition).toBe('PENDING');
    expect(r.chainFacts.outbound).toBeNull();
    expect(r.providerAcknowledgement).toBeNull();
  });

  it('without an issuer key the receipt is unsigned and does not verify as signed', async () => {
    w = await World.create();
    const { issuerSecret: _drop, ...rest } = w.config;
    w.config = rest;
    w.recon = w.newReconciler();
    const s = await recovered(w);
    await w.recon.execute(s.intent.id);
    const signed = w.recon.receipt(s.intent.id)!;
    expect(signed.issuer).toBeNull();
    expect(verifyReceiptSignature(signed)).toBe(false);
    expect(receiptIdValid(signed.receipt)).toBe(true);
  });
});

describe('exception report from the runner', () => {
  it('reports a missed payment with its candidate, coverage and recommended action; the shared view hides references', async () => {
    w = await World.create();
    const s = await w.createIntent('1.2500000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan();
    const r = w.recon.report(s.intent.id)!;
    expect(reportIdValid(r)).toBe(true);
    expect(r.finding).toMatchObject({ classification: 'MATCHED', proposal: true });
    expect(r.ledger.candidates).toHaveLength(1);
    expect(r.ledger.coverage?.complete).toBe(true);
    expect(r.provider.currentInThisRefresh).toBe(true);
    expect(r.resolution.recommendedAction).toBe('PROPOSE_RECOVERY');
    const text = canonicalJson(shareReport(r).shared);
    expect(text).not.toContain(s.intent.externalId);
    expect(text).not.toContain(s.intent.id);
  });

  it('an intent the latest refresh did not confirm is reported as possibly out of date', async () => {
    w = await World.create();
    const s = await w.createIntent('1.2500000');
    await w.recon.scan();
    w.t += 1000;
    w.store.setCheckpoint(`provider-refresh:${w.client.scope}`, new Date(w.t).toISOString());
    const r = w.recon.report(s.intent.id)!;
    expect(r.provider.currentInThisRefresh).toBe(false);
    expect(r.uncertainty.join('\n')).toMatch(/not confirmed in the latest refresh/);
  });
});
