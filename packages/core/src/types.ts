export type Network = 'testnet' | 'public';
export type Asset =
  { type: 'native' } | { type: 'credit_alphanum4' | 'credit_alphanum12'; code: string; issuer: string };
export type MemoType = 'none' | 'text' | 'id' | 'hash' | 'return';
export interface Memo {
  type: MemoType;
  value: string;
}

/** Provider-side payment intent, reduced to what matching needs. All amounts are integer stroops. */
export interface IntentRecord {
  id: string;
  externalId: string;
  network: Network;
  asset: Asset;
  destination: string;
  memo: Memo;
  amountStroops: bigint;
  /** ISO-8601 UTC */
  createdAt: string;
  /** ISO-8601 UTC */
  expiryAt: string;
  recipient: string;
}

/** One ledger operation (not one transaction). Identity is (network, operationId). */
export interface LedgerOperation {
  operationId: string;
  txHash: string;
  network: Network;
  type: string;
  source: string;
  destination: string;
  asset: Asset;
  amountStroops: bigint;
  memo: Memo;
  /** transaction_successful */
  success: boolean;
  /** ledger close time, ISO-8601 UTC */
  closedAt: string;
}

export interface ProviderRecord {
  state: string;
  version: number;
}

/**
 * ok: the account's payment feed was read to its end in this scan (complete coverage up to the observed tip).
 * partial: the scan stopped (page budget) while more of the feed may remain: never a basis for a decision.
 * timeout: the ledger source could not be read or is stale. cursor_reset: the cursor or ledger is inconsistent.
 */
export type LedgerStatus = 'ok' | 'partial' | 'timeout' | 'cursor_reset';

export type Classification = 'WAITING' | 'MATCHED' | 'REVIEW' | 'INCONCLUSIVE' | 'ALREADY_PROCESSED';

export type ReasonCode =
  | 'INTENT_MEMO_REQUIRED'
  | 'LEDGER_UNAVAILABLE'
  | 'LEDGER_CURSOR_INCONSISTENT'
  | 'LEDGER_COVERAGE_INCOMPLETE'
  /** the account's available history starts after the intent was created (pruned history; post-takeover §6) */
  | 'LEDGER_HISTORY_BOUNDARY'
  | 'MEMO_MISMATCH'
  | 'NETWORK_MISMATCH'
  | 'UNSUPPORTED_OPERATION'
  | 'UNSUPPORTED_MUXED'
  | 'DESTINATION_MISMATCH'
  | 'ASSET_MISMATCH'
  | 'AMOUNT_MISMATCH'
  | 'OUTSIDE_WINDOW'
  | 'AMBIGUOUS_ONE_TO_MANY'
  | 'AMBIGUOUS_MANY_TO_ONE'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_STATE_UNKNOWN'
  | 'PROVIDER_STATE_NOT_RECOVERABLE';

export interface Verdict {
  intentId: string;
  classification: Classification;
  reason: ReasonCode | null;
  /** true only when MATCHED, provider unresolved and the grace window elapsed */
  proposal: boolean;
  hold: 'WITHIN_GRACE' | null;
  /** operation ids sorted ascending */
  operationIds: string[];
  policyVersion: string;
  /** sha256 over canonical evidence (intent identity + satisfying operation + provider version); null if no operation */
  evidenceDigest: string | null;
  notes: string[];
}

export interface Policy {
  version: string;
  graceMs: number;
}

export const DEFAULT_POLICY: Policy = { version: 'policy-1', graceMs: 30_000 };

/** Provider states that mean "funds not yet processed by the provider" (SEP-31 naming). */
export const PROVIDER_UNRESOLVED = new Set(['pending_sender']);
/** Provider states that mean the provider already took ownership of the payment. */
export const PROVIDER_PROCESSED = new Set(['pending_receiver', 'pending_external', 'completed', 'refunded']);
/** Provider states where chain receipt must be handled by a human. */
export const PROVIDER_NOT_RECOVERABLE = new Set(['expired', 'error']);
