import { describe, expect, it } from 'vitest';
import { Keypair, Networks, WebAuth } from '@stellar/stellar-sdk';
import { DEFAULT_POLICY, evaluate, type LedgerOperation } from '@shortpaid/core';
import {
  AnchorClient,
  checkAnchorClaim,
  mapSep24Status,
  mapSep24Withdrawal,
  parseStellarToml,
  policyForAnchor,
  redactSep24,
  type Sep24Record,
} from './index.ts';

// Shape copied from a real SDF test-anchor record (ids/keys below are throwaway testnet values).
const ANCHOR = 'GBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BXVQF';
const USER = 'GBITXF46R5NMPVDI72XIZXHSKNN7PFURZNXDPDA4KLYAR4KGL4EZDSG5';
const rec = (over: Partial<Sep24Record> = {}): Sep24Record => ({
  id: 'd4d8ebe9-2769-4836-a1d4-b2e987aceb2a',
  kind: 'withdrawal',
  status: 'pending_user_transfer_start',
  amount_in: '2',
  amount_in_asset: 'stellar:native',
  withdraw_anchor_account: ANCHOR,
  withdraw_memo: '9163383818664441458',
  withdraw_memo_type: 'id',
  started_at: '2026-12-19T08:57:36.461002Z',
  from: USER,
  ...over,
});
const op = (over: Partial<LedgerOperation> = {}): LedgerOperation => ({
  operationId: '100',
  txHash: 'a'.repeat(64),
  network: 'testnet',
  type: 'payment',
  source: USER,
  destination: ANCHOR,
  asset: { type: 'native' },
  amountStroops: 20_000_000n,
  memo: { type: 'id', value: '9163383818664441458' },
  success: true,
  closedAt: '2026-12-19T08:58:35Z',
  ...over,
});
const judge = (
  r: Sep24Record,
  ops: LedgerOperation[],
  now = '2026-12-19T09:10:00Z',
  policy = DEFAULT_POLICY,
) => {
  const m = mapSep24Withdrawal(r);
  if (!m) throw new Error('unmapped');
  return evaluate({
    intents: [m.intent],
    ops,
    provider: { [m.intent.id]: m.provider },
    ledger: 'ok',
    now,
    policy,
  })[0];
};

describe('SEP-24 mapping', () => {
  it('maps a pending withdrawal to an intent the matcher understands', () => {
    const m = mapSep24Withdrawal(rec());
    expect(m?.intent).toMatchObject({
      destination: ANCHOR,
      amountStroops: 20_000_000n,
      memo: { type: 'id', value: '9163383818664441458' },
      asset: { type: 'native' },
      recipient: USER,
    });
    expect(m?.provider.state).toBe('pending_sender');
  });
  it('skips deposits and records without an anchor account', () => {
    expect(mapSep24Withdrawal(rec({ kind: 'deposit' }))).toBeNull();
    expect(mapSep24Withdrawal(rec({ withdraw_anchor_account: undefined, status: 'incomplete' }))).toBeNull();
  });
  it('maps statuses conservatively; unknown statuses pass through and are refused', () => {
    expect(mapSep24Status('completed')).toBe('completed');
    expect(mapSep24Status('pending_anchor')).toBe('pending_receiver');
    expect(mapSep24Status('too_small')).toBe('error');
    expect(mapSep24Status('something_new')).toBe('sep24:something_new');
  });
  it('parses issued assets exactly', () => {
    const m = mapSep24Withdrawal(
      rec({ amount_in_asset: 'stellar:SRT:GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B' }),
    );
    expect(m?.intent.asset).toEqual({
      type: 'credit_alphanum4',
      code: 'SRT',
      issuer: 'GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B',
    });
    expect(() => mapSep24Withdrawal(rec({ amount_in_asset: 'iso4217:USD' }))).toThrow(RangeError);
  });
  it('uses user_action_required_by as the window end when present', () => {
    const m = mapSep24Withdrawal(rec({ user_action_required_by: '2026-12-19T09:30:00Z' }));
    expect(m?.intent.expiryAt).toBe('2026-12-19T09:30:00.000Z');
  });
});

