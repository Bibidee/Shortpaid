// Signed statements. A signature authenticates WHO made a statement and that it is unchanged; it never proves the
// statement is true. Receipts keep signed statements apart from ledger facts for that reason.
import { canonicalJson, sha256Hex } from '@shortpaid/core';
import { Keypair } from '@stellar/stellar-sdk';

/** Every signed statement names its purpose, so a signature for one purpose cannot be replayed as another. */
export const DOMAINS = {
  providerAcknowledgement: 'shortpaid:provider-acknowledgement:v1',
  receiptIssuer: 'shortpaid:resolution-receipt-issuer:v1',
  reportIssuer: 'shortpaid:exception-report-issuer:v1',
} as const;
export type Domain = (typeof DOMAINS)[keyof typeof DOMAINS];

export interface Attestation<T = unknown> {
  domain: Domain;
  /** ed25519 public key of the signer, Stellar strkey form (G...) */
  signer: string;
  statement: T;
  /** base64 ed25519 signature over signingPayload(domain, statement) */
  signature: string;
}

/** The exact bytes that are signed: sha256 over "<domain>\n<canonical JSON of the statement>". */
export function signingPayload(domain: string, statement: unknown): Buffer {
  return Buffer.from(sha256Hex(`${domain}\n${canonicalJson(statement)}`), 'hex');
}

export function attest<T>(domain: Domain, statement: T, secret: string): Attestation<T> {
  const kp = Keypair.fromSecret(secret);
  return {
    domain,
    signer: kp.publicKey(),
    statement,
    signature: Buffer.from(kp.sign(signingPayload(domain, statement))).toString('base64'),
  };
}

/** True only if the signature is valid for this domain, statement and signer. */
export function verifyAttestation(a: Attestation, expectedDomain: Domain): boolean {
  if (a.domain !== expectedDomain) return false;
  try {
    return Keypair.fromPublicKey(a.signer).verify(
      signingPayload(a.domain, a.statement),
      Buffer.from(a.signature, 'base64'),
    );
  } catch {
    return false;
  }
}
