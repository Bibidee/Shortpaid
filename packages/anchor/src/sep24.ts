/**
 * Read-only adapter for SEP-24 transaction records published by an independent anchor.
 *
 * Pure: no clock, no I/O. It turns one anchor record into the same `IntentRecord` + `ProviderRecord` pair the frozen
 * matcher (`evaluate()`) already judges, and cross-checks any ledger hash the anchor itself claims. It never proposes
 * an action against the anchor: Shortpaid has no authority over a third-party system.
 */
import {
  assetEquals,
  matcherPolicy,
  memoIdentity,
  type DetectionPolicy,
  parseStroops,
  type Asset,
  type IntentRecord,
  type LedgerOperation,
  type Memo,
  type Policy,
  type ProviderRecord,
} from '@shortpaid/core';

/** The subset of a SEP-24 `GET /transaction` record this adapter reads. Unknown fields are ignored. */
export interface Sep24Record {
  id: string;
  kind: string;
  status: string;
  amount_in?: string;
  amount_in_asset?: string;
  withdraw_anchor_account?: string;
  withdraw_memo?: string;
  withdraw_memo_type?: string;
  stellar_transaction_id?: string;
  started_at: string;
  updated_at?: string;
  completed_at?: string;
  user_action_required_by?: string;
  from?: string;
  to?: string;
}

/** Fields that carry bearer tokens or user-facing links and must never be stored or published. */
export const SEP24_REDACT = ['more_info_url', 'url', 'token'] as const;

/** Policy window used when the anchor gives no deadline (SEP-24 `user_action_required_by` is optional). */
export const SEP24_DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * SEP-24 status -> the provider vocabulary `evaluate()` uses (docs/validation.md §3).
 * Only `pending_user_transfer_start` means "the anchor has not seen the user's payment".
 * Any status not listed is passed through unchanged, which the matcher treats as PROVIDER_STATE_UNKNOWN (refused).
 */
const STATUS_MAP: Record<string, string> = {
  pending_user_transfer_start: 'pending_sender',
  pending_user_transfer_complete: 'pending_receiver',
  pending_anchor: 'pending_receiver',
  pending_stellar: 'pending_receiver',
  pending_trust: 'pending_receiver',
  pending_user: 'pending_receiver',
  pending_external: 'pending_external',
  completed: 'completed',
  refunded: 'refunded',
  expired: 'expired',
  error: 'error',
  no_market: 'error',
  too_small: 'error',
  too_large: 'error',
};

export function mapSep24Status(status: string): string {
  return STATUS_MAP[status] ?? `sep24:${status}`;
}