describe('frozen matcher over anchor records', () => {
  it('healthy: anchor already processed the payment -> untouched, no proposal', () => {
    const v = judge(rec({ status: 'completed', stellar_transaction_id: 'a'.repeat(64) }), [op()]);
    expect(v).toMatchObject({ classification: 'ALREADY_PROCESSED', proposal: false });
  });
  it('missed: exact payment on ledger, anchor still waiting after grace -> discrepancy with evidence digest', () => {
    const v = judge(rec(), [op()]);
    expect(v).toMatchObject({ classification: 'MATCHED', proposal: true });
    expect(v?.evidenceDigest).toMatch(/^[0-9a-f]{64}$/);
  });
  it('within grace the anchor is given time', () => {
    const v = judge(rec(), [op()], '2026-12-19T08:58:50Z');
    expect(v).toMatchObject({ classification: 'MATCHED', proposal: false, hold: 'WITHIN_GRACE' });
  });
  it('wrong memo -> refused for review, never proposed', () => {
    const v = judge(rec(), [op({ memo: { type: 'text', value: 'wrong' } })]);
    expect(v).toMatchObject({ classification: 'REVIEW', reason: 'MEMO_MISMATCH', proposal: false });
  });
  it('wrong amount with right memo -> refused', () => {
    const v = judge(rec(), [op({ amountStroops: 15_000_000n })]);
    expect(v).toMatchObject({ classification: 'REVIEW', reason: 'AMOUNT_MISMATCH', proposal: false });
  });
  it('paid twice -> ambiguous, refused even though the anchor completed', () => {
    const v = judge(rec({ status: 'completed' }), [op(), op({ operationId: '101', txHash: 'b'.repeat(64) })]);
    expect(v).toMatchObject({ classification: 'REVIEW', reason: 'AMBIGUOUS_ONE_TO_MANY', proposal: false });
  });
  it('no payment -> waiting', () => {
    expect(judge(rec(), [])).toMatchObject({ classification: 'WAITING', proposal: false });
  });
  it('unknown anchor status -> inconclusive', () => {
    expect(judge(rec({ status: 'something_new' }), [op()])).toMatchObject({
      classification: 'INCONCLUSIVE',
      reason: 'PROVIDER_STATE_UNKNOWN',
    });
  });
});

describe('anchor claim cross-check', () => {
  it('consistent, missing and mismatching claims', () => {
    expect(checkAnchorClaim(rec(), [op()])).toEqual({ result: 'NO_CLAIM' });
    const claimed = rec({ status: 'completed', stellar_transaction_id: 'a'.repeat(64) });
    expect(checkAnchorClaim(claimed, [op()])).toEqual({ result: 'CONSISTENT', operationId: '100' });
    expect(checkAnchorClaim(claimed, [])).toMatchObject({ result: 'CLAIM_NOT_ON_LEDGER' });
    expect(checkAnchorClaim(claimed, [op({ amountStroops: 1n })])).toMatchObject({
      result: 'CLAIM_MISMATCH',
      reasons: ['AMOUNT'],
    });
  });
  it('two operations that each satisfy the claim are ambiguous, not consistent (review K3)', () => {
    const claimed = rec({ status: 'completed', stellar_transaction_id: 'a'.repeat(64) });
    expect(checkAnchorClaim(claimed, [op(), op({ operationId: '101' })])).toMatchObject({
      result: 'CLAIM_MISMATCH',
      reasons: ['AMBIGUOUS'],
    });
  });
  it('a payment from a different account than the record names is a mismatch (review K3)', () => {
    const claimed = rec({ status: 'completed', stellar_transaction_id: 'a'.repeat(64) });
    expect(checkAnchorClaim(claimed, [op({ source: ANCHOR })])).toMatchObject({
      result: 'CLAIM_MISMATCH',
      reasons: ['SOURCE'],
    });
  });
});

