// Post-takeover §10-12: an operator who did not write Shortpaid configures a provider (the fixture, an anchor's
// SEP-24 records, or an export file), checks the configuration with `doctor`, and runs the runner, all without
// changing source. Independent providers are observation only, whatever the configuration asks for.
import { spawn } from 'node:child_process';
import { readFileSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, Networks, WebAuth } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { canResolve } from '@shortpaid/provider';
import { HorizonClient } from '@shortpaid/stellar';
import { parseConfig, type RunnerConfig } from '../apps/runner/src/config.ts';
import { doctor, envTemplate, writeEnvTemplate } from '../apps/runner/src/onboarding.ts';
import { MAX_IMPORT_BYTES, openProvider } from '../apps/runner/src/providers.ts';
import { tmpPath } from './helpers/fixtures.ts';
import { World } from './helpers/world.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const G = Keypair.random().publicKey();
const base = {
  STELLAR_NETWORK: 'testnet',
  TEST_DESTINATION: G,
  DEMO_OPERATOR_TOKEN: 'o'.repeat(32),
};

let w: World | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const exportDoc = (dest: string, t: number, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    schema: 'shortpaid.provider-export/1',
    provider: 'acme-pay',
    network: 'testnet',
    exported_at: new Date(t).toISOString(),
    records: [
      {
        id: 'r1',
        external_id: 'ORDER-1',
        asset: 'native',
        amount: '7.5',
        destination: dest,
        memo_type: 'text',
        memo: 'imp-1',
        state: 'pending_sender',
        version: 3,
        created_at: new Date(t - 60_000).toISOString(),
        expiry_at: new Date(t + 3_600_000).toISOString(),
        recipient: Keypair.random().publicKey(),
        ...over,
      },
    ],
  });

