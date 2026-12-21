import { describe, expect, it } from 'vitest';
import { matcherPolicy, policyDigest, recoveryEligibility, type DetectionPolicy } from './policy.ts';

const base: DetectionPolicy = {
  schema: 'shortpaid.detection-policy/1',
  name: 'p',
  providerScope: 'sep24:example',
  network: 'testnet',
  graceMs: 120_000,
  calibration: { method: 'measured', samplesMs: [40_000, 30_000, 20_000], source: 'evidence' },
};
const scope = { providerScope: 'sep24:example', network: 'testnet' as const };

describe('detection policies (takeover H7)', () => {
  it('the digest binds every field: any change gives a different matcher version', () => {
    const v = matcherPolicy(base).version;
    expect(matcherPolicy({ ...base, graceMs: 120_001 }).version).not.toBe(v);
    expect(matcherPolicy({ ...base, calibration: { ...base.calibration!, source: 'x' } }).version).not.toBe(
      v,
    );
    expect(matcherPolicy({ ...base }).version).toBe(v);
    expect(policyDigest(base)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('an uncalibrated provider may observe but never support a recovery', () => {
    expect(recoveryEligibility({ ...base, calibration: null }, scope)).toBe('POLICY_UNCALIBRATED');
  });
  it('needs enough samples and headroom over the slowest observed latency', () => {
    expect(recoveryEligibility(base, scope)).toBeNull();
    expect(
      recoveryEligibility({ ...base, calibration: { ...base.calibration!, samplesMs: [1, 2] } }, scope),
    ).toBe('POLICY_TOO_FEW_SAMPLES');
    expect(recoveryEligibility({ ...base, graceMs: 79_999 }, scope)).toBe('GRACE_BELOW_OBSERVED_LATENCY');
  });
  it('a policy calibrated for one provider or network does not apply to another', () => {
    expect(recoveryEligibility(base, { ...scope, providerScope: 'fixture' })).toBe('POLICY_SCOPE_MISMATCH');
    expect(recoveryEligibility(base, { ...scope, network: 'public' })).toBe('POLICY_NETWORK_MISMATCH');
  });
});
