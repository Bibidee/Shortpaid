/**
 * Recovery lifecycle (spec §7). The matcher's classification is recomputed on every scan; this lifecycle
 * belongs to one authorised obligation and only moves forward through the table below.
 *
 *   PROPOSED -> AUTHORIZED -> SUBMISSION_PENDING -> FINAL_CONFIRMED
 *   SUBMISSION_PENDING -> UNKNOWN_OUTCOME -> RECONCILE -> FINAL_CONFIRMED | REVIEW
 *   RECONCILE -> SUBMISSION_PENDING   (same stored envelope only, while its time bounds are valid)
 *   PROPOSED | AUTHORIZED -> REVOKED  (stale evidence; before any submission)
 *   AUTHORIZED -> REVIEW              (the approval ended after the provider claim, before anything was signed)
 *   REVIEW -> AUTHORIZED              (audited renewal; database-enforced: only if nothing was ever signed)
 *   REVIEW -> FINAL_CONFIRMED         (the stored envelope was found applied; database-enforced: only with one)
 *   REVIEW -> REVOKED                 (explicit operator resolution; never a new payout)
 *
 * The invariants this table serves are in docs/invariants.md.
 */
export type RecoveryState =
  | 'PROPOSED'
  | 'AUTHORIZED'
  | 'SUBMISSION_PENDING'
  | 'UNKNOWN_OUTCOME'
  | 'RECONCILE'
  | 'FINAL_CONFIRMED'
  | 'REVIEW'
  | 'REVOKED';

export const RECOVERY_TRANSITIONS: Readonly<Record<RecoveryState, readonly RecoveryState[]>> = {
  PROPOSED: ['AUTHORIZED', 'REVOKED', 'REVIEW'],
  // AUTHORIZED -> REVIEW: the approval ended before anything was signed (post-takeover §7)
  AUTHORIZED: ['SUBMISSION_PENDING', 'REVOKED', 'REVIEW'],
  SUBMISSION_PENDING: ['FINAL_CONFIRMED', 'UNKNOWN_OUTCOME', 'REVIEW'],
  UNKNOWN_OUTCOME: ['RECONCILE'],
  RECONCILE: ['FINAL_CONFIRMED', 'REVIEW', 'SUBMISSION_PENDING'],
  FINAL_CONFIRMED: [],
  // REVIEW -> AUTHORIZED: an explicit, audited renewal; the store allows it only while nothing was ever signed
  // REVIEW -> FINAL_CONFIRMED: the stored envelope was found applied on the ledger after the case stopped (§8)
  REVIEW: ['REVOKED', 'AUTHORIZED', 'FINAL_CONFIRMED'],
  REVOKED: [],
};

export const RECOVERY_STATES = Object.keys(RECOVERY_TRANSITIONS) as RecoveryState[];

/** States in which a signed envelope exists and may already be on the network. */
export const ENVELOPE_LIVE_STATES: ReadonlySet<RecoveryState> = new Set([
  'SUBMISSION_PENDING',
  'UNKNOWN_OUTCOME',
  'RECONCILE',
  'FINAL_CONFIRMED',
]);

export function canTransition(from: RecoveryState, to: RecoveryState): boolean {
  return RECOVERY_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: RecoveryState, to: RecoveryState): void {
  if (!canTransition(from, to)) throw new Error(`illegal recovery transition ${from} -> ${to}`);
}

/**
 * Directional authority: a later, weaker reading must not clear an unresolved stronger hold.
 * Ambiguity holds persist until an operator resolves them; a rescan may keep or tighten them, never clear them.
 */
export function isStickyHold(classification: string, reason: string | null): boolean {
  return classification === 'REVIEW' && reason !== null && reason.startsWith('AMBIGUOUS_');
}
