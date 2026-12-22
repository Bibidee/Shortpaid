/* eslint-disable @typescript-eslint/no-explicit-any -- receipts and Horizon JSON are read untyped on purpose: this verifier shares no types or code with the product */
// Independent resolution-receipt verifier (schemas shortpaid.resolution-receipt/1 and /2).
//
//   node scripts/receipt-verify.ts <signed-receipt.json> [--issuer-key G...] [--provider-key G...] [--offline]
//                                  [--horizon <url>] [--max-pages N] [--json]
//
// INDEPENDENCE: this file imports nothing from packages/ and no Stellar SDK. It has its own canonical JSON, its own
// strkey decoding and uses Node's ed25519 and sha256. A third party can read it in one sitting.
//
// What each result means (every claim in the receipt gets exactly one class):
//   CHAIN_VERIFIED        re-read from the public ledger just now and equal to the receipt
//   SIGNATURE_VERIFIED    the named key signed this exact statement: proves WHO said it, not that it is true
//   INTERNALLY_CONSISTENT the receipt agrees with itself (ids, cross-references)
//   ISSUER_ASSERTION      the issuer's own record (approval, policy, coverage); nobody else can check it
//   CONTRADICTED          the ledger or a signature disagrees with the receipt
//   INCOMPLETE            the check could not see everything it needs (e.g. a page budget ran out)
//   UNAVAILABLE           the source could not be read (network, rate limit, testnet reset): NOT a pass
//   UNSUPPORTED           the receipt declares something this verifier does not know how to check
//
// Exit codes: 0 every checkable claim verified · 1 a contradiction or tampering · 3 something unavailable/incomplete
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';

export type ClaimClass =
  | 'CHAIN_VERIFIED'
  | 'SIGNATURE_VERIFIED'
  | 'INTERNALLY_CONSISTENT'
  | 'ISSUER_ASSERTION'
  | 'CONTRADICTED'
  | 'INCOMPLETE'
  | 'UNAVAILABLE'
  | 'UNSUPPORTED';
export interface Claim {
  claim: string;
  class: ClaimClass;
  detail: string;
}

const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const RECEIPT_ID_DOMAIN = 'shortpaid:resolution-receipt:v1';
const ISSUER_DOMAIN = 'shortpaid:resolution-receipt-issuer:v1';
const ACK_DOMAIN = 'shortpaid:provider-acknowledgement:v1';

// ---------------------------------------------------------------- canonical JSON (own implementation)
// Objects: keys sorted by UTF-16 code unit order, undefined members dropped. Numbers/strings/booleans/null as JSON.
// Integers that the issuer held as bigint are already strings in the file.
export function canon(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : canon(x))).join(',') + ']';
  const keys = Object.keys(v as object)
    .filter((k) => (v as any)[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canon((v as any)[k])).join(',') + '}';
}
const sha256 = (s: string | Buffer): Buffer => createHash('sha256').update(s).digest();