describe('provider configuration', () => {
  it('the fixture stays the default and still needs its loopback URL and token', () => {
    expect(() => parseConfig(base)).toThrow(/needs DEMO_PROVIDER_URL and DEMO_PROVIDER_TOKEN/);
    const c = parseConfig({
      ...base,
      DEMO_PROVIDER_URL: 'http://127.0.0.1:4100',
      DEMO_PROVIDER_TOKEN: 'p'.repeat(16),
    });
    expect(c.provider).toEqual({ kind: 'fixture', url: 'http://127.0.0.1:4100', token: 'p'.repeat(16) });
    expect(() =>
      parseConfig({
        ...base,
        DEMO_PROVIDER_URL: 'https://provider.example',
        DEMO_PROVIDER_TOKEN: 'p'.repeat(16),
      }),
    ).toThrow(/loopback/);
  });

  it('an independent provider is observation only: no resolve mode and no payout key', () => {
    const sep = {
      ...base,
      SHORTPAID_PROVIDER: 'sep24',
      SEP24_HOME_DOMAIN: 'testanchor.stellar.org',
      SEP24_AUTH_SECRET: Keypair.random().secret(),
      SEP24_TRACKED_IDS: 'a1, a2',
    };
    expect(parseConfig(sep).provider).toMatchObject({ kind: 'sep24', trackedIds: ['a1', 'a2'] });
    expect(() => parseConfig({ ...sep, SHORTPAID_MODE: 'resolve' })).toThrow(/observation only/);
    expect(() => parseConfig({ ...sep, TEST_PAYOUT_SECRET: Keypair.random().secret() })).toThrow(
      /observation only/,
    );
    expect(() => parseConfig({ ...sep, SEP24_TRACKED_IDS: ' , ' })).toThrow(/SEP24_TRACKED_IDS/);
    // a malformed key is reported by name, never echoed
    let msg = '';
    try {
      parseConfig({ ...sep, SEP24_AUTH_SECRET: 'SNOTAKEY-but-private-text' });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/SEP24_AUTH_SECRET/);
    expect(msg).not.toContain('private-text');
    expect(() => parseConfig({ ...sep, SEP24_TRACKED_IDS: 'a1,../x' })).toThrow(/SEP24_TRACKED_IDS/);
    expect(() => parseConfig({ ...sep, RECEIPT_ISSUER_SECRET: sep.SEP24_AUTH_SECRET })).toThrow(
      /keys are separated/,
    );
    const imp = { ...base, SHORTPAID_PROVIDER: 'import', PROVIDER_IMPORT_FILE: 'x.json' };
    expect(parseConfig(imp).provider).toEqual({ kind: 'import', file: 'x.json' });
    expect(() => parseConfig({ ...imp, SHORTPAID_MODE: 'resolve' })).toThrow(/observation only/);
    expect(() => parseConfig({ ...imp, PROVIDER_IMPORT_FILE: 'x.csv' })).toThrow(/CSV import needs/);
  });

  it('an import opens as a read-only port under an uncalibrated policy; an oversized file is refused unread', async () => {
    const file = tmpPath('export.json');
    writeFileSync(file, exportDoc(G, Date.now()));
    const cfg = parseConfig({ ...base, SHORTPAID_PROVIDER: 'import', PROVIDER_IMPORT_FILE: file });
    const { port, policy } = await openProvider(cfg);
    expect(port.scope).toBe('import:acme-pay');
    expect(canResolve(port)).toBe(false);
    expect(policy).toMatchObject({ providerScope: 'import:acme-pay', calibration: null });
    expect(await port.listIntents()).toHaveLength(1);

    const big = tmpPath('big.json');
    writeFileSync(big, '');
    truncateSync(big, MAX_IMPORT_BYTES + 1);
    await expect(
      openProvider(parseConfig({ ...base, SHORTPAID_PROVIDER: 'import', PROVIDER_IMPORT_FILE: big })),
    ).rejects.toThrow(/limit is/);
  });

  it('SEP-24 opens after a verified SEP-10 login, under the anchor measured policy, and cannot resolve', async () => {
    const server = Keypair.random();
    const user = Keypair.random();
    const host = 'testanchor.stellar.org';
    const anchorAccount = Keypair.random().publicKey();
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input));
      const ok = (b: unknown) => new Response(typeof b === 'string' ? b : JSON.stringify(b), { status: 200 });
      if (u.pathname === '/.well-known/stellar.toml')
        return ok(
          `NETWORK_PASSPHRASE = "${Networks.TESTNET}"\nSIGNING_KEY = "${server.publicKey()}"\nWEB_AUTH_ENDPOINT = "https://${host}/auth"\nTRANSFER_SERVER_SEP0024 = "https://${host}/sep24"\n`,
        );
      if (u.pathname === '/auth' && (init?.method ?? 'GET') === 'GET')
        return ok({
          transaction: WebAuth.buildChallengeTx(server, user.publicKey(), host, 300, Networks.TESTNET, host),
        });
      if (u.pathname === '/auth') return ok({ token: 'tkn' });
      if (u.pathname === '/sep24/transaction')
        return ok({
          transaction: {
            id: u.searchParams.get('id'),
            kind: 'withdrawal',
            status: 'pending_user_transfer_start',
            amount_in: '2',
            amount_in_asset: 'stellar:native',
            withdraw_anchor_account: anchorAccount,
            withdraw_memo: '42',
            withdraw_memo_type: 'id',
            started_at: '2026-12-19T08:57:36Z',
            from: user.publicKey(),
          },
        });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const cfg = parseConfig({
      ...base,
      TEST_DESTINATION: anchorAccount,
      SHORTPAID_PROVIDER: 'sep24',
      SEP24_HOME_DOMAIN: host,
      SEP24_AUTH_SECRET: user.secret(),
      SEP24_TRACKED_IDS: 'tx-1,tx-2',
    });
    const { port, policy } = await openProvider(cfg, { fetchImpl: fake });
    expect(port.scope).toBe('sep24:testanchor.stellar.org');
    expect(canResolve(port)).toBe(false);
    expect(policy.name).toBe('anchor-sdf-testnet-1');
    expect((await port.listIntents()).map((s) => s.intent.id)).toEqual(['sep24:tx-1', 'sep24:tx-2']);
    // a non-allowlisted anchor is refused before any request
    await expect(
      openProvider({ ...cfg, provider: { ...cfg.provider!, homeDomain: 'evil.example' } as never }),
    ).rejects.toThrow(/not an allowed anchor/);
  });
});

