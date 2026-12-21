/* eslint-disable @typescript-eslint/no-explicit-any -- receipts and Horizon JSON are read untyped on purpose: this verifier shares no types or code with the product */
// Independent resolution-receipt verifier (schema shortpaid.resolution-receipt/1).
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
const RECEIPT_SCHEMA = 'shortpaid.resolution-receipt/1';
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

// ---------------------------------------------------------------- exact amounts
function stroopsOf(decimal: unknown): bigint | null {
  const m = typeof decimal === 'string' ? /^(\d+)\.(\d{7})$/.exec(decimal) : null;
  return m ? BigInt(m[1] as string) * 10_000_000n + BigInt(m[2] as string) : null;
}

// ---------------------------------------------------------------- verification
export interface Options {
  horizon: string;
  offline: boolean;
  issuerKey?: string;
  providerKey?: string;
  maxPages: number;
}

export async function verifyReceipt(signed: any, o: Options): Promise<Claim[]> {
  const out: Claim[] = [];
  const add = (claim: string, cls: ClaimClass, detail: string) => out.push({ claim, class: cls, detail });
  const r = signed?.receipt;
  if (!r || r.schema !== RECEIPT_SCHEMA) {
    add('schema', 'UNSUPPORTED', `not a ${RECEIPT_SCHEMA} document`);
    return out;
  }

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
    const ok = ed25519Valid(signed.issuer.signer, signingPayload(ISSUER_DOMAIN, r), signed.issuer.signature);
    if (!ok) add('issuer signature', 'CONTRADICTED', 'signature does not match the receipt and signer');
    else if (o.issuerKey && o.issuerKey !== signed.issuer.signer)
      add('issuer signature', 'CONTRADICTED', `signed by ${signed.issuer.signer}, expected ${o.issuerKey}`);
    else
      add(
        'issuer signature',
        'SIGNATURE_VERIFIED',
        `signed by ${signed.issuer.signer}${o.issuerKey ? ' (pinned)' : ' (key NOT pinned: pass --issuer-key to bind it)'}`,
      );
  }

  // 3. provider acknowledgement (origin only) and its consistency with the receipt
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
    const st = ack.statement ?? {};
    const consistent =
      st.claimKey === r.issuerAssertions?.idempotencyKey &&
      st.payoutTxHash === r.chainFacts?.outbound?.txHash &&
      st.providerScope === r.scope.providerScope;
    add(
      'acknowledgement refers to this payout',
      consistent ? 'INTERNALLY_CONSISTENT' : 'CONTRADICTED',
      consistent
        ? 'claim key, payout hash and scope agree'
        : 'the acknowledgement is about a different claim or payout',
    );
  }

  // 4. issuer assertions: listed, never "verified"
  for (const k of ['recoveryState', 'approvedBy', 'approvedAt', 'policyDigest', 'evidenceDigest', 'coverage'])
    add(`issuer: ${k}`, 'ISSUER_ASSERTION', JSON.stringify(r.issuerAssertions?.[k] ?? null));

  if (r.scope?.network !== 'testnet') {
    add('network', 'UNSUPPORTED', `this verifier checks testnet receipts only (got ${r.scope?.network})`);
    return out;
  }

  // 5. ledger facts, re-read now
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
  const inbound = r.chainFacts?.inbound;
  const op = await horizon(`/operations/${encodeURIComponent(inbound?.operationId ?? '')}?join=transactions`);
  if (op === 'unavailable') add('inbound payment', 'UNAVAILABLE', 'operation unreadable');
  else if (op.status === 404)
    add('inbound payment', 'UNAVAILABLE', 'operation not found (testnet reset or retention)');
  else {
    const j = op.json;
    const problems: string[] = [];
    if (j.type !== 'payment') problems.push(`type ${j.type}`);
    if (j.transaction_successful !== true) problems.push('transaction failed');
    if (j.to !== ob.destination) problems.push(`to ${j.to}`);
    if (j.asset_type !== 'native') problems.push(`asset ${j.asset_type}`);
    if (stroopsOf(j.amount) !== BigInt(ob.amountStroops)) problems.push(`amount ${j.amount}`);
    if (inbound.txHash && j.transaction_hash !== inbound.txHash) problems.push(`tx ${j.transaction_hash}`);
    if ((j.transaction?.memo ?? null) !== ob.memo) problems.push(`memo ${j.transaction?.memo}`);
    add(
      'inbound payment',
      problems.length ? 'CONTRADICTED' : 'CHAIN_VERIFIED',
      problems.length
        ? problems.join('; ')
        : `operation ${inbound.operationId}: ${j.amount} XLM to the provider with memo "${ob.memo}"`,
    );
  }

  const outb = r.chainFacts?.outbound;
  if (!outb) {
    add(
      'payout',
      r.disposition === 'NOT_EXECUTED' || r.disposition === 'PENDING'
        ? 'INTERNALLY_CONSISTENT'
        : 'UNAVAILABLE',
      `no payout is declared (disposition ${r.disposition})`,
    );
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
      if (tx.json.source_account !== outb.from) problems.push(`source ${tx.json.source_account}`);
      if (tx.json.memo_type !== 'text' || tx.json.memo !== outb.memoText)
        problems.push(`memo ${tx.json.memo}`);
      if (recs.length !== 1) problems.push(`${recs.length} operations`);
      if (!p || p.type !== 'payment') problems.push('not a payment');
      else {
        if (p.to !== outb.to) problems.push(`to ${p.to}`);
        if (p.asset_type !== 'native') problems.push(`asset ${p.asset_type}`);
        if (stroopsOf(p.amount) !== BigInt(outb.amountStroops)) problems.push(`amount ${p.amount}`);
      }
      add(
        'payout',
        problems.length ? 'CONTRADICTED' : 'CHAIN_VERIFIED',
        problems.length
          ? problems.join('; ')
          : `${p.amount} XLM from ${outb.from} to ${outb.to}, memo "${outb.memoText}"`,
      );
    }

    // 6. complete payout history: exactly one successful payment carries this recovery's memo
    let cursor = '';
    let pages = 0;
    let reachedEnd = false;
    const hits: string[] = [];
    let readable = true;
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
      for (const x of recs)
        if (
          x.transaction_successful === true &&
          x.source_account === outb.from &&
          (x.transaction?.memo ?? null) === outb.memoText &&
          !hits.includes(x.transaction_hash)
        )
          hits.push(x.transaction_hash);
      if (recs.length < 200) {
        reachedEnd = true;
        break;
      }
      const next = recs[recs.length - 1]?.paging_token;
      if (!next || next === cursor) break;
      cursor = next;
    }
    if (!readable) add('no duplicate payout', 'UNAVAILABLE', 'payout account history unreadable');
    else if (hits.length > 1)
      add(
        'no duplicate payout',
        'CONTRADICTED',
        `${hits.length} payouts carry memo "${outb.memoText}": ${hits.join(', ')}`,
      );
    else if (!reachedEnd)
      add(
        'no duplicate payout',
        'INCOMPLETE',
        `history not fully read in ${pages} pages (raise --max-pages)`,
      );
    else if (hits.length === 1 && hits[0] === outb.txHash)
      add(
        'no duplicate payout',
        'CHAIN_VERIFIED',
        `the full payout history (${pages} page(s)) has exactly this one payout with the memo`,
      );
    else
      add(
        'no duplicate payout',
        'CONTRADICTED',
        `history shows ${hits.join(', ') || 'no payout'} for this memo`,
      );
  }
  return out;
}

export function exitCodeFor(claims: Claim[]): number {
  if (claims.some((c) => c.class === 'CONTRADICTED' || c.class === 'UNSUPPORTED')) return 1;
  if (claims.some((c) => c.class === 'UNAVAILABLE' || c.class === 'INCOMPLETE')) return 3;
  return 0;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const flag = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const file = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--')) ?? argv[0];
  if (!file) {
    console.error(
      'usage: node scripts/receipt-verify.ts <signed-receipt.json> [--issuer-key G..] [--provider-key G..] [--offline]',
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
