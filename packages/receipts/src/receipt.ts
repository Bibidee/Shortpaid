// The resolution receipt (schema shortpaid.resolution-receipt/1): what can be verified about one recovery, with
// every claim labelled by how it can be checked. Ledger facts can be re-read by anyone; provider statements are
// signed (origin, not truth); Shortpaid's own records (approval, policy) are assertions of the issuer.
import { canonicalJson, sha256Hex, type Asset, type Network } from '@shortpaid/core';
import { DOMAINS, signingPayload, type Attestation } from './attest.ts';
import { Keypair } from '@stellar/stellar-sdk';

export const RECEIPT_SCHEMA = 'shortpaid.resolution-receipt/1';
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

export interface Receipt {
  schema: typeof RECEIPT_SCHEMA;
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

export interface SignedReceipt {
  receipt: Receipt;
  /** ed25519 signature of the issuer over signingPayload(receiptIssuer domain, receipt); null = unsigned */
  issuer: { signer: string; signature: string } | null;
}

function idOf(body: unknown): string {
  return sha256Hex(`${RECEIPT_ID_DOMAIN}\n${canonicalJson(body)}`);
}

export function finalizeReceipt(body: Omit<Receipt, 'receiptId'>): Receipt {
  return { receiptId: idOf(body), ...body };
}

export function receiptIdValid(r: Receipt): boolean {
  const { receiptId, ...body } = r;
  return idOf(body) === receiptId;
}

export function signReceipt(r: Receipt, issuerSecret: string | null): SignedReceipt {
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

export function verifyReceiptSignature(s: SignedReceipt): boolean {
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
