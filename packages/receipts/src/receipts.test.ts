import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { canonicalJson, type DetectionPolicy } from '@shortpaid/core';
import {
  DOMAINS,
  attest,
  buildExceptionReport,
  finalizeReceipt,
  openCommitment,
  receiptIdValid,
  reportIdValid,
  shareReport,
  signReceipt,
  signingPayload,
  verifyAttestation,
  verifyReceiptSignature,
  type ReportInput,
  type ReceiptV1,
} from './index.ts';

// Test-only keys derived from fixed seeds. They never hold funds on any network.
const ISSUER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const PROVIDER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2));
const OTHER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3));

const DEST = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const SENDER = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

const policy: DetectionPolicy = {
  schema: 'shortpaid.detection-policy/1',
  name: 'vector-policy',
  providerScope: 'fixture',
  network: 'testnet',
  graceMs: 10_000,
  calibration: { method: 'controlled-fixture', samplesMs: [0, 2000, 4000], source: 'test vector' },
};

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    providerScope: 'fixture',
    network: 'testnet',
    privateRefs: { intentId: 'int-1', externalId: 'ext-abc', recipient: SENDER },
    expected: {
      asset: { type: 'native' },
      amountStroops: 25_000_000n,
      destination: DEST,
      memo: { type: 'text', value: 'sp-abc' },
      createdAt: '2026-12-01T00:00:00.000Z',
      expiryAt: '2026-12-01T01:00:00.000Z',
    },
    provider: {
      state: 'pending_sender',
      version: 1,
      observedAt: '2026-12-01T00:05:00.000Z',
      currentInThisRefresh: true,
    },
    verdict: {
      classification: 'MATCHED',
      reason: null,
      hold: null,
      proposal: true,
      operationIds: ['100'],
      evidenceDigest: 'e'.repeat(64),
      policyVersion: 'vector-policy#0000000000000000',
    },
    candidates: [
      {
        operationId: '100',
        txHash: 'a'.repeat(64),
        network: 'testnet',
        type: 'payment',
        source: SENDER,
        destination: DEST,
        asset: { type: 'native' },
        amountStroops: 25_000_000n,
        memo: { type: 'text', value: 'sp-abc' },
        success: true,
        closedAt: '2026-12-01T00:01:00.000Z',
        ledger: 42,
      },
    ],
    coverage: { complete: true, latestLedger: 50, toCursor: '100', observedAt: '2026-12-01T00:05:00.000Z' },
    policy,
    capabilities: ['observe.list', 'observe.get', 'observe.version', 'resolve.claim', 'resolve.acknowledge'],
    generatedAt: '2026-12-01T00:05:01.000Z',
    ...over,
  };
}

function receiptBody(): Omit<ReceiptV1, 'receiptId'> {
  return {
    schema: 'shortpaid.resolution-receipt/1',
    scope: {
      network: 'testnet',
      providerScope: 'fixture',
      providerKind: 'controlled-fixture',
      payoutKind: 'testnet-xlm-proxy',
    },
    exceptionReportId: null,
    obligation: { amountStroops: 25_000_000n, asset: { type: 'native' }, destination: DEST, memo: 'sp-abc' },
    chainFacts: {
      inbound: { operationId: '100', txHash: 'a'.repeat(64) },
      outbound: {
        txHash: 'b'.repeat(64),
        from: DEST,
        to: SENDER,
        asset: { type: 'native' },
        amountStroops: 25_000_000n,
        memoText: 'sp:0123456789abcdef',
      },
    },
    issuerAssertions: {
      recoveryState: 'FINAL_CONFIRMED',
      idempotencyKey: 'c'.repeat(64),
      evidenceDigest: 'e'.repeat(64),
      policyDigest: 'd'.repeat(64),
      policyVersion: 'vector-policy#0000000000000000',
      coverage: { complete: true, latestLedger: 50, observedAt: '2026-12-01T00:05:00.000Z' },
      approvedBy: 'operator',
      approvedAt: '2026-12-01T00:06:00.000Z',
      approvalNotAfter: '2026-12-01T00:21:00.000Z',
    },
    providerAcknowledgement: null,
    disposition: 'CHAIN_CONFIRMED_ACK_PENDING',
    uncertainty: [],
    verification: 'test',
    source: { revision: 'test', schemas: ['shortpaid.resolution-receipt/1'] },
    issuedAt: '2026-12-01T00:07:00.000Z',
  };
}

