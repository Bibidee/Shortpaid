import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { startOperatorServer, type OperatorServer } from '@shortpaid/runner';
import { World } from './helpers/world.ts';

const tok = 'o'.repeat(32);
let w: World;
let srv: OperatorServer | undefined;
afterEach(async () => {
  await srv?.close();
  srv = undefined;
  await w?.close();
});

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');

async function missed(w: World) {
  const s = await w.createIntent('2.0000000');
  await w.drop(s);
  w.customerPays(s);
  await w.runPastGrace();
  return s.intent.id;
}

describe('operator API (R11)', () => {
  const call = (url: string, path: string, init: RequestInit & { token?: string | null } = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? tok}` }),
        ...((init.headers as Record<string, string>) ?? {}),
      },
    });

  it('rejects missing/wrong tokens and foreign origins before any action', async () => {
    w = await World.create();
    const id = await missed(w);
    await w.recon.propose(id);
    srv = await startOperatorServer(w.recon, { token: tok });
    expect((await call(srv.url, '/api/cases', { token: null })).status).toBe(401);
    expect((await call(srv.url, '/api/cases', { token: 'x'.repeat(32) })).status).toBe(401);
    expect((await call(srv.url, '/api/cases', { token: 'short' })).status).toBe(401);
    expect(
      (await call(srv.url, `/api/cases/${id}/approve`, { method: 'POST', token: 'wrong'.repeat(8) })).status,
    ).toBe(401);
    // browser-style cross-site request: same valid token but a foreign Origin
    const evil = await call(srv.url, `/api/cases/${id}/approve`, {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.status).toBe(403);
    expect(w.store.getRecovery(id)?.state).toBe('PROPOSED');
    expect(w.payoutsOnLedger()).toBe(0);
    expect(w.store.listAudit().filter((a) => a.event === 'APPROVED')).toHaveLength(0);
  });

  it('validates ids and body size and never leaks stack traces, keys or file paths', async () => {
    w = await World.create();
    srv = await startOperatorServer(w.recon, { token: tok });
    for (const bad of ['..%2F..%2Fetc%2Fpasswd', 'a'.repeat(200), '%00', "x'%20OR%201=1"]) {
      const r = await call(srv.url, `/api/cases/${bad}`);
      expect([404]).toContain(r.status);
    }
    const big = await call(srv.url, '/api/scan', { method: 'POST', body: 'x'.repeat(10_000) });
    expect(big.status).toBe(413);
    const unknown = await call(srv.url, '/api/cases/ext-nope/approve', { method: 'POST' });
    expect(unknown.status).toBe(404);
    const text = await (await call(srv.url, '/api/cases/ext-nope')).text();
    expect(text).not.toMatch(/stack|node_modules|\/home\/|S[A-Z2-7]{55}/);
  });

  it('opens cases of independent providers (scoped ids with ":") and closes a review only with a note', async () => {
    w = await World.create();
    const id = await missed(w);
    await w.recon.propose(id);
    await w.recon.approve(id, 'operator');
    w.newReconciler((p) => {
      if (p === 'afterProviderClaim') throw new Error('crash');
    });
    await w.recon.execute(id).catch(() => undefined);
    w.newReconciler();
    await w.advance(16 * 60_000);
    expect((await w.recon.execute(id)).status).toBe('REVIEW');
    // a scoped id as an imported provider would produce it
    w.store.upsertIntentSnapshot({
      providerScope: 'import:acme-pay',
      intent: { ...w.store.getIntent(id)!, id: 'import:acme-pay:r1', externalId: 'r1' },
      providerState: 'pending_sender',
      providerVersion: 1,
      claimKey: null,
    });
    srv = await startOperatorServer(w.recon, { token: tok });
    const scoped = await call(srv.url, `/api/cases/${encodeURIComponent('import:acme-pay:r1')}`);
    expect(scoped.status).toBe(200);
    expect((await scoped.json()).intent.id).toBe('import:acme-pay:r1');
    const close = (body: string) =>
      call(srv!.url, `/api/cases/${id}/close-review`, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
      });
    expect((await close('{}')).status).toBe(400);
    expect((await close('not json')).status).toBe(400);
    const ok = await close(JSON.stringify({ note: 'refunded by the provider' }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, providerClaimRetained: true });
    expect(w.store.getRecovery(id)?.state).toBe('REVOKED');
    expect((await close(JSON.stringify({ note: 'again' }))).status).toBe(409);
    // release finding D1: the closed case's provider claim can be released through the API
    const release = (body: string) =>
      call(srv!.url, `/api/cases/${id}/release-claim`, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
      });
    expect((await release('{}')).status).toBe(400);
    const rel = await release(JSON.stringify({ note: 'provider takes the obligation back' }));
    expect(rel.status).toBe(200);
    expect(await rel.json()).toEqual({ ok: true, mode: 'provider', idempotent: false });
    expect((await release(JSON.stringify({ note: 'again please' }))).status).toBe(409);
    const detail = await (await call(srv.url, `/api/cases/${id}`)).json();
    expect(detail.recovery.providerClaimReleasedAt).not.toBeNull();
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('approves through the API exactly once and exposes no secrets or envelope', async () => {
    w = await World.create();
    const id = await missed(w);
    await w.recon.scan();
    srv = await startOperatorServer(w.recon, { token: tok });
    expect((await call(srv.url, `/api/cases/${id}/propose`, { method: 'POST' })).status).toBe(201);
    const first = await call(srv.url, `/api/cases/${id}/approve`, { method: 'POST' });
    expect(first.status).toBe(200);
    const second = await call(srv.url, `/api/cases/${id}/approve`, { method: 'POST' });
    expect(second.status).toBe(409);
    const run = await (await call(srv.url, `/api/cases/${id}/resume`, { method: 'POST' })).json();
    expect(run).toMatchObject({ status: 'CONFIRMED' });
    expect(w.payoutsOnLedger()).toBe(1);
    const view = await (await call(srv.url, `/api/cases/${id}`)).text();
    expect(view).not.toContain(w.payout.secret);
    expect(view).not.toContain('signedEnvelopeXdr');
    expect(view).not.toMatch(/S[A-Z2-7]{55}/);
  });
});

describe('CLI refusals (R11)', () => {
  function runCli(
    args: string[],
    env: Record<string, string>,
  ): Promise<{ code: number; out: string; err: string }> {
    return new Promise((resolve) => {
      const c = spawn(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', 'apps/runner/src/cli.ts', ...args],
        { cwd: root, env: { PATH: process.env.PATH ?? '', ...env } },
      );
      let out = '';
      let err = '';
      c.stdout.on('data', (d) => (out += d));
      c.stderr.on('data', (d) => (err += d));
      c.on('exit', (code) => resolve({ code: code ?? -1, out, err }));
    });
  }

  it('approve fails closed without --network testnet, without a matching --confirm, or with a bad operator token', async () => {
    w = await World.create({ wallClockOffsetMs: -120_000 });
    const id = await missed(w);
    await w.recon.propose(id);
    const env = {
      STELLAR_NETWORK: 'testnet',
      STELLAR_HORIZON_URL: w.fh.url,
      SHORTPAID_ALLOW_LOOPBACK: '1',
      DB_PATH: w.dbPath,
      TEST_DESTINATION: w.receiving.publicKey,
      TEST_PAYOUT_SECRET: w.payout.secret,
      DEMO_PROVIDER_URL: w.provider.url,
      DEMO_PROVIDER_TOKEN: w.provider.providerToken,
      DEMO_OPERATOR_TOKEN: tok,
    };
    const noNet = await runCli(['approve', id, '--confirm', id, '--operator-token', tok], env);
    expect(noNet.code).toBe(2);
    const noConfirm = await runCli(['approve', id, '--network', 'testnet', '--operator-token', tok], env);
    expect(noConfirm.code).toBe(2);
    const badTok = await runCli(
      ['approve', id, '--confirm', id, '--network', 'testnet', '--operator-token', 'nope'],
      env,
    );
    expect(badTok.code).toBe(3);
    const mainnet = await runCli(['scan'], { ...env, STELLAR_NETWORK: 'public' });
    expect(mainnet.code).toBe(1);
    expect(mainnet.err).toMatch(/only STELLAR_NETWORK=testnet/);
    const badHorizon = await runCli(['scan'], { ...env, SHORTPAID_ALLOW_LOOPBACK: '0' });
    expect(badHorizon.err).toMatch(/allowlist/);
    for (const r of [noNet, noConfirm, badTok, mainnet, badHorizon])
      expect(r.out + r.err).not.toContain(w.payout.secret);
    expect(w.store.getRecovery(id)?.state).toBe('PROPOSED');
    expect(w.payoutsOnLedger()).toBe(0);
    // the unauthenticated attempt is audited
    expect(w.store.listAudit(id).some((a) => a.event === 'APPROVAL_DENIED')).toBe(true);
  });

  it('close-review closes an unsigned REVIEW case as no payout, only with confirm, a note and the token', async () => {
    w = await World.create({ wallClockOffsetMs: -120_000 });
    const id = await missed(w);
    await w.recon.propose(id);
    await w.recon.approve(id, 'operator');
    // the claim succeeds, the process dies, and the approval window ends before anything is signed
    w.newReconciler((p) => {
      if (p === 'afterProviderClaim') throw new Error('crash');
    });
    await w.recon.execute(id).catch(() => undefined);
    w.newReconciler();
    await w.advance(16 * 60_000);
    expect((await w.recon.execute(id)).status).toBe('REVIEW');
    w.store.db.close();
    (w as unknown as { store?: unknown }).store = undefined;
    const env = {
      STELLAR_NETWORK: 'testnet',
      STELLAR_HORIZON_URL: w.fh.url,
      SHORTPAID_ALLOW_LOOPBACK: '1',
      DB_PATH: w.dbPath,
      TEST_DESTINATION: w.receiving.publicKey,
      TEST_PAYOUT_SECRET: w.payout.secret,
      DEMO_PROVIDER_URL: w.provider.url,
      DEMO_PROVIDER_TOKEN: w.provider.providerToken,
      DEMO_OPERATOR_TOKEN: tok,
    };
    const base = [
      'close-review',
      id,
      '--confirm',
      id,
      '--note',
      'refunded by the provider',
      '--operator-token',
    ];
    expect((await runCli(['close-review', id, '--note', 'x y z', '--operator-token', tok], env)).code).toBe(
      2,
    );
    expect((await runCli(['close-review', id, '--confirm', id, '--operator-token', tok], env)).code).toBe(2);
    expect((await runCli([...base, 'nope'], env)).code).toBe(3);
    const ok = await runCli([...base, tok], env);
    expect(ok.code, ok.err).toBe(0);
    expect(JSON.parse(ok.out)).toEqual({ ok: true, providerClaimRetained: true });
    w.newReconciler();
    expect(w.store.getRecovery(id)?.state).toBe('REVOKED');
    expect(w.store.listAudit(id).map((a) => a.event)).toEqual(
      expect.arrayContaining(['REVIEW_CLOSE_DENIED', 'REVIEW_RESOLVED_NO_PAYOUT']),
    );
    // release finding D1: release the claim from the CLI, with the same confirm, note and token rules
    w.store.db.close();
    (w as unknown as { store?: unknown }).store = undefined;
    const rel = [
      'release-claim',
      id,
      '--confirm',
      id,
      '--note',
      'provider takes it back',
      '--operator-token',
    ];
    expect((await runCli([...rel, 'nope'], env)).code).toBe(3);
    expect((await runCli(['release-claim', id, '--note', 'x y z', '--operator-token', tok], env)).code).toBe(
      2,
    );
    const released = await runCli([...rel, tok], env);
    expect(released.code, released.err).toBe(0);
    expect(JSON.parse(released.out)).toEqual({ ok: true, mode: 'provider', idempotent: false });
    w.newReconciler();
    expect(w.store.getRecovery(id)?.providerClaimReleasedAt).not.toBeNull();
    expect(w.payoutsOnLedger()).toBe(0);
  });

  it('a valid CLI approval executes exactly one payout (separate OS process)', async () => {
    w = await World.create({ wallClockOffsetMs: -120_000 });
    const id = await missed(w);
    await w.recon.propose(id);
    const env = {
      STELLAR_NETWORK: 'testnet',
      STELLAR_HORIZON_URL: w.fh.url,
      SHORTPAID_ALLOW_LOOPBACK: '1',
      DB_PATH: w.dbPath,
      TEST_DESTINATION: w.receiving.publicKey,
      TEST_PAYOUT_SECRET: w.payout.secret,
      DEMO_PROVIDER_URL: w.provider.url,
      DEMO_PROVIDER_TOKEN: w.provider.providerToken,
      DEMO_OPERATOR_TOKEN: tok,
    };
    const ok = await runCli(
      ['approve', id, '--confirm', id, '--network', 'testnet', '--operator-token', tok],
      env,
    );
    expect(ok.code, ok.err).toBe(0);
    expect(JSON.parse(ok.out)).toMatchObject({ status: 'CONFIRMED' });
    const again = await runCli(
      ['approve', id, '--confirm', id, '--network', 'testnet', '--operator-token', tok],
      env,
    );
    expect(again.code).toBe(4);
    expect(w.payoutsOnLedger()).toBe(1);
  });
});
