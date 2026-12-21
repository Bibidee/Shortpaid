// The resolution receipt: what can be verified about one recovery, with every claim labelled by how it can be checked.
// Ledger facts can be re-read by anyone; provider statements are signed (origin, not truth); Shortpaid's own records
// (approval, policy) are assertions of the issuer.
//
// Schema history:
//   shortpaid.resolution-receipt/1  (2026-12-21, SP-RECEIPT-1) obligation read from the current intent row, memo value
//                                   only, no bindings to the stored proposal/approval. Still verifiable.
//   shortpaid.resolution-receipt/2  obligation taken from the immutable proposal snapshot, memo type and recipient
//                                   declared, digests of the stored proposal and approval, settlement ledgers, and the
//                                   signed-but-unsettled envelope when the outcome is open.
import { canonicalJson, sha256Hex, type Asset, type Memo, type Network } from '@shortpaid/core';
import { DOMAINS, signingPayload, type Attestation } from './attest.ts';
import { Keypair } from '@stellar/stellar-sdk';

export const RECEIPT_SCHEMA = 'shortpaid.resolution-receipt/2';
export const RECEIPT_SCHEMA_V1 = 'shortpaid.resolution-receipt/1';
const RECEIPT_ID_DOMAIN = 'shortpaid:resolution-receipt:v1';

export type Disposition =
  /** payout confirmed on the ledger and acknowledged by the provider */
  | 'RESOLVED'
  /** payout confirmed on the ledger; the provider has not (yet) acknowledged it */
  | 'CHAIN_CONFIRMED_ACK_PENDING'
  /** an envelope exists and its outcome is not yet established */
  | 'OUTCOME_UNRESOLVED'
  /** stopped for an operator; whether money moved is stated in uncertainty */
  | 'REVIEW'
  /** refused or revoked before anything was sent */
  | 'NOT_EXECUTED'
  /** proposed or approved, nothing sent yet */
  | 'PENDING';

export interface ProviderAcknowledgementStatement {
  providerScope: string;
  intentId: string;
  claimKey: string;
  payoutTxHash: string;
  state: string;
  version: number;
  acknowledgedAt: string;
}

/** Version 1, kept so historical receipts (evidence/receipts/receipt-20261221T083520Z) can still be read. */
export interface ReceiptV1 {
  schema: typeof RECEIPT_SCHEMA_V1;
  receiptId: string;
  /** what kind of system produced this: never mistake a fixture or a testnet proxy for a real provider or payout */
  scope: {
    network: Network;
    providerScope: string;
    providerKind: 'controlled-fixture' | 'independent';
    payoutKind: 'testnet-xlm-proxy';
  };
  exceptionReportId: string | null;
  obligation: { amountStroops: bigint; asset: Asset; destination: string; memo: string };
  /** re-checkable on the public ledger by anyone */
  chainFacts: {
    inbound: { operationId: string; txHash: string | null };
    outbound: {
      txHash: string;
      from: string;
      to: string;
      asset: Asset;
      amountStroops: bigint;
      memoText: string;
    } | null;
  };
  /** Shortpaid's own records: assertions of the receipt issuer, not independently verifiable */
  issuerAssertions: {
    recoveryState: string;
    idempotencyKey: string;
    evidenceDigest: string | null;
    policyDigest: string | null;
    policyVersion: string | null;
    coverage: { complete: boolean; latestLedger: number; observedAt: string } | null;
    approvedBy: string | null;
    approvedAt: string | null;
    approvalNotAfter: string | null;
  };
  /** the provider's signed statement, if it gave one (authenticates the provider's statement, not its truth) */
  providerAcknowledgement: Attestation<ProviderAcknowledgementStatement> | null;
  disposition: Disposition;
  uncertainty: string[];
  verification: string;
  source: { revision: string; schemas: string[] };
  issuedAt: string;
}

