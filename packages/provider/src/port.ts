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

export interface ProviderPort {
  readonly scope: string;
  /** what this provider lets Shortpaid do; read-only providers list observation capabilities only */
  readonly capabilities: readonly ProviderCapability[];
  listIntents(): Promise<ProviderIntentSnapshot[]>;
  getIntent(id: string): Promise<ProviderIntentSnapshot | null>;
  claimRecovery(id: string, expectedVersion: number, claimKey: string): Promise<ClaimResult>;
  completeRecovery(id: string, claimKey: string, payoutTxHash: string): Promise<CompleteResult>;
}
