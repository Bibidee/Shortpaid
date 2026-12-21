/**
 * Onboarding for an operator who did not write Shortpaid (post-takeover §12): `init` writes a configuration
 * template, `doctor` checks a configuration against the real services before anything runs. Neither sends a
 * transaction, and neither prints a secret.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { canResolve } from '@shortpaid/provider';
import { HorizonClient, fetchLedgerHealth, fetchPaymentsPage, historyOrigin } from '@shortpaid/stellar';
import type { RunnerConfig } from './config.ts';
import { openProvider } from './providers.ts';

export type ProviderKind = 'fixture' | 'sep24' | 'import';

/** A configuration template. Tokens are generated; keys are left for the operator to fill in. */
export function envTemplate(kind: ProviderKind): string {
  const token = randomBytes(24).toString('hex');
  const common = [
    '# Shortpaid runner configuration. Keep this file out of Git (.env.local is ignored).',
    '# Writes are testnet-only. Check this file with: pnpm shortpaid doctor',
    'STELLAR_NETWORK=testnet',
    'DB_PATH=var/shortpaid.sqlite',
    '# the account your customers pay (public key, G...)',
    'TEST_DESTINATION=',
    '# token for approvals and the loopback operator API (generated; keep it private)',
    `DEMO_OPERATOR_TOKEN=${token}`,
    'GRACE_MS=30000',
  ];
  if (kind === 'fixture')
    return [
      ...common,
      'SHORTPAID_PROVIDER=fixture',
      '# the controlled provider fixture (loopback only): pnpm --filter @shortpaid/provider start',
      'DEMO_PROVIDER_URL=http://127.0.0.1:4100',
      'DEMO_PROVIDER_TOKEN=',
      '# observe | review | resolve. resolve also needs TEST_PAYOUT_SECRET (a funded TESTNET key, never mainnet)',
      'SHORTPAID_MODE=review',
      '# public key of the payout account, so review mode can record proposals without holding its key',
      'TEST_PAYOUT_ACCOUNT=',
      '# PROVIDER_SIGNING_KEY=   (pin the provider acknowledgement key: GET /identity on the fixture)',
      '# RECEIPT_ISSUER_SECRET=  (signs receipts only; a separate, unfunded key)',
      '',
    ].join('\n');
  if (kind === 'sep24')
    return [
      ...common,
      'SHORTPAID_PROVIDER=sep24',
      '# observation only: an anchor is never acted on',
      'SHORTPAID_MODE=observe',
      'SEP24_HOME_DOMAIN=testanchor.stellar.org',
      "# for SEP-24, TEST_DESTINATION above is the anchor's withdrawal account (withdraw_anchor_account)",
      '# your own testnet account key for SEP-10 login (reads your records; not the payout key)',
      'SEP24_AUTH_SECRET=',
      '# the SEP-24 transaction ids you opened with this anchor, comma-separated',
      'SEP24_TRACKED_IDS=',
      '',
    ].join('\n');
  return [
    ...common,
    'SHORTPAID_PROVIDER=import',
    '# observation only: an export is the provider statement at the time it was produced',
    'SHORTPAID_MODE=observe',
    '# .json (schema shortpaid.provider-export/1) or .csv (same fields as header)',
    'PROVIDER_IMPORT_FILE=',
    '# CSV only:',
    '# PROVIDER_IMPORT_NAME=acme-pay',
    '# PROVIDER_IMPORT_EXPORTED_AT=2026-12-20T10:00:00Z',
    '',
  ].join('\n');
}

/** Write the template; never overwrite an existing configuration. */
export function writeEnvTemplate(path: string, kind: ProviderKind): void {
  if (existsSync(path)) throw new Error(`${path} already exists; not overwritten`);
  writeFileSync(path, envTemplate(kind), { mode: 0o600 });
}

export interface Check {
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
}