/** The state of the recovery a disposition may be issued for (the verifier checks the same table). */
export const DISPOSITION_STATES: Record<Disposition, readonly string[]> = {
  RESOLVED: ['FINAL_CONFIRMED'],
  CHAIN_CONFIRMED_ACK_PENDING: ['FINAL_CONFIRMED'],
  OUTCOME_UNRESOLVED: ['SUBMISSION_PENDING', 'UNKNOWN_OUTCOME', 'RECONCILE'],
  REVIEW: ['REVIEW'],
  NOT_EXECUTED: ['REVOKED'],
  PENDING: ['PROPOSED', 'AUTHORIZED'],
};

export interface Receipt {
  schema: typeof RECEIPT_SCHEMA;
  receiptId: string;
  scope: {
    network: Network;
    providerScope: string;
    providerKind: 'controlled-fixture' | 'independent';
    payoutKind: 'testnet-xlm-proxy';
  };
  exceptionReportId: string | null;
  /** the obligation as recorded in the proposal when it was made; later provider edits do not change it */
  obligation: {
    /** sha256 of {v:'shortpaid-obligation-1', network, operationId}: the inbound payment this receipt is about */
    key: string;
    intentId: string;
    externalId: string;
    amountStroops: bigint;
    asset: Asset;
    destination: string;
    memo: Memo;
    /** who the recovery pays */
    recipient: string;
    providerVersion: number;
  };
  /** sha256 of the stored, immutable records this receipt was derived from */
  bindings: {
    /** how the payout memo is derived: from the obligation key, or (approvals before 2026-12-21) the recovery key */
    memoRule: 'obligation-1' | 'recovery-key-1';
    proposalDigest: string;
    approvalDigest: string | null;
  };
  chainFacts: {
    inbound: { operationId: string; txHash: string | null; ledger: number | null };
    outbound: {
      txHash: string;
      from: string;
      to: string;
      asset: Asset;
      amountStroops: bigint;
      memoText: string;
    } | null;
    /** a signed envelope whose outcome is not established when the receipt is issued */
    openEnvelope: { txHash: string; validUntil: string | null } | null;
  };
  issuerAssertions: ReceiptV1['issuerAssertions'] & {
    /** the key the provider intent was claimed with (the recovery key for approvals before 2026-12-21) */
    claimKey: string;
  };
  providerAcknowledgement: Attestation<ProviderAcknowledgementStatement> | null;
  disposition: Disposition;
  uncertainty: string[];
  verification: string;
  source: { revision: string; schemas: string[] };
  issuedAt: string;
}

export const digestOf = (storedJson: string): string => sha256Hex(storedJson);

export interface SignedReceipt<R extends Receipt | ReceiptV1 = Receipt> {
  receipt: R;
  /** ed25519 signature of the issuer over signingPayload(receiptIssuer domain, receipt); null = unsigned */
  issuer: { signer: string; signature: string } | null;
}

function idOf(body: unknown): string {
  return sha256Hex(`${RECEIPT_ID_DOMAIN}\n${canonicalJson(body)}`);
}

export function finalizeReceipt<R extends Receipt | ReceiptV1 = Receipt>(body: Omit<R, 'receiptId'>): R {
  return { receiptId: idOf(body), ...body } as R;
}

export function receiptIdValid(r: Receipt | ReceiptV1): boolean {
  const { receiptId, ...body } = r;
  return idOf(body) === receiptId;
}

export function signReceipt<R extends Receipt | ReceiptV1>(
  r: R,
  issuerSecret: string | null,
): SignedReceipt<R> {
  if (!issuerSecret) return { receipt: r, issuer: null };
  const kp = Keypair.fromSecret(issuerSecret);
  return {
    receipt: r,
    issuer: {
      signer: kp.publicKey(),
      signature: Buffer.from(kp.sign(signingPayload(DOMAINS.receiptIssuer, r))).toString('base64'),
    },
  };
}

export function verifyReceiptSignature(s: SignedReceipt<Receipt | ReceiptV1>): boolean {
  if (!s.issuer) return false;
  try {
    return Keypair.fromPublicKey(s.issuer.signer).verify(
      signingPayload(DOMAINS.receiptIssuer, s.receipt),
      Buffer.from(s.issuer.signature, 'base64'),
    );
  } catch {
    return false;
  }
}
