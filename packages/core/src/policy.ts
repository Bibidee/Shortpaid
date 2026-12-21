// Detection policies (takeover H7): the grace window is an operational detection policy for ONE provider, bound by
// its complete canonical configuration, not by an informal name. A grace window is never a guarantee that the
// provider will not process the payment later; it only decides when a still-pending record is worth flagging.
import { canonicalJson } from './canonical.ts';
import { sha256Hex } from './sha256.ts';
import type { Network, Policy } from './types.ts';

export interface PolicyCalibration {
  /**
   * measured: provider processing latency was observed (samples in ms, as recorded in evidence).
   * controlled-fixture: the provider is our own fixture whose timing we set; nothing is learned about real providers.
   */
  method: 'measured' | 'controlled-fixture';
  samplesMs: number[];
  /** where the samples or the controlled timing are documented */
  source: string;
}

export interface DetectionPolicy {
  schema: 'shortpaid.detection-policy/1';
  /** human-readable name; never used alone to identify the policy (the digest does that) */
  name: string;
  providerScope: string;
  network: Network;
  graceMs: number;
  /** null = not calibrated: observation and review only, never recovery */
  calibration: PolicyCalibration | null;
}

const DOMAIN = 'shortpaid:detection-policy:v1';

/** sha256 over the domain-separated canonical form of the complete policy. */
export function policyDigest(p: DetectionPolicy): string {
  return sha256Hex(canonicalJson({ domain: DOMAIN, policy: p }));
}

/**
 * The policy as the matcher sees it. The version string carries the digest, so every evidence digest the matcher
 * computes is bound to the complete configuration (changing any field, even the calibration note, changes it).
 */
export function matcherPolicy(p: DetectionPolicy): Policy {
  return { version: `${p.name}#${policyDigest(p).slice(0, 16)}`, graceMs: p.graceMs };
}

export type PolicyRefusal =
  | 'POLICY_UNCALIBRATED'
  | 'POLICY_TOO_FEW_SAMPLES'
  | 'GRACE_BELOW_OBSERVED_LATENCY'
  | 'POLICY_SCOPE_MISMATCH'
  | 'POLICY_NETWORK_MISMATCH';

/** Minimum measured samples before a policy may support recovery, and required headroom over the slowest one. */
export const MIN_CALIBRATION_SAMPLES = 3;
export const GRACE_HEADROOM = 2;

/**
 * Whether a policy may support a recovery for this provider scope and network. Observation and review never need
 * this; only proposing or authorizing a recovery does.
 */
export function recoveryEligibility(
  p: DetectionPolicy,
  scope: { providerScope: string; network: Network },
): PolicyRefusal | null {
  if (p.providerScope !== scope.providerScope) return 'POLICY_SCOPE_MISMATCH';
  if (p.network !== scope.network) return 'POLICY_NETWORK_MISMATCH';
  const c = p.calibration;
  if (c === null) return 'POLICY_UNCALIBRATED';
  if (c.method === 'measured') {
    if (c.samplesMs.length < MIN_CALIBRATION_SAMPLES) return 'POLICY_TOO_FEW_SAMPLES';
    if (p.graceMs < GRACE_HEADROOM * Math.max(...c.samplesMs)) return 'GRACE_BELOW_OBSERVED_LATENCY';
  }
  return null;
}
