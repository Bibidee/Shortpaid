// The logical obligation Shortpaid resolves is one inbound ledger payment: (network, operation id). It is the only
// identity that survives a provider renaming or reissuing its records, a second tenant using the same identifiers,
// and the loss or restoration of Shortpaid's own database (post-takeover §5).
import { canonicalJson } from './canonical.ts';
import { sha256Hex } from './sha256.ts';

export const OBLIGATION_KEY_VERSION = 'shortpaid-obligation-1';

/** sha256 of the canonical {v, network, operationId}; identical for every provider, tenant, intent id and database. */
export function obligationKey(network: string, operationId: string): string {
  return sha256Hex(canonicalJson({ v: OBLIGATION_KEY_VERSION, network, operationId }));
}

/** The text memo every Shortpaid payout for this obligation carries (19 bytes, fits Stellar's 28-byte text memo). */
export function obligationMemo(network: string, operationId: string): string {
  return `sp:${obligationKey(network, operationId).slice(0, 16)}`;
}
