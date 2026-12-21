import { existsSync } from 'node:fs';
import { z } from 'zod';
import { type DetectionPolicy } from '@shortpaid/core';
import { TESTNET_HORIZON, TESTNET_PASSPHRASE } from '@shortpaid/stellar';

/** Hosts a runner may talk to for ledger reads. Everything else fails closed. */
const ALLOWED_HORIZON = new Set([TESTNET_HORIZON]);

const schema = z.object({
  STELLAR_NETWORK: z.literal('testnet', {
    error: 'only STELLAR_NETWORK=testnet is supported: Shortpaid never writes to mainnet',
  }),
  STELLAR_HORIZON_URL: z.string().url().default(TESTNET_HORIZON),
  DB_PATH: z.string().min(1).default('var/shortpaid.sqlite'),
  TEST_DESTINATION: z
    .string()
    .regex(/^G[A-Z2-7]{55}$/, 'TEST_DESTINATION must be the receiving account public key'),
  TEST_PAYOUT_SECRET: z
    .string()
    .regex(/^S[A-Z2-7]{55}$/)
    .optional(),
  TEST_PAYOUT_ACCOUNT: z
    .string()
    .regex(/^G[A-Z2-7]{55}$/)
    .optional(),
  DEMO_PROVIDER_URL: z.string().url(),
  DEMO_PROVIDER_TOKEN: z.string().min(16),
  DEMO_OPERATOR_TOKEN: z.string().min(16),
  GRACE_MS: z.coerce.number().int().min(1000).max(3_600_000).default(30_000),
  /** testnet-only per-payout cap in stroops (default 10 XLM) */
  PAYOUT_CAP_STROOPS: z.coerce.bigint().min(1n).max(1_000_000_000n).default(100_000_000n),
  VALID_WINDOW_SECONDS: z.coerce.number().int().min(30).max(3600).default(600),
  /** observe: no proposals, no key · review: proposals, no key · resolve: approvals and one payout (needs the key) */
  SHORTPAID_MODE: z.enum(['observe', 'review', 'resolve']).optional(),
  /** public key the fixture provider signs acknowledgements with (pinned; see GET /identity on the fixture) */
  PROVIDER_SIGNING_KEY: z
    .string()
    .regex(/^G[A-Z2-7]{55}$/)
    .optional(),
  /** receipt issuer signing secret; signs receipts only and must never be a funded account's key */
  RECEIPT_ISSUER_SECRET: z
    .string()
    .regex(/^S[A-Z2-7]{55}$/)
    .optional(),
  /** tests only: allow a loopback Horizon (the fake) */
  SHORTPAID_ALLOW_LOOPBACK: z.enum(['0', '1']).default('0'),
});

export type RunnerConfig = {
  network: 'testnet';
  passphrase: string;
  horizonUrl: string;
  dbPath: string;
  receivingAccount: string;
  payoutSecret: string | undefined;
  /** the payout account's public key, so review mode can record proposals without holding the key */
  payoutAccount?: string;
  providerUrl: string;
  providerToken: string;
  operatorToken: string;
  graceMs: number;
  payoutCapStroops: bigint;
  validWindowSeconds: number;
  /** the detection policy for the configured provider; defaults to the controlled-fixture policy */
  policy?: DetectionPolicy;
  /** observe | review | resolve; default: resolve when a payout key and a resolving provider are present, else review */
  mode?: 'observe' | 'review' | 'resolve';
  /** pinned public key (G...) the provider signs acknowledgements with; other signers are not accepted */
  providerSigningKey?: string;
  /** secret (S...) the runner signs resolution receipts with; it only signs statements and never holds funds */
  issuerSecret?: string;
};

/**
 * The only provider this runner is wired to is the controlled fixture (DEMO_PROVIDER_URL must be loopback). Its
 * callback timing is ours (delivery at detection, retries at +2 s and +4 s, then abandoned), so the policy is
 * calibrated by construction, says so, and teaches nothing about any real provider's latency.
 */
export function fixturePolicy(graceMs: number): DetectionPolicy {
  return {
    schema: 'shortpaid.detection-policy/1',
    name: 'fixture-controlled',
    providerScope: 'fixture',
    network: 'testnet',
    graceMs,
    calibration: {
      method: 'controlled-fixture',
      samplesMs: [],
      source: 'packages/provider/src/server.ts DEFAULT_SCHEDULE [0, 2000, 4000]; timing set by the fixture',
    },
  };
}

export function loadEnvFile(path = '.env.local'): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

export function parseConfig(env: Record<string, string | undefined>): RunnerConfig {
  const r = schema.safeParse(env);
  if (!r.success)
    throw new Error(
      'invalid configuration: ' + r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    );
  const c = r.data;
  const loopback = /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(c.STELLAR_HORIZON_URL);
  if (!(
    ALLOWED_HORIZON.has(c.STELLAR_HORIZON_URL.replace(/\/$/, '')) ||
    (loopback && c.SHORTPAID_ALLOW_LOOPBACK === '1')
  ))
    throw new Error('invalid configuration: STELLAR_HORIZON_URL is not on the allowlist');
  if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(c.DEMO_PROVIDER_URL))
    throw new Error(
      'invalid configuration: DEMO_PROVIDER_URL must be a loopback URL (the controlled fixture never leaves the session)',
    );
  if (c.SHORTPAID_MODE && c.SHORTPAID_MODE !== 'resolve' && c.TEST_PAYOUT_SECRET)
    throw new Error(
      `invalid configuration: SHORTPAID_MODE=${c.SHORTPAID_MODE} must not be given TEST_PAYOUT_SECRET (no signing key outside resolve)`,
    );
  if (c.RECEIPT_ISSUER_SECRET && c.RECEIPT_ISSUER_SECRET === c.TEST_PAYOUT_SECRET)
    throw new Error(
      'invalid configuration: RECEIPT_ISSUER_SECRET must not be the payout key (keys are separated)',
    );
  return {
    network: 'testnet',
    passphrase: TESTNET_PASSPHRASE,
    horizonUrl: c.STELLAR_HORIZON_URL.replace(/\/$/, ''),
    dbPath: c.DB_PATH,
    receivingAccount: c.TEST_DESTINATION,
    payoutSecret: c.TEST_PAYOUT_SECRET,
    providerUrl: c.DEMO_PROVIDER_URL.replace(/\/$/, ''),
    providerToken: c.DEMO_PROVIDER_TOKEN,
    operatorToken: c.DEMO_OPERATOR_TOKEN,
    graceMs: c.GRACE_MS,
    payoutCapStroops: c.PAYOUT_CAP_STROOPS,
    validWindowSeconds: c.VALID_WINDOW_SECONDS,
    ...(c.SHORTPAID_MODE ? { mode: c.SHORTPAID_MODE } : {}),
    ...(c.TEST_PAYOUT_ACCOUNT ? { payoutAccount: c.TEST_PAYOUT_ACCOUNT } : {}),
    ...(c.PROVIDER_SIGNING_KEY ? { providerSigningKey: c.PROVIDER_SIGNING_KEY } : {}),
    ...(c.RECEIPT_ISSUER_SECRET ? { issuerSecret: c.RECEIPT_ISSUER_SECRET } : {}),
  };
}