/** Check a parsed configuration against the services it names. Read-only. */
export async function doctor(
  config: RunnerConfig,
  o: { horizon?: HorizonClient; fetchImpl?: typeof fetch; envFile?: string } = {},
): Promise<Check[]> {
  const out: Check[] = [];
  const add = (name: string, status: Check['status'], detail: string) => out.push({ name, status, detail });
  add('network', 'PASS', 'testnet (writes are testnet-only)');
  if (o.envFile && existsSync(o.envFile)) {
    const mode = statSync(o.envFile).mode & 0o077;
    add(
      'config file permissions',
      mode === 0 ? 'PASS' : 'WARN',
      mode === 0
        ? `${o.envFile} is private to its owner`
        : `${o.envFile} is readable by others: chmod 600 it`,
    );
  }
  const h = o.horizon ?? new HorizonClient({ baseUrl: config.horizonUrl });
  try {
    const lh = await fetchLedgerHealth(h);
    if (lh.networkPassphrase !== config.passphrase)
      add('horizon', 'FAIL', `Horizon serves "${lh.networkPassphrase}", not the testnet passphrase`);
    else add('horizon', 'PASS', `${config.horizonUrl} at ledger ${lh.latestLedger}`);
  } catch (e) {
    add('horizon', 'FAIL', `cannot read ${config.horizonUrl}: ${(e as Error).message}`);
  }
  try {
    const page = await fetchPaymentsPage(h, config.receivingAccount, config.network, null, 1);
    if (page.notFound) add('receiving account', 'FAIL', 'the receiving account does not exist on testnet');
    else {
      const origin = historyOrigin(config.receivingAccount, page.raw[0]);
      add(
        'receiving account history',
        origin.kind === 'creation' ? 'PASS' : 'WARN',
        origin.kind === 'creation'
          ? 'history starts at the account creation (complete)'
          : origin.kind === 'empty'
            ? 'no payments yet'
            : `history starts at a retention boundary (${origin.at}); payments older than that cannot be matched`,
      );
    }
  } catch (e) {
    add('receiving account', 'FAIL', `cannot read its payments: ${(e as Error).message}`);
  }
  try {
    const { port, policy, source } = await openProvider(
      config,
      o.fetchImpl ? { fetchImpl: o.fetchImpl } : {},
    );
    const snaps = await port.listIntents();
    add('provider', 'PASS', `${source.kind} (${port.scope}): ${snaps.length} record(s) readable`);
    const elsewhere = snaps.filter((x) => x.intent.destination !== config.receivingAccount).length;
    if (elsewhere > 0)
      add(
        'record destinations',
        'WARN',
        `${elsewhere} record(s) expect payment to another account than TEST_DESTINATION; they can never match (for SEP-24, TEST_DESTINATION is the anchor's withdrawal account)`,
      );
    const resolves = canResolve(port);
    const mode = config.mode ?? (config.payoutSecret && resolves ? 'resolve' : 'review');
    add(
      'mode',
      mode === 'resolve' && !resolves ? 'FAIL' : 'PASS',
      mode === 'resolve'
        ? resolves
          ? 'resolve: approvals and one payout per obligation'
          : 'resolve was asked for, but this provider cannot resolve'
        : `${mode}: no payout key is used`,
    );
    add(
      'detection policy',
      policy.calibration ? 'PASS' : 'WARN',
      policy.calibration
        ? `${policy.name} (${policy.calibration.method})`
        : `${policy.name}: uncalibrated, so findings are escalations, never recoveries`,
    );
  } catch (e) {
    add('provider', 'FAIL', `cannot open the provider: ${(e as Error).message}`);
  }
  if (config.payoutSecret && !config.providerSigningKey)
    add(
      'acknowledgement signer',
      'WARN',
      'PROVIDER_SIGNING_KEY is not pinned: acknowledgements cannot be verified',
    );
  if (!config.issuerSecret)
    add('receipts', 'WARN', 'RECEIPT_ISSUER_SECRET is not set: receipts are unsigned');
  return out;
}