describe('signed statements', () => {
  it('signs over sha256("<domain>\\n<canonical JSON>") and verifies only for that domain', () => {
    const statement = { b: 2, a: 1n };
    // computed independently of the library: key order and bigint encoding are part of the format
    expect(signingPayload('d', statement).toString('hex')).toBe(
      createHash('sha256').update('d\n{"a":"1","b":2}').digest('hex'),
    );
    const a = attest(DOMAINS.providerAcknowledgement, statement, PROVIDER.secret());
    expect(a.signer).toBe(PROVIDER.publicKey());
    expect(verifyAttestation(a, DOMAINS.providerAcknowledgement)).toBe(true);
    // the same signature cannot be replayed under another purpose
    expect(verifyAttestation({ ...a, domain: DOMAINS.receiptIssuer }, DOMAINS.receiptIssuer)).toBe(false);
    expect(verifyAttestation(a, DOMAINS.receiptIssuer)).toBe(false);
    // any change to the statement or the claimed signer breaks it
    expect(verifyAttestation({ ...a, statement: { b: 3, a: 1n } }, DOMAINS.providerAcknowledgement)).toBe(
      false,
    );
    expect(verifyAttestation({ ...a, signer: OTHER.publicKey() }, DOMAINS.providerAcknowledgement)).toBe(
      false,
    );
    expect(verifyAttestation({ ...a, signer: 'not-a-key' }, DOMAINS.providerAcknowledgement)).toBe(false);
  });

  it('is deterministic (ed25519) so a pinned vector can be re-checked by another implementation', () => {
    const a = attest(DOMAINS.providerAcknowledgement, { x: 'y' }, PROVIDER.secret());
    const b = attest(DOMAINS.providerAcknowledgement, { x: 'y' }, PROVIDER.secret());
    expect(a.signature).toBe(b.signature);
    expect(signingPayload(DOMAINS.providerAcknowledgement, { x: 'y' }).toString('hex')).toMatchInlineSnapshot(
      `"c6329c58ee46b4f32a15262a1f9114aa1b2fd7826b6c1c69a9fd006a872bc728"`,
    );
  });
});

describe('exception report (shortpaid.exception-report/1)', () => {
  it('has a content-derived id that detects any change', () => {
    const r = buildExceptionReport(input());
    expect(reportIdValid(r)).toBe(true);
    expect(r.reportId).toMatchInlineSnapshot(
      `"112fcd83cb43040f0602590d2d044b7b667276bcda73069d7c23c69b06b03487"`,
    );
    const tampered = structuredClone(r);
    tampered.ledger.candidates[0]!.amountStroops = 25_000_001n;
    expect(reportIdValid(tampered)).toBe(false);
    const tampered2 = structuredClone(r);
    tampered2.resolution.recommendedAction = 'NONE';
    expect(reportIdValid(tampered2)).toBe(false);
  });

  it('recommends recovery only when matched, past grace, calibrated and the provider offers a claim', () => {
    expect(buildExceptionReport(input()).resolution.recommendedAction).toBe('PROPOSE_RECOVERY');
    expect(
      buildExceptionReport(input({ capabilities: ['observe.list', 'observe.get'] })).resolution
        .recommendedAction,
    ).toBe('ESCALATE_TO_PROVIDER');
    expect(
      buildExceptionReport(input({ policy: { ...policy, calibration: null } })).resolution.recommendedAction,
    ).toBe('ESCALATE_TO_PROVIDER');
    const v = input().verdict;
    expect(
      buildExceptionReport(input({ verdict: { ...v, proposal: false, hold: 'WITHIN_GRACE' } })).resolution
        .recommendedAction,
    ).toBe('WAIT_FOR_GRACE');
    expect(
      buildExceptionReport(
        input({
          verdict: { ...v, classification: 'REVIEW', reason: 'AMBIGUOUS_ONE_TO_MANY', proposal: false },
        }),
      ).resolution.recommendedAction,
    ).toBe('OPERATOR_REVIEW');
    expect(
      buildExceptionReport(
        input({
          verdict: {
            ...v,
            classification: 'INCONCLUSIVE',
            reason: 'LEDGER_COVERAGE_INCOMPLETE',
            proposal: false,
          },
        }),
      ).resolution.recommendedAction,
    ).toBe('REFRESH_EVIDENCE');
  });

  it('states what it cannot establish', () => {
    const r = buildExceptionReport(
      input({
        coverage: {
          complete: false,
          latestLedger: 50,
          toCursor: '9',
          observedAt: '2026-12-01T00:05:00.000Z',
        },
        provider: { ...input().provider, currentInThisRefresh: false },
      }),
    );
    expect(r.uncertainty.join('\n')).toMatch(/did not reach the end/);
    expect(r.uncertainty.join('\n')).toMatch(/not confirmed in the latest refresh/);
    expect(r.uncertainty.join('\n')).toMatch(/different detection policy/);
    expect(r.uncertainty.join('\n')).toMatch(/not a guarantee/);
  });

  it('shares an allowlisted projection: private references become salted commitments', () => {
    const r = buildExceptionReport(input());
    let n = 0;
    const { shared, salts } = shareReport(r, (k) => new Uint8Array(k).fill(++n));
    const text = canonicalJson(shared);
    for (const secret of ['int-1', 'ext-abc']) expect(text).not.toContain(secret);
    expect(text).not.toContain('privateRefs');
    expect(text).not.toContain('observedAt":"2026-12-01T00:05:00.000Z","state'); // provider observation time omitted
    expect(shared.sourceReportId).toBe(r.reportId);
    expect(openCommitment(shared, 'externalId', 'ext-abc', salts.externalId!)).toBe(true);
    expect(openCommitment(shared, 'externalId', 'ext-abd', salts.externalId!)).toBe(false);
    expect(openCommitment(shared, 'externalId', 'ext-abc', '00'.repeat(32))).toBe(false);
    // fields that are not on the allowlist never reach the projection, even if a report object carries them
    const withExtra = {
      ...r,
      internalNote: 'do-not-share',
      obligation: { ...r.obligation, crm: 'secret-crm' },
    };
    const t2 = canonicalJson(shareReport(withExtra as typeof r).shared);
    expect(t2).not.toContain('do-not-share');
    expect(t2).not.toContain('secret-crm');
  });

  it('uses fresh random salts, so equal values do not produce linkable commitments', () => {
    const r = buildExceptionReport(input());
    const a = shareReport(r).shared.obligation.privateRefCommitments;
    const b = shareReport(r).shared.obligation.privateRefCommitments;
    expect(a.externalId).not.toBe(b.externalId);
  });
});