describe('client safety', () => {
  const toml = (pass = Networks.TESTNET, host = 'testanchor.stellar.org', key = 'GA') =>
    `NETWORK_PASSPHRASE = "${pass}"\nSIGNING_KEY = "${key}"\nWEB_AUTH_ENDPOINT = "https://${host}/auth"\nTRANSFER_SERVER_SEP0024 = "https://${host}/sep24"\n`;
  it('refuses non-allow-listed anchors, mainnet and foreign endpoints', () => {
    expect(() => new AnchorClient({ homeDomain: 'evil.example' })).toThrow(/not an allowed anchor/);
    expect(() => parseStellarToml(toml(Networks.PUBLIC), 'testanchor.stellar.org')).toThrow(/not testnet/);
    expect(() => parseStellarToml(toml(Networks.TESTNET, 'evil.example'), 'testanchor.stellar.org')).toThrow(
      /allow-list/,
    );
  });
  it('redacts token-bearing fields', () => {
    expect(redactSep24({ id: 'x', more_info_url: 'https://x?token=t', url: 'u', status: 's' })).toEqual({
      id: 'x',
      status: 's',
    });
  });
  it('SEP-10: verifies the anchor signature, signs, and reads a redacted record (fake transport)', async () => {
    const server = Keypair.random();
    const user = Keypair.random();
    const host = 'testanchor.stellar.org';
    let signedBack = '';
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input));
      const ok = (b: unknown, s = 200) =>
        new Response(typeof b === 'string' ? b : JSON.stringify(b), { status: s });
      if (u.pathname === '/.well-known/stellar.toml')
        return ok(toml(Networks.TESTNET, host, server.publicKey()));
      if (u.pathname === '/auth' && (init?.method ?? 'GET') === 'GET')
        return ok({
          transaction: WebAuth.buildChallengeTx(server, user.publicKey(), host, 300, Networks.TESTNET, host),
        });
      if (u.pathname === '/auth') {
        signedBack = JSON.parse(String(init?.body)).transaction;
        return ok({ token: 'tkn' });
      }
      if (u.pathname === '/sep24/transaction') {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tkn');
        return ok({ transaction: { ...rec(), more_info_url: 'https://x?token=secret' } });
      }
      return ok({}, 404);
    }) as typeof fetch;
    const c = new AnchorClient({ homeDomain: host, fetchImpl: fake });
    await c.authenticate(user);
    expect(
      WebAuth.verifyChallengeTxSigners(
        signedBack,
        server.publicKey(),
        Networks.TESTNET,
        [user.publicKey()],
        host,
        host,
      ),
    ).toEqual([user.publicKey()]);
    const { raw, record } = await c.getTransaction(rec().id);
    expect(raw).not.toHaveProperty('more_info_url');
    expect(record.status).toBe('pending_user_transfer_start');
  });
  it('SEP-10: refuses a challenge not signed by the anchor key', async () => {
    const server = Keypair.random();
    const impostor = Keypair.random();
    const user = Keypair.random();
    const host = 'testanchor.stellar.org';
    const fake = (async (input: string | URL | Request) => {
      const u = new URL(String(input));
      if (u.pathname === '/.well-known/stellar.toml')
        return new Response(toml(Networks.TESTNET, host, server.publicKey()));
      return new Response(
        JSON.stringify({
          transaction: WebAuth.buildChallengeTx(
            impostor,
            user.publicKey(),
            host,
            300,
            Networks.TESTNET,
            host,
          ),
        }),
      );
    }) as typeof fetch;
    await expect(
      new AnchorClient({ homeDomain: host, fetchImpl: fake }).authenticate(user),
    ).rejects.toThrow();
  });
});

describe('provider-specific grace (observed SDF anchor latency 31-40 s)', () => {
  // payment closed 08:58:35; the healthy anchor record is still pending 35 s later, as observed in SP-ANCHOR-1
  const at35s = '2026-12-19T08:59:10Z';
  it('the frozen 30 s policy WOULD propose for a healthy-but-slow anchor (the hazard)', () => {
    expect(judge(rec(), [op()], at35s, DEFAULT_POLICY)).toMatchObject({
      classification: 'MATCHED',
      proposal: true,
    });
  });
  it('the measured anchor policy holds the same reading within grace', () => {
    const p = policyForAnchor('testanchor.stellar.org');
    expect(judge(rec(), [op()], at35s, p)).toMatchObject({ proposal: false, hold: 'WITHIN_GRACE' });
    expect(judge(rec(), [op()], '2026-12-19T09:00:30Z', p)).toMatchObject({ proposal: false }); // 115 s
  });
  it('a genuine miss is still flagged once the measured grace has passed', () => {
    const p = policyForAnchor('testanchor.stellar.org');
    expect(judge(rec(), [op()], '2026-12-19T09:00:36Z', p)).toMatchObject({
      classification: 'MATCHED',
      proposal: true,
    });
  });
  it('a completed record is never a proposal under any policy', () => {
    const p = policyForAnchor('testanchor.stellar.org');
    expect(judge(rec({ status: 'completed' }), [op()], at35s, p)?.proposal).toBe(false);
  });
  it('unmeasured anchors get no policy', () => {
    expect(() => policyForAnchor('other.example')).toThrow(/measure/);
  });
});
