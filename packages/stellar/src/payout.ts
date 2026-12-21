import { formatStroops, sha256Hex, toHex } from '@shortpaid/core';
import { Account, Asset, BASE_FEE, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { HorizonError, TESTNET_PASSPHRASE, type HorizonClient } from './horizon.ts';

export interface Wallet {
  publicKey: string;
  secret: string;
}

export function generateWallet(): Wallet {
  const kp = Keypair.random();
  return { publicKey: kp.publicKey(), secret: kp.secret() };
}

export function publicKeyOf(secret: string): string {
  return Keypair.fromSecret(secret).publicKey();
}

export async function loadSequence(h: HorizonClient, account: string): Promise<string> {
  const { status, json } = await h.get(`/accounts/${encodeURIComponent(account)}`);
  const seq = (json as { sequence?: string } | null)?.sequence;
  if (status !== 200 || typeof seq !== 'string')
    throw new HorizonError('bad_response', `cannot load account ${account}`, status);
  return seq;
}

export interface BuiltPayout {
  xdr: string;
  /** transaction hash (what Horizon indexes) */
  txHash: string;
  envelopeHash: string;
  /** unix seconds after which the transaction can no longer be included */
  maxTime: number;
  sequence: string;
}

export interface PayoutSpec {
  secret: string;
  destination: string;
  amountStroops: bigint;
  memoText: string;
  /** current on-chain sequence of the source account (the built tx uses sequence + 1) */
  currentSequence: string;
  validForSeconds: number;
  nowSeconds: number;
  passphrase?: string;
  fee?: string;
}

/** Build and sign one native-XLM payment with explicit time bounds. Pure: no network access. */
export function buildPayout(p: PayoutSpec): BuiltPayout {
  const kp = Keypair.fromSecret(p.secret);
  const maxTime = p.nowSeconds + p.validForSeconds;
  const tx = new TransactionBuilder(new Account(kp.publicKey(), p.currentSequence), {
    fee: p.fee ?? String(Number(BASE_FEE) * 10),
    networkPassphrase: p.passphrase ?? TESTNET_PASSPHRASE,
    timebounds: { minTime: 0, maxTime },
  })
    .addOperation(
      Operation.payment({
        destination: p.destination,
        asset: Asset.native(),
        amount: formatStroops(p.amountStroops),
      }),
    )
    .addMemo(Memo.text(p.memoText))
    .build();
  tx.sign(kp);
  const xdr = tx.toXDR();
  return { xdr, txHash: toHex(tx.hash()), envelopeHash: sha256Hex(xdr), maxTime, sequence: tx.sequence };
}

export type SubmitResult =
  | { status: 'success'; hash: string; ledger: number }
  | { status: 'rejected'; codes: string[] }
  | { status: 'unknown'; reason: string };

/** Submit the exact stored envelope once. Anything that is not a clean answer is `unknown`: look the hash up. */
export async function submitEnvelope(h: HorizonClient, xdr: string): Promise<SubmitResult> {
  try {
    const { status, json } = await h.postTransaction(xdr);
    const j = json as {
      hash?: string;
      ledger?: number;
      successful?: boolean;
      extras?: { result_codes?: { transaction?: string; operations?: string[] } };
      title?: string;
    } | null;
    if (status === 200 && j?.hash) return { status: 'success', hash: j.hash, ledger: Number(j.ledger) };
    if (status === 400 && j?.extras?.result_codes) {
      const rc = j.extras.result_codes;
      return { status: 'rejected', codes: [rc.transaction ?? '', ...(rc.operations ?? [])].filter(Boolean) };
    }
    return { status: 'unknown', reason: `HTTP ${status}${j?.title ? ' ' + j.title : ''}` };
  } catch (e) {
    return { status: 'unknown', reason: (e as Error).message };
  }
}

export interface MultiPaymentSpec {
  secret: string;
  payments: { destination: string; amountStroops: bigint }[];
  memoText: string;
  currentSequence: string;
  validForSeconds: number;
  nowSeconds: number;
  passphrase?: string;
  fee?: string;
}

/**
 * Test-traffic helper (customer side, used by demo scripts only): one signed transaction carrying several native
 * payment operations that share the transaction's single memo.
 */
export function buildMultiPayment(p: MultiPaymentSpec): BuiltPayout {
  const kp = Keypair.fromSecret(p.secret);
  const maxTime = p.nowSeconds + p.validForSeconds;
  const b = new TransactionBuilder(new Account(kp.publicKey(), p.currentSequence), {
    fee: p.fee ?? String(Number(BASE_FEE) * 10 * p.payments.length),
    networkPassphrase: p.passphrase ?? TESTNET_PASSPHRASE,
    timebounds: { minTime: 0, maxTime },
  });
  for (const pay of p.payments)
    b.addOperation(
      Operation.payment({
        destination: pay.destination,
        asset: Asset.native(),
        amount: formatStroops(pay.amountStroops),
      }),
    );
  const tx = b.addMemo(Memo.text(p.memoText)).build();
  tx.sign(kp);
  const xdr = tx.toXDR();
  return { xdr, txHash: toHex(tx.hash()), envelopeHash: sha256Hex(xdr), maxTime, sequence: tx.sequence };
}

export interface EnvelopeExpectation {
  passphrase: string;
  source: string;
  destination: string;
  amountStroops: bigint;
  memoText: string;
  txHash: string;
  envelopeHash: string;
}

/**
 * Decode a stored envelope and check it is exactly the approved payout, on the expected network, with the recorded
 * hashes (takeover review §11). Returns the list of differences; empty means it may be (re)submitted.
 * Pure: no network access. A decoding failure is reported as a difference, never as a pass.
 */
export function inspectEnvelope(xdr: string, e: EnvelopeExpectation): string[] {
  const bad: string[] = [];
  if (sha256Hex(xdr) !== e.envelopeHash) bad.push('envelope bytes differ from the stored envelope hash');
  let tx;
  try {
    tx = TransactionBuilder.fromXDR(xdr, e.passphrase);
  } catch (err) {
    return [...bad, `envelope does not decode for this network: ${(err as Error).message}`];
  }
  if (!('operations' in tx) || 'innerTransaction' in tx) return [...bad, 'not a plain transaction'];
  if (toHex(tx.hash()) !== e.txHash)
    bad.push('transaction hash differs (wrong network or altered transaction)');
  if (tx.source !== e.source) bad.push('source account differs');
  if (tx.operations.length !== 1) bad.push(`${tx.operations.length} operations, expected exactly 1`);
  const op = tx.operations[0];
  if (op?.type !== 'payment') bad.push('operation is not a payment');
  else {
    if (op.source !== undefined && op.source !== e.source) bad.push('operation source differs');
    if (op.destination !== e.destination) bad.push('destination differs');
    if (!op.asset.isNative()) bad.push('asset is not native XLM');
    if (op.amount !== formatStroops(e.amountStroops)) bad.push(`amount ${op.amount} differs`);
  }
  const memo = tx.memo.value;
  const memoText = memo instanceof Uint8Array ? Buffer.from(memo).toString('utf8') : String(memo);
  if (tx.memo.type !== 'text' || memoText !== e.memoText) bad.push('memo differs');
  const verified = tx.signatures.some((s) => {
    try {
      // the SDK decorates signatures differently across versions: an XDR struct (signature()), plain bytes, or a
      // Signature wrapper holding its bytes in `value`
      const raw = (s as unknown as { signature: unknown }).signature;
      const v = typeof raw === 'function' ? (raw as () => unknown).call(s) : raw;
      const sig = v instanceof Uint8Array ? v : (v as { value: Uint8Array }).value;
      return Keypair.fromPublicKey(e.source).verify(tx.hash(), Buffer.from(sig));
    } catch {
      return false;
    }
  });
  if (!verified) bad.push('no valid signature from the source account');
  return bad;
}
