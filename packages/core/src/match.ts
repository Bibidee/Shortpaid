import { canonicalJson } from './canonical.ts';
import { memoIdentity } from './memo.ts';
import { sha256Hex } from './sha256.ts';
import {
  DEFAULT_POLICY,
  PROVIDER_NOT_RECOVERABLE,
  PROVIDER_PROCESSED,
  PROVIDER_UNRESOLVED,
  type Asset,
  type IntentRecord,
  type LedgerOperation,
  type LedgerStatus,
  type Policy,
  type ProviderRecord,
  type ReasonCode,
  type Verdict,
} from './types.ts';

export interface EvaluateInput {
  intents: IntentRecord[];
  ops: LedgerOperation[];
  provider: Record<string, ProviderRecord | undefined>;
  /** ISO-8601 UTC, the evaluation instant */
  now: string;
  ledger: LedgerStatus;
  policy?: Policy;
}

export const opKey = (op: Pick<LedgerOperation, 'network' | 'operationId'>): string =>
  `${op.network}:${op.operationId}`;

export function assetEquals(a: Asset, b: Asset): boolean {
  if (a.type === 'native' || b.type === 'native') return a.type === b.type;
  return a.type === b.type && a.code === b.code && a.issuer === b.issuer;
}

export const isMuxed = (destination: string): boolean => destination.startsWith('M');

function ms(iso: string): number {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new RangeError(`invalid timestamp: ${iso}`);
  return t;
}

function inWindow(i: IntentRecord, op: LedgerOperation): boolean {
  const t = ms(op.closedAt);
  return t >= ms(i.createdAt) && t <= ms(i.expiryAt);
}

/** First failing reason for a memo-identified candidate, in the frozen order (docs/validation.md §3.6). */
function mismatchReason(i: IntentRecord, op: LedgerOperation): ReasonCode | null {
  if (op.network !== i.network) return 'NETWORK_MISMATCH';
  if (op.type !== 'payment') return 'UNSUPPORTED_OPERATION';
  if (isMuxed(op.destination)) return 'UNSUPPORTED_MUXED';
  if (op.destination !== i.destination) return 'DESTINATION_MISMATCH';
  if (!assetEquals(op.asset, i.asset)) return 'ASSET_MISMATCH';
  if (op.amountStroops !== i.amountStroops) return 'AMOUNT_MISMATCH';
  if (!inWindow(i, op)) return 'OUTSIDE_WINDOW';
  return null;
}

/** An operation satisfies an intent only if every bound attribute is exactly equal (§3.5). */
function satisfies(i: IntentRecord, op: LedgerOperation): boolean {
  return op.success && memoIdentity(op.memo) === memoIdentity(i.memo) && mismatchReason(i, op) === null;
}

function dedupe(ops: LedgerOperation[]): LedgerOperation[] {
  const seen = new Map<string, LedgerOperation>();
  for (const op of ops) if (!seen.has(opKey(op))) seen.set(opKey(op), op);
  return [...seen.values()].sort(
    (a, b) => ms(a.closedAt) - ms(b.closedAt) || a.operationId.localeCompare(b.operationId),
  );
}

export function evidenceDigest(
  policy: Policy,
  i: IntentRecord,
  op: LedgerOperation,
  providerVersion: number | null,
): string {
  return sha256Hex(
    canonicalJson({
      policy: policy.version,
      intent: {
        id: i.id,
        externalId: i.externalId,
        network: i.network,
        asset: i.asset,
        destination: i.destination,
        memo: memoIdentity(i.memo),
        amountStroops: i.amountStroops,
        createdAt: i.createdAt,
        expiryAt: i.expiryAt,
        recipient: i.recipient,
      },
      operation: {
        network: op.network,
        operationId: op.operationId,
        txHash: op.txHash,
        type: op.type,
        source: op.source,
        destination: op.destination,
        asset: op.asset,
        amountStroops: op.amountStroops,
        memo: memoIdentity(op.memo),
        closedAt: op.closedAt,
      },
      providerVersion,
    }),
  );
}

const ids = (ops: LedgerOperation[]): string[] => [...new Set(ops.map((o) => o.operationId))].sort();

/**
 * Pure, deterministic matcher: no clock, no I/O, no vendor API.
 * Implements the frozen decision precedence in docs/validation.md §3.
 */