describe('resolution receipt, historical schema shortpaid.resolution-receipt/1', () => {
  it('has a content-derived id and an issuer signature that both detect tampering', () => {
    const r = finalizeReceipt<ReceiptV1>(receiptBody());
    expect(receiptIdValid(r)).toBe(true);
    expect(r.receiptId).toMatchInlineSnapshot(
      `"fb11cecfb61f9a527337369d4cb7a40dbbaa93a8de163f863e7eb4a401cda5e0"`,
    );
    const s = signReceipt(r, ISSUER.secret());
    expect(s.issuer?.signer).toBe(ISSUER.publicKey());
    expect(verifyReceiptSignature(s)).toBe(true);

    const changed = structuredClone(s);
    changed.receipt.chainFacts.outbound!.to = DEST;
    expect(receiptIdValid(changed.receipt)).toBe(false);
    expect(verifyReceiptSignature(changed)).toBe(false);

    // re-signing with another key verifies as a signature, but under a different signer: origin, not truth
    const other = signReceipt(r, OTHER.secret());
    expect(verifyReceiptSignature(other)).toBe(true);
    expect(other.issuer?.signer).not.toBe(ISSUER.publicKey());
    expect(verifyReceiptSignature({ ...s, issuer: { ...s.issuer!, signer: OTHER.publicKey() } })).toBe(false);
  });

  it('an unsigned receipt is reported as unsigned, never as verified', () => {
    const s = signReceipt(finalizeReceipt<ReceiptV1>(receiptBody()), null);
    expect(s.issuer).toBeNull();
    expect(verifyReceiptSignature(s)).toBe(false);
  });

  it('carries the provider acknowledgement as a separately signed statement', () => {
    const ack = attest(
      DOMAINS.providerAcknowledgement,
      {
        providerScope: 'fixture',
        intentId: 'int-1',
        claimKey: 'c'.repeat(64),
        payoutTxHash: 'b'.repeat(64),
        state: 'completed',
        version: 3,
        acknowledgedAt: '2026-12-01T00:06:30.000Z',
      },
      PROVIDER.secret(),
    );
    const r = finalizeReceipt<ReceiptV1>({
      ...receiptBody(),
      providerAcknowledgement: ack,
      disposition: 'RESOLVED',
    });
    expect(receiptIdValid(r)).toBe(true);
    expect(verifyAttestation(r.providerAcknowledgement!, DOMAINS.providerAcknowledgement)).toBe(true);
  });
});