// ---------------------------------------------------------------- strkey (G...) -> raw ed25519 public key
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function crc16xmodem(b: Buffer): number {
  let crc = 0;
  for (const byte of b) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
export function decodeAccountId(g: string): Buffer | null {
  if (!/^G[A-Z2-7]{55}$/.test(g)) return null;
  let bits = 0;
  let acc = 0;
  const out: number[] = [];
  for (const ch of g) {
    acc = (acc << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const raw = Buffer.from(out);
  if (raw.length !== 35 || raw[0] !== 6 << 3) return null;
  const body = raw.subarray(0, 33);
  if (crc16xmodem(body) !== raw.readUInt16LE(33)) return null;
  return raw.subarray(1, 33);
}
function ed25519Valid(signer: string, message: Buffer, sigB64: string): boolean {
  const raw = decodeAccountId(signer);
  if (!raw) return false;
  try {
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
      format: 'jwk',
    });
    return edVerify(null, message, key, Buffer.from(sigB64, 'base64'));
  } catch {
    return false;
  }
}
const signingPayload = (domain: string, statement: unknown) => sha256(`${domain}\n${canon(statement)}`);

// ---------------------------------------------------------------- exact amounts, assets, memos
function stroopsOf(decimal: unknown): bigint | null {
  const m = typeof decimal === 'string' ? /^(\d+)\.(\d{7})$/.exec(decimal) : null;
  return m ? BigInt(m[1] as string) * 10_000_000n + BigInt(m[2] as string) : null;
}
const HEX64 = /^[0-9a-f]{64}$/;
const isG = (x: unknown): boolean => typeof x === 'string' && decodeAccountId(x) !== null;
const isStroops = (x: unknown): boolean => typeof x === 'string' && /^[1-9]\d{0,18}$/.test(x);
const isIso = (x: unknown): boolean => typeof x === 'string' && !Number.isNaN(Date.parse(x));
function isAsset(a: any): boolean {
  if (a?.type === 'native') return Object.keys(a).length === 1;
  const len = a?.type === 'credit_alphanum4' ? [1, 4] : a?.type === 'credit_alphanum12' ? [5, 12] : null;
  return (
    !!len &&
    typeof a.code === 'string' &&
    /^[A-Za-z0-9]+$/.test(a.code) &&
    a.code.length >= len[0]! &&
    a.code.length <= len[1]! &&
    isG(a.issuer)
  );
}
/** the asset a Horizon payment record moved, compared exactly (type, code and issuer) */
function assetMismatch(declared: any, op: any): string | null {
  const actual =
    op.asset_type === 'native' ? 'native' : `${op.asset_type}:${op.asset_code}:${op.asset_issuer}`;
  const want =
    declared?.type === 'native' ? 'native' : `${declared?.type}:${declared?.code}:${declared?.issuer}`;
  return actual === want ? null : `asset ${actual}, receipt declares ${want}`;
}
const MEMO_TYPES = ['none', 'text', 'id', 'hash', 'return'];
function memoKey(type: string, value: unknown): string | null {
  const v = typeof value === 'string' ? value : '';
  switch (type) {
    case 'none':
      return 'none';
    case 'text':
      return `text:${v}`;
    case 'id':
      return /^\d{1,20}$/.test(v) ? `id:${BigInt(v)}` : null;
    case 'hash':
    case 'return': {
      const hex = /^[0-9a-fA-F]{64}$/.test(v)
        ? v.toLowerCase()
        : /^[A-Za-z0-9+/]{43}=$/.test(v)
          ? Buffer.from(v, 'base64').toString('hex')
          : null;
      return hex ? `${type}:${hex}` : null;
    }
    default:
      return null;
  }
}
const horizonMemoKey = (tx: any): string | null => memoKey(tx?.memo_type ?? 'none', tx?.memo);

// ---------------------------------------------------------------- receipt structure
const SCHEMA_V1 = 'shortpaid.resolution-receipt/1';
const SCHEMA_V2 = 'shortpaid.resolution-receipt/2';
/** which recovery states each disposition may be issued for */
const DISPOSITION_STATES: Record<string, string[]> = {
  RESOLVED: ['FINAL_CONFIRMED'],
  CHAIN_CONFIRMED_ACK_PENDING: ['FINAL_CONFIRMED'],
  OUTCOME_UNRESOLVED: ['SUBMISSION_PENDING', 'UNKNOWN_OUTCOME', 'RECONCILE'],
  REVIEW: ['REVIEW'],
  NOT_EXECUTED: ['REVOKED'],
  PENDING: ['PROPOSED', 'AUTHORIZED'],
};
/** provider acknowledgement states that mean "the provider records this obligation as completed" */
const ACK_COMPLETED = ['completed'];

/** Every field the verifier relies on, checked for presence and form before any value is trusted. */
function structureProblems(r: any, v: 1 | 2): string[] {
  const p: string[] = [];
  const need = (ok: boolean, what: string) => {
    if (!ok) p.push(what);
  };
  need(typeof r.receiptId === 'string' && HEX64.test(r.receiptId), 'receiptId');
  need(typeof r.scope?.network === 'string', 'scope.network');
  need(typeof r.scope?.providerScope === 'string' && r.scope.providerScope.length > 0, 'scope.providerScope');
  need(['controlled-fixture', 'independent'].includes(r.scope?.providerKind), 'scope.providerKind');
  need(r.scope?.payoutKind === 'testnet-xlm-proxy', 'scope.payoutKind');
  const ob = r.obligation;
  need(isStroops(ob?.amountStroops), 'obligation.amountStroops');
  need(isAsset(ob?.asset), 'obligation.asset');
  need(isG(ob?.destination), 'obligation.destination');
  if (v === 1) need(typeof ob?.memo === 'string', 'obligation.memo');
  else {
    need(HEX64.test(ob?.key ?? ''), 'obligation.key');
    need(['obligation-1', 'recovery-key-1'].includes(r.bindings?.memoRule), 'bindings.memoRule');
    need(typeof ob?.intentId === 'string' && ob.intentId.length > 0, 'obligation.intentId');
    need(typeof ob?.externalId === 'string', 'obligation.externalId');
    need(MEMO_TYPES.includes(ob?.memo?.type) && typeof ob?.memo?.value === 'string', 'obligation.memo');
    need(isG(ob?.recipient), 'obligation.recipient');
    need(Number.isInteger(ob?.providerVersion), 'obligation.providerVersion');
    need(
      typeof r.bindings?.proposalDigest === 'string' && HEX64.test(r.bindings.proposalDigest),
      'bindings.proposalDigest',
    );
    need(
      r.bindings?.approvalDigest === null || HEX64.test(r.bindings?.approvalDigest ?? ''),
      'bindings.approvalDigest',
    );
    const oe = r.chainFacts?.openEnvelope;
    need(
      oe === null || (HEX64.test(oe?.txHash ?? '') && (oe.validUntil === null || isIso(oe.validUntil))),
      'chainFacts.openEnvelope',
    );
  }
  const ib = r.chainFacts?.inbound;
  need(typeof ib?.operationId === 'string' && /^\d+$/.test(ib.operationId), 'chainFacts.inbound.operationId');
  need(ib?.txHash === null || HEX64.test(ib?.txHash ?? ''), 'chainFacts.inbound.txHash');
  const o = r.chainFacts?.outbound;
  if (o !== null)
    need(
      HEX64.test(o?.txHash ?? '') &&
        isG(o?.from) &&
        isG(o?.to) &&
        isAsset(o?.asset) &&
        isStroops(o?.amountStroops) &&
        typeof o?.memoText === 'string' &&
        Buffer.byteLength(o.memoText) <= 28,
      'chainFacts.outbound',
    );
  const ia = r.issuerAssertions;
  need(typeof ia?.recoveryState === 'string', 'issuerAssertions.recoveryState');
  need(HEX64.test(ia?.idempotencyKey ?? ''), 'issuerAssertions.idempotencyKey');
  if (v === 2) need(HEX64.test(ia?.claimKey ?? ''), 'issuerAssertions.claimKey');
  need(Object.keys(DISPOSITION_STATES).includes(r.disposition), 'disposition');
  need(
    Array.isArray(r.uncertainty) && r.uncertainty.every((x: unknown) => typeof x === 'string'),
    'uncertainty',
  );
  need(isIso(r.issuedAt), 'issuedAt');
  const a = r.providerAcknowledgement;
  if (a !== null)
    need(
      typeof a?.signer === 'string' &&
        typeof a?.signature === 'string' &&
        typeof a?.statement?.state === 'string' &&
        typeof a?.statement?.claimKey === 'string' &&
        typeof a?.statement?.payoutTxHash === 'string' &&
        typeof a?.statement?.providerScope === 'string' &&
        typeof a?.statement?.intentId === 'string',
      'providerAcknowledgement',
    );
  return p;
}

/**
 * What the receipt says about itself must hang together before any of it is compared with the ledger: the disposition
 * must be one the recorded recovery state allows, a "resolved" receipt must carry a completed provider statement about
 * this exact payout, and the payout must be the one this obligation and recovery key call for.
 */
function consistencyProblems(r: any, v: 1 | 2): { disposition: string[]; binding: string[] } {
  const d: string[] = [];
  const b: string[] = [];
  const state = r.issuerAssertions.recoveryState;
  const out = r.chainFacts.outbound;
  const ack = r.providerAcknowledgement;
  if (!DISPOSITION_STATES[r.disposition]!.includes(state))
    d.push(`disposition ${r.disposition} cannot be issued while the recovery is ${state}`);
  const paidOut = r.disposition === 'RESOLVED' || r.disposition === 'CHAIN_CONFIRMED_ACK_PENDING';
  if (paidOut && !out) d.push(`${r.disposition} declares no payout`);
  if (!paidOut && out) d.push(`${r.disposition} must not declare a settled payout`);
  const ackCompleted = !!ack && ACK_COMPLETED.includes(ack.statement.state);
  if (r.disposition === 'RESOLVED' && !ack) d.push('RESOLVED without a provider acknowledgement');
  else if (r.disposition === 'RESOLVED' && !ackCompleted)
    d.push(`RESOLVED, but the provider's signed statement says "${ack.statement.state}"`);
  if (r.disposition === 'CHAIN_CONFIRMED_ACK_PENDING' && ackCompleted)
    d.push('says the acknowledgement is pending, but carries a completed one');
  if (ack && !paidOut) d.push(`carries a provider acknowledgement but the disposition is ${r.disposition}`);
  if (['OUTCOME_UNRESOLVED', 'REVIEW'].includes(r.disposition) && r.uncertainty.length === 0)
    d.push(`${r.disposition} states no uncertainty`);
  if (v === 2 && r.disposition === 'OUTCOME_UNRESOLVED' && !r.chainFacts.openEnvelope)
    d.push('OUTCOME_UNRESOLVED names no signed envelope');
  if (v === 2 && r.chainFacts.openEnvelope && paidOut) d.push('a settled payout cannot also be open');

  const key = r.issuerAssertions.idempotencyKey;
  // the obligation is the inbound payment; its key is recomputed here, not taken from the receipt
  const obligationKey = sha256(
    canon({
      v: 'shortpaid-obligation-1',
      network: r.scope.network,
      operationId: r.chainFacts.inbound.operationId,
    }),
  ).toString('hex');
  if (v === 2 && r.obligation.key !== obligationKey)
    b.push(
      `obligation key ${r.obligation.key} is not the key of inbound operation ${r.chainFacts.inbound.operationId}`,
    );
  if (out) {
    const rule = v === 2 ? r.bindings.memoRule : 'recovery-key-1';
    const want = rule === 'obligation-1' ? `sp:${obligationKey.slice(0, 16)}` : `sp:${key.slice(0, 16)}`;
    if (out.memoText !== want)
      b.push(
        `payout memo "${out.memoText}" is not the ${rule === 'obligation-1' ? 'obligation' : "recovery key's"} memo "${want}"`,
      );
    if (out.amountStroops !== r.obligation.amountStroops)
      b.push(`payout amount ${out.amountStroops} differs from the obligation ${r.obligation.amountStroops}`);
    if (canon(out.asset) !== canon(r.obligation.asset))
      b.push('payout asset differs from the obligation asset');
    if (v === 2 && out.to !== r.obligation.recipient)
      b.push(`payout goes to ${out.to}, the obligation's recipient is ${r.obligation.recipient}`);
  }
  if (ack) {
    const st = ack.statement;
    const claimKey = v === 2 ? r.issuerAssertions.claimKey : key;
    if (st.claimKey !== claimKey) b.push('the acknowledgement names a different claim key');
    if (st.payoutTxHash !== out?.txHash) b.push('the acknowledgement names a different payout');
    if (st.providerScope !== r.scope.providerScope)
      b.push('the acknowledgement is from a different provider scope');
    if (v === 2 && st.intentId !== r.obligation.intentId)
      b.push('the acknowledgement is about a different intent');
  }
  return { disposition: d, binding: b };
}

// ---------------------------------------------------------------- verification
export interface Options {
  horizon: string;
  offline: boolean;
  issuerKey?: string;
  providerKey?: string;
  maxPages: number;
  /** clock for comparing an open envelope's validity window; default Date.now */
  now?: () => number;
}

export async function verifyReceipt(signed: any, o: Options): Promise<Claim[]> {
  const out: Claim[] = [];
  const add = (claim: string, cls: ClaimClass, detail: string) => out.push({ claim, class: cls, detail });
  const r = signed?.receipt;
  const v = r?.schema === SCHEMA_V2 ? 2 : r?.schema === SCHEMA_V1 ? 1 : null;
  if (!r || typeof r !== 'object' || v === null) {
    add('schema', 'UNSUPPORTED', `not a ${SCHEMA_V1} or ${SCHEMA_V2} document (got ${String(r?.schema)})`);
    return out;
  }
  const malformed = structureProblems(r, v);
  if (malformed.length) {
    add('schema', 'CONTRADICTED', `${r.schema}: missing or malformed ${malformed.join(', ')}`);
    return out;
  }
  add(
    'schema',
    'INTERNALLY_CONSISTENT',
    `${r.schema}${v === 1 ? ' (historical: no proposal/approval bindings, memo value only)' : ''}`,
  );

  // 1. content id
  const { receiptId, ...body } = r;
  const recomputed = sha256(`${RECEIPT_ID_DOMAIN}\n${canon(body)}`).toString('hex');
  add(
    'receipt id',
    recomputed === receiptId ? 'INTERNALLY_CONSISTENT' : 'CONTRADICTED',
    recomputed === receiptId
      ? `content hashes to ${receiptId}`
      : 'the receipt was changed after it was issued',
  );

  // 2. issuer signature (origin only)
  if (!signed.issuer) add('issuer signature', 'UNAVAILABLE', 'the receipt is unsigned');
  else {
    const ok =
      typeof signed.issuer.signer === 'string' &&
      typeof signed.issuer.signature === 'string' &&
      ed25519Valid(signed.issuer.signer, signingPayload(ISSUER_DOMAIN, r), signed.issuer.signature);
    if (!ok) add('issuer signature', 'CONTRADICTED', 'signature does not match the receipt and signer');
    else if (o.issuerKey && o.issuerKey !== signed.issuer.signer)
      add('issuer signature', 'CONTRADICTED', `signed by ${signed.issuer.signer}, expected ${o.issuerKey}`);
    else
      add(
        'issuer signature',
        'SIGNATURE_VERIFIED',
        `signed by ${signed.issuer.signer}${o.issuerKey ? ' (pinned)' : ' (key NOT pinned: anyone can sign a receipt; pass --issuer-key to bind it)'}`,
      );
  }

  // 3. provider acknowledgement (origin only)
  const ack = r.providerAcknowledgement;
  if (!ack) add('provider acknowledgement', 'UNAVAILABLE', 'no signed provider statement in this receipt');
  else {
    const sigOk =
      ack.domain === ACK_DOMAIN &&
      ed25519Valid(ack.signer, signingPayload(ACK_DOMAIN, ack.statement), ack.signature);
    if (!sigOk) add('provider acknowledgement', 'CONTRADICTED', 'signature invalid or wrong domain');
    else if (o.providerKey && o.providerKey !== ack.signer)
      add('provider acknowledgement', 'CONTRADICTED', `signed by ${ack.signer}, expected ${o.providerKey}`);
    else
      add(
        'provider acknowledgement',
        'SIGNATURE_VERIFIED',
        `${ack.statement.providerScope} says "${ack.statement.state}" for this payout, signed by ${ack.signer}` +
          `${o.providerKey ? ' (pinned)' : ' (key NOT pinned)'}; scope kind: ${r.scope.providerKind}`,
      );
  }

  // 4. the receipt agrees with itself
  const c = consistencyProblems(r, v);
  add(
    'disposition',
    c.disposition.length ? 'CONTRADICTED' : 'INTERNALLY_CONSISTENT',
    c.disposition.length
      ? c.disposition.join('; ')
      : `${r.disposition} is consistent with recovery state ${r.issuerAssertions.recoveryState}` +
          (r.providerAcknowledgement ? ` and the provider's "${ack.statement.state}"` : ''),
  );
  add(
    'payout bound to this obligation',
    c.binding.length ? 'CONTRADICTED' : 'INTERNALLY_CONSISTENT',
    c.binding.length
      ? c.binding.join('; ')
      : r.chainFacts.outbound
        ? `memo derives from the ${v === 2 && r.bindings.memoRule === 'obligation-1' ? 'inbound operation' : 'recovery key'}; amount, asset` +
          (v === 2 ? ', recipient' : '') +
          (ack ? ' and the acknowledgement' : '') +
          ' agree'
        : 'no payout declared',
  );

  // 5. issuer assertions: listed, never "verified"
  for (const k of ['recoveryState', 'approvedBy', 'approvedAt', 'policyDigest', 'evidenceDigest', 'coverage'])
    add(`issuer: ${k}`, 'ISSUER_ASSERTION', JSON.stringify(r.issuerAssertions?.[k] ?? null));
  if (v === 2)
    add(
      'issuer: stored records',
      'ISSUER_ASSERTION',
      `proposal ${r.bindings.proposalDigest}, approval ${r.bindings.approvalDigest ?? 'none'} (digests of the issuer's records; only the issuer holds them)`,
    );

  if (r.scope.network !== 'testnet') {
    add('network', 'UNSUPPORTED', `this verifier checks testnet receipts only (got ${r.scope.network})`);
    return out;
  }

  // 6. ledger facts, re-read now
  const horizon = async (path: string): Promise<{ status: number; json: any } | 'unavailable'> => {
    if (o.offline) return 'unavailable';
    try {
      const res = await fetch(o.horizon + path, { signal: AbortSignal.timeout(15_000) });
      if (res.status !== 200 && res.status !== 404) return 'unavailable';
      return { status: res.status, json: res.status === 200 ? await res.json() : null };
    } catch {
      return 'unavailable';
    }
  };
  const root = await horizon('/');
  if (root === 'unavailable' || root.status !== 200) {
    add('ledger', 'UNAVAILABLE', o.offline ? 'offline: no chain fact was checked' : 'Horizon unreachable');
    return out;
  }
  if (root.json?.network_passphrase !== TESTNET_PASSPHRASE) {
    add('ledger', 'CONTRADICTED', `endpoint is not testnet: "${root.json?.network_passphrase}"`);
    return out;
  }

  const ob = r.obligation;
  const inbound = r.chainFacts.inbound;
  const op = await horizon(`/operations/${encodeURIComponent(inbound.operationId)}?join=transactions`);
  if (op === 'unavailable') add('inbound payment', 'UNAVAILABLE', 'operation unreadable');
  else if (op.status === 404)
    add('inbound payment', 'UNAVAILABLE', 'operation not found (testnet reset or retention)');
  else {
    const j = op.json;
    const problems: string[] = [];
    if (j.type !== 'payment') problems.push(`type ${j.type}`);
    if (j.transaction_successful !== true) problems.push('transaction failed');
    if (j.to !== ob.destination) problems.push(`to ${j.to}`);
    const am = assetMismatch(ob.asset, j);
    if (am) problems.push(am);
    if (stroopsOf(j.amount) !== BigInt(ob.amountStroops)) problems.push(`amount ${j.amount}`);
    if (inbound.txHash && j.transaction_hash !== inbound.txHash) problems.push(`tx ${j.transaction_hash}`);
    if (v === 2) {
      if (
        inbound.ledger !== null &&
        j.transaction?.ledger !== undefined &&
        j.transaction.ledger !== inbound.ledger
      )
        problems.push(`ledger ${j.transaction.ledger}`);
      const want = memoKey(ob.memo.type, ob.memo.value);
      if (want === null || horizonMemoKey(j.transaction) !== want)
        problems.push(`memo ${j.transaction?.memo_type}:${j.transaction?.memo ?? ''}`);
    } else if ((j.transaction?.memo ?? null) !== ob.memo) problems.push(`memo ${j.transaction?.memo}`);
    add(
      'inbound payment',
      problems.length ? 'CONTRADICTED' : 'CHAIN_VERIFIED',
      problems.length
        ? problems.join('; ')
        : `operation ${inbound.operationId}: ${j.amount} ${ob.asset.type === 'native' ? 'XLM' : ob.asset.code} to the provider with memo "${v === 2 ? ob.memo.value : ob.memo}"`,
    );
  }

  const outb = r.chainFacts.outbound;
  const open = v === 2 ? r.chainFacts.openEnvelope : null;
  if (open) {
    // A signed envelope whose outcome the issuer did not know. Read where it stands now; absence from this Horizon is
    // not proof that it never applied, and before its time bound passes it can still apply.
    const t = await horizon(`/transactions/${open.txHash}`);
    if (t === 'unavailable') add('open envelope', 'UNAVAILABLE', 'transaction lookup failed');
    else if (t.status === 200 && t.json.successful === true) {
      const closed = Date.parse(t.json.created_at ?? '');
      add(
        'open envelope',
        closed <= Date.parse(r.issuedAt) ? 'CONTRADICTED' : 'INCOMPLETE',
        closed <= Date.parse(r.issuedAt)
          ? `the envelope had already settled (${t.json.created_at}) when the receipt called the outcome open`
          : `the envelope settled at ${t.json.created_at}, after this receipt: ask for a new receipt`,
      );
    } else if (t.status === 200)
      add(
        'open envelope',
        'CHAIN_VERIFIED',
        'the envelope is on the ledger as a FAILED transaction: it moved no funds',
      );
    else {
      const now = (o.now ?? Date.now)();
      const expired = open.validUntil !== null && now > Date.parse(open.validUntil);
      add(
        'open envelope',
        'INCOMPLETE',
        expired
          ? `not found, and its time bound (${open.validUntil}) has passed so it can no longer apply; absence from one Horizon does not prove it never applied`
          : `not found yet; it can still apply until ${open.validUntil ?? 'an unknown time'}`,
      );
    }
  }
  if (!outb) {
    add('payout', 'INTERNALLY_CONSISTENT', `no settled payout is declared (disposition ${r.disposition})`);
  } else {
    const tx = await horizon(`/transactions/${outb.txHash}`);
    const ops = await horizon(`/transactions/${outb.txHash}/operations?limit=200`);
    if (tx === 'unavailable' || ops === 'unavailable')
      add('payout', 'UNAVAILABLE', 'payout transaction unreadable');
    else if (tx.status === 404)
      add('payout', 'CONTRADICTED', 'the declared payout transaction is not on the ledger');
    else {
      const recs = (ops.json?._embedded?.records ?? []) as any[];
      const p = recs[0];
      const problems: string[] = [];
      if (tx.json.successful !== true) problems.push('transaction failed');
      if (tx.json.source_account !== outb.from) problems.push(`transaction source ${tx.json.source_account}`);
      if (tx.json.memo_type !== 'text' || tx.json.memo !== outb.memoText)
        problems.push(`memo ${tx.json.memo_type}:${tx.json.memo ?? ''}`);
      if (recs.length !== 1) problems.push(`${recs.length} operations`);
      if (!p || p.type !== 'payment') problems.push('not a payment');
      else {
        // the money must leave the declared account: the operation source can differ from the transaction source
        const opSource = p.source_account ?? p.from;
        if (opSource !== outb.from || p.from !== outb.from) problems.push(`operation source ${opSource}`);
        if (p.to !== outb.to) problems.push(`to ${p.to}`);
        const am = assetMismatch(outb.asset, p);
        if (am) problems.push(am);
        if (stroopsOf(p.amount) !== BigInt(outb.amountStroops)) problems.push(`amount ${p.amount}`);
        if (p.transaction_hash !== undefined && p.transaction_hash !== outb.txHash)
          problems.push('operation from another transaction');
      }
      add(
        'payout',
        problems.length ? 'CONTRADICTED' : 'CHAIN_VERIFIED',
        problems.length
          ? problems.join('; ')
          : `${p.amount} XLM from ${outb.from} to ${outb.to}, memo "${outb.memoText}"`,
      );
    }

    // 7. complete payout history (release finding B). Two separate claims:
    //    - memo level: how many successful payouts carry the receipt's own memo;
    //    - obligation level: how many successful payouts carry ANY memo this verifier can derive for the obligation:
    //      the obligation memo (from the inbound operation, schema-independent) and the recovery-key memo used before
    //      obligation memos existed (from the receipt's recovery key). Recovery keys of other provider intent ids for the
    //      same payment cannot be derived from a receipt, and the claim says so.
    const obligationKeyHex = sha256(
      canon({
        v: 'shortpaid-obligation-1',
        network: r.scope.network,
        operationId: r.chainFacts.inbound.operationId,
      }),
    ).toString('hex');
    const derived = new Map<string, string>([
      [`sp:${obligationKeyHex.slice(0, 16)}`, 'obligation memo'],
      [`sp:${String(r.issuerAssertions.idempotencyKey).slice(0, 16)}`, 'recovery-key memo'],
    ]);
    let cursor = '';
    let pages = 0;
    let reachedEnd = false;
    const memoHits: string[] = [];
    const obligationHits: string[] = [];
    let readable = true;
    let originMissing = false;
    while (pages < o.maxPages) {
      const page = await horizon(
        `/accounts/${outb.from}/payments?order=asc&limit=200&join=transactions${cursor ? `&cursor=${cursor}` : ''}`,
      );
      if (page === 'unavailable' || page.status !== 200) {
        readable = false;
        break;
      }
      pages++;
      const recs = (page.json?._embedded?.records ?? []) as any[];
      // the end of the pages is only completeness if the history starts at the account's creation (not pruned)
      if (pages === 1 && !(recs[0]?.type === 'create_account' && recs[0]?.account === outb.from)) {
        originMissing = true;
        break;
      }
      for (const x of recs) {
        if (x.transaction_successful !== true || x.source_account !== outb.from) continue;
        const isText = x.transaction?.memo_type === 'text';
        const memo = isText ? (x.transaction?.memo ?? null) : null;
        if (memo === outb.memoText && !memoHits.includes(x.transaction_hash))
          memoHits.push(x.transaction_hash);
        if (memo !== null && derived.has(memo) && !obligationHits.includes(x.transaction_hash))
          obligationHits.push(x.transaction_hash);
      }
      if (recs.length < 200) {
        reachedEnd = true;
        break;
      }
      const next = recs[recs.length - 1]?.paging_token;
      if (!next || next === cursor) break;
      cursor = next;
    }
    const scope = `searched ${[...derived].map(([m, k]) => `${k} "${m}"`).join(' and ')}; recovery-key memos of other provider intent ids for this payment cannot be derived from a receipt`;
    const judge = (name: string, hits: string[], what: string, extra = '') => {
      if (!readable) return add(name, 'UNAVAILABLE', 'payout account history unreadable');
      if (originMissing)
        return add(
          name,
          'INCOMPLETE',
          "the payout account's history on this Horizon does not start at its creation (pruned): absence cannot be shown",
        );
      if (hits.length > 1)
        return add(name, 'CONTRADICTED', `${hits.length} payouts ${what}: ${hits.join(', ')}${extra}`);
      if (!reachedEnd)
        return add(name, 'INCOMPLETE', `history not fully read in ${pages} pages (raise --max-pages)`);
      if (hits.length === 1 && hits[0] === outb.txHash)
        return add(
          name,
          'CHAIN_VERIFIED',
          `the full payout history (${pages} page(s)) has exactly this one payout ${what}${extra}`,
        );
      return add(name, 'CONTRADICTED', `history shows ${hits.join(', ') || 'no payout'} ${what}${extra}`);
    };
    judge('payouts with the receipt memo', memoHits, `carrying memo "${outb.memoText}"`);
    judge('payouts for this obligation', obligationHits, 'for this obligation', ` (${scope})`);
  }
  return out;
}

export function exitCodeFor(claims: Claim[]): number {
  if (claims.some((c) => c.class === 'CONTRADICTED' || c.class === 'UNSUPPORTED')) return 1;
  if (claims.some((c) => c.class === 'UNAVAILABLE' || c.class === 'INCOMPLETE')) return 3;
  return 0;
}

/** The command line: `shortpaid-verify-receipt` in @shortpaid/receipts, or `node scripts/receipt-verify.ts` here. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const flag = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const file = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--')) ?? argv[0];
  if (!file) {
    console.error(
      'usage: shortpaid-verify-receipt <signed-receipt.json> [--issuer-key G..] [--provider-key G..] [--offline] [--json]',
    );
    process.exit(2);
  }
  const horizon = (flag('--horizon') ?? TESTNET_HORIZON).replace(/\/$/, '');
  if (horizon !== TESTNET_HORIZON && !/^http:\/\/127\.0\.0\.1:\d+$/.test(horizon)) {
    console.error('refusing: --horizon must be Horizon testnet or a loopback test server');
    process.exit(2);
  }
  const issuerKey = flag('--issuer-key');
  const providerKey = flag('--provider-key');
  const claims = await verifyReceipt(JSON.parse(readFileSync(file, 'utf8')), {
    horizon,
    offline: argv.includes('--offline'),
    maxPages: Number(flag('--max-pages') ?? 50),
    ...(issuerKey ? { issuerKey } : {}),
    ...(providerKey ? { providerKey } : {}),
  });
  const code = exitCodeFor(claims);
  if (argv.includes('--json')) console.log(JSON.stringify({ claims, exitCode: code }, null, 2));
  else {
    for (const c of claims) console.log(`${c.class.padEnd(22)} ${c.claim}: ${c.detail}`);
    console.log(
      code === 0
        ? 'RESULT: every checkable claim verified (issuer assertions are listed, not verified)'
        : code === 1
          ? 'RESULT: CONTRADICTED: the receipt does not match its signatures or the ledger'
          : 'RESULT: NOT VERIFIED: some sources were unavailable or incomplete',
    );
  }
  process.exit(code);
}

if (import.meta.url === `file://${process.argv[1]}`) void main();