describe('init and doctor', () => {
  it('init writes a private template that never overwrites, with a generated token and blank keys', () => {
    const f = tmpPath('env.local');
    writeEnvTemplate(f, 'import');
    expect(statSync(f).mode & 0o077).toBe(0);
    const text = readFileSync(f, 'utf8');
    expect(text).toMatch(/^DEMO_OPERATOR_TOKEN=[0-9a-f]{48}$/m);
    expect(text).not.toMatch(/S[A-Z2-7]{55}/);
    expect(() => writeEnvTemplate(f, 'import')).toThrow(/already exists/);
    expect(envTemplate('sep24')).toMatch(/SHORTPAID_MODE=observe/);
    expect(envTemplate('fixture')).toMatch(/SHORTPAID_MODE=review/);
  });

  it('doctor passes a working import configuration and names what is weak', async () => {
    w = await World.create();
    const file = tmpPath('export.json');
    writeFileSync(file, exportDoc(w.receiving.publicKey, w.t));
    const cfg: RunnerConfig = parseConfig({
      ...base,
      TEST_DESTINATION: w.receiving.publicKey,
      STELLAR_HORIZON_URL: w.fh.url,
      SHORTPAID_ALLOW_LOOPBACK: '1',
      SHORTPAID_PROVIDER: 'import',
      PROVIDER_IMPORT_FILE: file,
    });
    const h = new HorizonClient({ baseUrl: w.fh.url, timeoutMs: 400, retries: 0 });
    const checks = await doctor(cfg, { horizon: h });
    const by = (n: string) => checks.find((c) => c.name === n);
    expect(by('horizon')?.status).toBe('PASS');
    expect(by('receiving account history')).toMatchObject({ status: 'PASS', detail: /creation/ });
    expect(by('provider')).toMatchObject({ status: 'PASS', detail: /import \(import:acme-pay\): 1 record/ });
    expect(by('mode')?.detail).toMatch(/no payout key/);
    expect(by('detection policy')).toMatchObject({ status: 'WARN', detail: /never recoveries/ });
    expect(checks.some((c) => c.status === 'FAIL')).toBe(false);

    // the wrong network, an unknown account and a record for another account are each named
    w.fh.passphrase = 'Public Global Stellar Network ; September 2015';
    const unknown = Keypair.random().publicKey();
    writeFileSync(file, exportDoc(unknown, w.t));
    const bad = await doctor({ ...cfg, receivingAccount: unknown }, { horizon: h });
    expect(bad.find((c) => c.name === 'horizon')).toMatchObject({
      status: 'FAIL',
      detail: /not the testnet/,
    });
    expect(bad.find((c) => c.name === 'receiving account')?.status).toBe('FAIL');
    w.fh.passphrase = Networks.TESTNET;
    const other = await doctor(cfg, { horizon: h });
    expect(other.find((c) => c.name === 'record destinations')?.status).toBe('WARN');
  });

  it('the CLI runs an import end to end without source changes: observe finds the miss and escalates it', async () => {
    w = await World.create({ wallClockOffsetMs: -300_000 });
    const file = tmpPath('export.json');
    writeFileSync(file, exportDoc(w.receiving.publicKey, w.t));
    w.fh.addPayment({
      from: w.customer.publicKey,
      to: w.receiving.publicKey,
      amount: '7.5000000',
      memoType: 'text',
      memo: 'imp-1',
    });
    // the payment is five minutes old; the ledger itself is current
    w.t = Date.now();
    w.fh.addPayment({ from: w.customer.publicKey, to: w.payout.publicKey, amount: '1.0000000' });
    const env = {
      PATH: process.env.PATH ?? '',
      ...base,
      TEST_DESTINATION: w.receiving.publicKey,
      STELLAR_HORIZON_URL: w.fh.url,
      SHORTPAID_ALLOW_LOOPBACK: '1',
      DB_PATH: tmpPath('cli.sqlite'),
      SHORTPAID_PROVIDER: 'import',
      SHORTPAID_MODE: 'observe',
      PROVIDER_IMPORT_FILE: file,
    };
    const run = (args: string[]) =>
      new Promise<{ code: number; out: string; err: string }>((res) => {
        const c = spawn(
          process.execPath,
          ['--disable-warning=ExperimentalWarning', 'apps/runner/src/cli.ts', ...args],
          {
            cwd: root,
            env,
          },
        );
        let out = '';
        let err = '';
        c.stdout.on('data', (d) => (out += d));
        c.stderr.on('data', (d) => (err += d));
        c.on('exit', (code) => res({ code: code ?? -1, out, err }));
      });
    const scan = await run(['scan']);
    expect(scan.code, scan.err).toBe(0);
    const sum = JSON.parse(scan.out);
    expect(sum.proposalBlocker).toBe('MODE_OBSERVE');
    expect(sum.verdicts).toContainEqual(
      expect.objectContaining({
        intent: 'import:acme-pay:r1',
        classification: 'MATCHED',
        proposal: false,
        escalate: 'MODE_OBSERVE',
      }),
    );
    const report = await run(['report', 'import:acme-pay:r1']);
    expect(JSON.parse(report.out).resolution.recommendedAction).toBe('ESCALATE_TO_PROVIDER');
    const propose = await run(['propose', 'import:acme-pay:r1']);
    expect(propose.code).not.toBe(0);
    const health = JSON.parse((await run(['health'])).out);
    expect(health).toMatchObject({
      mode: 'observe',
      provider: { scope: 'import:acme-pay', canResolve: false },
    });
    expect(health.ledger.historyOrigin).toMatchObject({ kind: 'creation' });
  });
});
