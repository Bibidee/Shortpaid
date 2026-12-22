import type { Attestation, ProviderAcknowledgementStatement, ProviderCapability } from '@shortpaid/receipts';
import type { ProviderIntentSnapshot } from '@shortpaid/store';

/**
 * The portable provider boundary. Shortpaid core never sees a vendor API: anything that can list normalized
 * transaction records, expose a version, and offer an atomic "claim funds received" plus a completion marker can
 * implement this port. The controlled fixture below is the only implementation that is built and run here.
 * (A SEP-31 / Anchor Platform adapter would map get_transactions -> listIntents and notify_onchain_funds_received
 * -> claimRecovery; that mapping is documented but NOT executed - see docs/limitations.md.)
 */
export type ClaimResult =
  | { ok: true; idempotent: boolean; snapshot: ProviderIntentSnapshot }
  | {
      ok: false;
      code: 'PROVIDER_STATE_CHANGED' | 'PROVIDER_UNAVAILABLE';
      snapshot: ProviderIntentSnapshot | null;
    };

export type CompleteResult =
  | {
      ok: true;
      snapshot: ProviderIntentSnapshot;
      /** the provider's signed acknowledgement, when it signs them (checked by the caller, never trusted blindly) */
      acknowledgement?: Attestation<ProviderAcknowledgementStatement>;
    }
  | { ok: false; code: string };

/**
 * Observation: everything Shortpaid needs to DETECT and REPORT an exception. A port of this type has no method that
 * can change anything at the provider, so a read-only adapter (SEP-24, an imported file) cannot be given execution
 * authority by configuration: the methods do not exist.
 */
export interface ObservationPort {
  readonly scope: string;
  /** what this provider lets Shortpaid do; read-only providers list observation capabilities only */
  readonly capabilities: readonly ProviderCapability[];
  /**
   * Set when the records are not a live reading (an imported export): the time the provider produced them. Reports
   * state it; such records are never current evidence for a recovery.
   */
  readonly snapshotAt?: string;
  listIntents(): Promise<ProviderIntentSnapshot[]>;
  getIntent(id: string): Promise<ProviderIntentSnapshot | null>;
}

/** Resolution: an atomic claim on an exact record version and a durable completion acknowledgement. */
export interface ResolutionPort extends ObservationPort {
  claimRecovery(id: string, expectedVersion: number, claimKey: string): Promise<ClaimResult>;
  completeRecovery(id: string, claimKey: string, payoutTxHash: string): Promise<CompleteResult>;
}

export type ReleaseResult =
  | { ok: true; idempotent: boolean; snapshot: ProviderIntentSnapshot }
  | {
      ok: false;
      code: 'CLAIM_MISMATCH' | 'PROVIDER_STATE_CHANGED' | 'PROVIDER_UNAVAILABLE' | 'NOT_FOUND';
      snapshot: ProviderIntentSnapshot | null;
    };

/**
 * Optional claim release (release finding D1): the holder of a claim hands the obligation back to the provider when
 * no payout was made. The provider must compare-and-set on the claim key and the claimed, unfinished state; a released
 * key can never claim again. A provider without it keeps the claim, and an operator releases it there manually.
 */
export interface ClaimReleasePort extends ResolutionPort {
  releaseClaim(id: string, claimKey: string, reason: string): Promise<ReleaseResult>;
}

/** True only for a resolution port that declares and implements claim release. */
export function canRelease(p: ObservationPort): p is ClaimReleasePort {
  return (
    canResolve(p) &&
    p.capabilities.includes('resolve.release') &&
    typeof (p as Partial<ClaimReleasePort>).releaseClaim === 'function'
  );
}

/** The fixture's full port (kept as the historical name). */
export type ProviderPort = ResolutionPort;

/** True only for a port that both declares and implements the resolution capabilities. */
export function canResolve(p: ObservationPort): p is ResolutionPort {
  const q = p as Partial<ResolutionPort>;
  return (
    p.snapshotAt === undefined &&
    p.capabilities.includes('resolve.claim') &&
    p.capabilities.includes('resolve.acknowledge') &&
    typeof q.claimRecovery === 'function' &&
    typeof q.completeRecovery === 'function'
  );
}