export function parseSep24Asset(a: string | undefined): Asset {
  if (a === 'stellar:native') return { type: 'native' };
  const m = /^stellar:([A-Za-z0-9]{1,12}):(G[A-Z2-7]{55})$/.exec(a ?? '');
  if (!m) throw new RangeError(`unsupported SEP-24 asset ${JSON.stringify(a)}`);
  const code = m[1] as string;
  return { type: code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12', code, issuer: m[2] as string };
}

function memoOf(r: Sep24Record): Memo {
  const t = r.withdraw_memo_type;
  if (!r.withdraw_memo || !t) return { type: 'none', value: '' };
  if (t === 'id' || t === 'text' || t === 'hash') return { type: t, value: r.withdraw_memo };
  throw new RangeError(`unsupported SEP-24 memo type ${JSON.stringify(t)}`);
}

export interface MappedSep24 {
  intent: IntentRecord;
  provider: ProviderRecord;
}

/**
 * Map a SEP-24 withdrawal into the matcher's input. Returns null for anything that is not a withdrawal the user
 * pays on Stellar (deposits are paid by the anchor, not observed here) or that does not yet name an anchor account.
 */
export function mapSep24Withdrawal(r: Sep24Record, network: 'testnet' = 'testnet'): MappedSep24 | null {
  if (r.kind !== 'withdrawal' && r.kind !== 'withdraw') return null;
  if (!r.withdraw_anchor_account || !r.amount_in) return null;
  const started = Date.parse(r.started_at);
  if (!Number.isFinite(started)) throw new RangeError('started_at is not a timestamp');
  const deadline = r.user_action_required_by ? Date.parse(r.user_action_required_by) : NaN;
  const updated = Date.parse(r.updated_at ?? r.completed_at ?? r.started_at);
  return {
    intent: {
      id: `sep24:${r.id}`,
      externalId: r.id,
      network,
      asset: parseSep24Asset(r.amount_in_asset),
      destination: r.withdraw_anchor_account,
      memo: memoOf(r),
      amountStroops: parseStroops(r.amount_in),
      createdAt: new Date(started).toISOString(),
      expiryAt: new Date(
        Number.isFinite(deadline) ? deadline : started + SEP24_DEFAULT_WINDOW_MS,
      ).toISOString(),
      recipient: r.from ?? '',
    },
    // the anchor exposes no version counter; its own last-update time orders readings of one record
    provider: { state: mapSep24Status(r.status), version: Number.isFinite(updated) ? updated : started },
  };
}

export type AnchorClaimCheck =
  | { result: 'NO_CLAIM' }
  | { result: 'CONSISTENT'; operationId: string }
  | { result: 'CLAIM_NOT_ON_LEDGER'; txHash: string }
  | { result: 'CLAIM_MISMATCH'; txHash: string; reasons: string[] };

/**
 * If the anchor names a `stellar_transaction_id`, check that the ledger has a successful payment in that transaction
 * to the anchor account, in the record's asset and amount, with the record's memo. Pure; `ops` are ledger operations.
 */
export function checkAnchorClaim(r: Sep24Record, ops: LedgerOperation[]): AnchorClaimCheck {
  const hash = r.stellar_transaction_id;
  if (!hash) return { result: 'NO_CLAIM' };
  const inTx = ops.filter((o) => o.txHash === hash);
  if (inTx.length === 0) return { result: 'CLAIM_NOT_ON_LEDGER', txHash: hash };
  const m = mapSep24Withdrawal(r);
  if (!m) return { result: 'CLAIM_MISMATCH', txHash: hash, reasons: ['RECORD_NOT_A_MAPPABLE_WITHDRAWAL'] };
  const want = m.intent;
  let best: string[] | null = null;
  const consistent: LedgerOperation[] = [];
  for (const o of inTx) {
    const reasons: string[] = [];
    if (!o.success) reasons.push('TX_FAILED');
    if (r.from && o.source !== r.from) reasons.push('SOURCE');
    if (o.destination !== want.destination) reasons.push('DESTINATION');
    if (!assetEquals(o.asset, want.asset)) reasons.push('ASSET');
    if (o.amountStroops !== want.amountStroops) reasons.push('AMOUNT');
    if (memoIdentity(o.memo) === null || memoIdentity(o.memo) !== memoIdentity(want.memo))
      reasons.push('MEMO');
    if (reasons.length === 0) consistent.push(o);
    else if (!best || reasons.length < best.length) best = reasons;
  }
  if (consistent.length === 1) return { result: 'CONSISTENT', operationId: consistent[0]!.operationId };
  // review 2026-12-19 K3: two operations that each satisfy the claim are not one payment we can point to
  if (consistent.length > 1) return { result: 'CLAIM_MISMATCH', txHash: hash, reasons: ['AMBIGUOUS'] };
  return { result: 'CLAIM_MISMATCH', txHash: hash, reasons: best ?? [] };
}

/** Copy of a record with token-bearing fields removed, safe to store as evidence. */
export function redactSep24(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (!(SEP24_REDACT as readonly string[]).includes(k)) out[k] = v;
  return out;
}

/**
 * Grace policy per anchor, from observed behaviour (not the frozen SP-VAL-1 policy).
 *
 * SDF testnet reference anchor, SP-ANCHOR-1 (2026-12-19, 3 s polling): healthy payments left
 * `pending_user_transfer_start` after 31.6 s, 36.5 s, 40.5 s and 11.0 s (max 40.5 s), and in one pre-run probe ~4 s.
 * The frozen 30 s grace (`policy-1`) is therefore unsafe for this anchor: a reading at 30–40 s would propose a recovery
 * for a healthy payment. 120 s is about 3x the observed maximum. It is a judgement on a sample of four, not a
 * guarantee; any other anchor must be measured before it gets a policy (unknown anchors are refused).
 *
 * SP-ANCHOR-1 itself was evaluated with `policy-1` at a reading >= 60 s after payment and is reported as such.
 */
/** Measured detection policies, by anchor home domain (complete configuration, bound by digest). */
export const ANCHOR_DETECTION_POLICIES: Record<string, DetectionPolicy> = {
  'testanchor.stellar.org': {
    schema: 'shortpaid.detection-policy/1',
    name: 'anchor-sdf-testnet-1',
    providerScope: 'sep24:testanchor.stellar.org',
    network: 'testnet',
    graceMs: 120_000,
    calibration: {
      method: 'measured',
      samplesMs: [40452, 36510, 31569, 11029],
      source: 'evidence/anchor/anchor-20261219T090519Z/run.json (H1, H2, H3, D1 latency, 3 s polling)',
    },
  },
};

/** Matcher view of the anchor policy; the version string carries the full policy digest. */
export const ANCHOR_POLICIES: Record<string, Policy> = Object.fromEntries(
  Object.entries(ANCHOR_DETECTION_POLICIES).map(([k, v]) => [k, matcherPolicy(v)]),
);

export function detectionPolicyForAnchor(homeDomain: string): DetectionPolicy {
  const p = ANCHOR_DETECTION_POLICIES[homeDomain];
  if (!p)
    throw new RangeError(`no measured grace policy for anchor ${homeDomain}; measure its latency first`);
  return p;
}

export function policyForAnchor(homeDomain: string): Policy {
  const p = ANCHOR_POLICIES[homeDomain];
  if (!p)
    throw new RangeError(`no measured grace policy for anchor ${homeDomain}; measure its latency first`);
  return p;
}