export function evaluate(input: EvaluateInput): Verdict[] {
  const policy = input.policy ?? DEFAULT_POLICY;
  const ops = dedupe(input.ops);
  const nowMs = ms(input.now);

  const verdict = (intentId: string, v: Partial<Verdict> & Pick<Verdict, 'classification'>): Verdict => ({
    intentId,
    reason: null,
    proposal: false,
    hold: null,
    operationIds: [],
    policyVersion: policy.version,
    evidenceDigest: null,
    notes: [],
    ...v,
  });

  // operations grouped by memo identity once, in ledger-feed order (takeover §21: was a full scan per intent).
  // Each group keeps the order `ops.filter` produced, so verdicts and digests are unchanged.
  const byMemo = new Map<string, LedgerOperation[]>();
  for (const o of ops) {
    const id = memoIdentity(o.memo);
    if (id === null) continue;
    const g = byMemo.get(id);
    if (g) g.push(o);
    else byMemo.set(id, [o]);
  }
  const candidatesOf = (i: IntentRecord): LedgerOperation[] => {
    const id = memoIdentity(i.memo);
    return id === null ? [] : (byMemo.get(id) ?? []);
  };
  // stray-payment search needs an exact destination and amount: group by both, feed order kept within a group
  const byDestAmount = new Map<string, LedgerOperation[]>();
  for (const o of ops) {
    const k = `${o.destination}|${o.amountStroops}`;
    const g = byDestAmount.get(k);
    if (g) g.push(o);
    else byDestAmount.set(k, [o]);
  }

  // Pass 1: satisfying sets S(i)
  const satisfying = new Map<string, LedgerOperation[]>();
  for (const i of input.intents)
    satisfying.set(
      i.id,
      candidatesOf(i).filter((o) => satisfies(i, o)),
    );
  const claimants = new Map<string, Set<string>>();
  for (const [intentId, list] of satisfying)
    for (const o of list) {
      const set = claimants.get(opKey(o)) ?? new Set<string>();
      set.add(intentId);
      claimants.set(opKey(o), set);
    }
  const claimedMemos = new Set(
    input.intents.map((i) => memoIdentity(i.memo)).filter((m): m is string => m !== null),
  );

  return input.intents.map((i): Verdict => {
    const idMemo = memoIdentity(i.memo);
    const cands = candidatesOf(i);

    // 1. ledger evidence health
    if (input.ledger === 'timeout')
      return verdict(i.id, {
        classification: 'INCONCLUSIVE',
        reason: 'LEDGER_UNAVAILABLE',
        operationIds: ids(cands),
      });
    // added 2026-12-21 (takeover H1): an unfinished scan cannot rule out a conflicting payment on a later page
    if (input.ledger === 'partial')
      return verdict(i.id, {
        classification: 'INCONCLUSIVE',
        reason: 'LEDGER_COVERAGE_INCOMPLETE',
        operationIds: ids(cands),
      });
    if (input.ledger === 'cursor_reset')
      return verdict(i.id, {
        classification: 'INCONCLUSIVE',
        reason: 'LEDGER_CURSOR_INCONSISTENT',
        operationIds: ids(cands),
      });

    // 2. an intent needs a usable memo identity
    if (idMemo === null) return verdict(i.id, { classification: 'REVIEW', reason: 'INTENT_MEMO_REQUIRED' });

    // 3-4. successful candidates only; failed transactions are never receipts
    const succ = cands.filter((o) => o.success);
    if (succ.length === 0) {
      const stray = (byDestAmount.get(`${i.destination}|${i.amountStroops}`) ?? []).filter(
        (o) =>
          o.success &&
          o.type === 'payment' &&
          o.destination === i.destination &&
          assetEquals(o.asset, i.asset) &&
          o.amountStroops === i.amountStroops &&
          inWindow(i, o) &&
          memoIdentity(o.memo) !== idMemo &&
          !claimedMemos.has(memoIdentity(o.memo) ?? ''),
      );
      if (stray.length > 0)
        return verdict(i.id, { classification: 'REVIEW', reason: 'MEMO_MISMATCH', operationIds: ids(stray) });
      return verdict(i.id, { classification: 'WAITING' });
    }

    // 5-6. nothing satisfies: explain the first failing attribute of the first candidate
    const S = satisfying.get(i.id) ?? [];
    if (S.length === 0) {
      const reason = mismatchReason(i, succ[0] as LedgerOperation) ?? 'AMOUNT_MISMATCH';
      return verdict(i.id, { classification: 'REVIEW', reason, operationIds: ids(succ) });
    }

    // 7. ambiguity
    if (S.length > 1)
      return verdict(i.id, {
        classification: 'REVIEW',
        reason: 'AMBIGUOUS_ONE_TO_MANY',
        operationIds: ids(S),
      });
    const op = S[0] as LedgerOperation;
    if ((claimants.get(opKey(op))?.size ?? 0) > 1)
      return verdict(i.id, {
        classification: 'REVIEW',
        reason: 'AMBIGUOUS_MANY_TO_ONE',
        operationIds: [op.operationId],
      });

    const notes = succ.length > S.length ? ['EXTRA_UNMATCHED_CANDIDATES'] : [];
    const rec = input.provider[i.id];
    const digestFor = (v: number | null) => evidenceDigest(policy, i, op, v);

    // 8. provider evidence
    if (!rec)
      return verdict(i.id, {
        classification: 'INCONCLUSIVE',
        reason: 'PROVIDER_UNAVAILABLE',
        operationIds: [op.operationId],
        notes,
      });
    if (PROVIDER_PROCESSED.has(rec.state))
      return verdict(i.id, {
        classification: 'ALREADY_PROCESSED',
        operationIds: [op.operationId],
        evidenceDigest: digestFor(rec.version),
        notes,
      });
    if (PROVIDER_NOT_RECOVERABLE.has(rec.state))
      return verdict(i.id, {
        classification: 'REVIEW',
        reason: 'PROVIDER_STATE_NOT_RECOVERABLE',
        operationIds: [op.operationId],
        evidenceDigest: digestFor(rec.version),
        notes,
      });
    if (!PROVIDER_UNRESOLVED.has(rec.state))
      return verdict(i.id, {
        classification: 'INCONCLUSIVE',
        reason: 'PROVIDER_STATE_UNKNOWN',
        operationIds: [op.operationId],
        notes,
      });

    // 9. genuinely unresolved: propose only once the grace window has elapsed
    const elapsed = nowMs - ms(op.closedAt) >= policy.graceMs;
    return verdict(i.id, {
      classification: 'MATCHED',
      proposal: elapsed,
      hold: elapsed ? null : 'WITHIN_GRACE',
      operationIds: [op.operationId],
      evidenceDigest: digestFor(rec.version),
      notes,
    });
  });
}
