// The /live page's server side, offline: the real provider fixture, Store and Reconciler against the fake Horizon.
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveCase, LiveEvent } from '@shortpaid/live/events';
import { GRACE_MS, MAX_STROOPS, runLive } from '@shortpaid/live';
import { LIMITS, createHandler } from '@shortpaid/live/handler';
import { FakeHorizon } from './helpers/fake-horizon.ts';

const SECRET = /\bS[A-Z2-7]{55}\b/;
let fh: FakeHorizon;
let t: number;

beforeEach(async () => {
  t = Date.parse('2026-12-26T10:00:00Z');
  fh = await new FakeHorizon().start();
  fh.clock = () => t;
});
afterEach(() => fh.stop());

async function run(which: LiveCase, over: Parameters<typeof runLive>[2] = {}) {
  const events: LiveEvent[] = [];
  await runLive(which, (e) => events.push(e), {
    horizonUrl: fh.url,
    fund: async (a) => fh.fund(a),
    now: () => t,
    sleep: async (ms) => void (t += ms),
    backoffMs: 1,
    ...over,
  });
  const of = <T extends LiveEvent['type']>(type: T) =>
    events.filter((e): e is Extract<LiveEvent, { type: T }> => e.type === type);
  const accounts = Object.fromEntries((of('start')[0]?.accounts ?? []).map((a) => [a.role, a.address]));
  /** counted on the (fake) ledger, not taken from the events */
  const paidOut = fh.records.filter((r) => r.type === 'payment' && r.from === accounts.payout);
  return { events, of, accounts, paidOut, last: events.at(-1) as LiveEvent };
}

describe('the three cases', () => {
  it('missed payment: one approval is refused, one payout is sent, and pressing again returns it', async () => {
    const r = await run('missed');
    expect(r.last).toMatchObject({ type: 'result', outcome: 'one-payout', payoutsOnLedger: 1 });
    expect(r.paidOut).toHaveLength(1);
    expect(r.paidOut[0]).toMatchObject({ to: r.accounts.recipient, amount: '2.0000000' });
    const [first, again] = r.of('operators');
    expect(first?.results.map((x) => x.accepted).sort()).toEqual([false, true]);
    expect(first?.results.find((x) => !x.accepted)?.code).toBe('CONCURRENT_APPROVAL');
    expect(again?.results.map((x) => x.tx?.hash)).toEqual([r.paidOut[0]?.txHash, r.paidOut[0]?.txHash]);
    const result = r.of('result')[0];
    expect(result?.payout?.hash).toBe(r.paidOut[0]?.txHash);
    expect((result?.receipt as { receipt: { disposition: string } }).receipt.disposition).toBe('RESOLVED');
  });

  it('keeps the real 30-second wait: nothing is proposed before it is over', async () => {
    const r = await run('missed');
    expect(GRACE_MS).toBe(30_000);
    const landed = fh.records.find((x) => x.type === 'payment' && x.from === r.accounts.customer);
    const proposed = r.of('step').find((e) => e.id === 'propose');
    expect(
      Date.parse(proposed?.at as string) - Date.parse(landed?.createdAt as string),
    ).toBeGreaterThanOrEqual(GRACE_MS);
    expect(Date.parse(r.of('countdown')[0]?.until as string)).toBe(
      Date.parse(landed?.createdAt as string) + GRACE_MS,
    );
  });

  it('wrong amount: refused for a person, both approvals refused, nothing paid', async () => {
    const r = await run('wrong-amount');
    expect(r.last).toMatchObject({ type: 'result', outcome: 'sent-to-a-person', payoutsOnLedger: 0 });
    expect(r.paidOut).toHaveLength(0);
    expect(r.of('operators')[0]?.results.every((x) => !x.accepted)).toBe(true);
    expect(JSON.stringify(r.of('step'))).toContain('AMOUNT_MISMATCH');
  });

  it('already paid: stops and shows that payment, both approvals refused, nothing paid', async () => {
    const r = await run('already-paid');
    const earlier = fh.records.find((x) => x.type === 'payment' && x.from === r.accounts['provider-payout']);
    expect(r.last).toMatchObject({
      type: 'result',
      outcome: 'already-paid',
      payoutsOnLedger: 0,
      earlier: { tx: { hash: earlier?.txHash }, amount: '2 XLM', from: r.accounts['provider-payout'] },
    });
    expect(r.paidOut).toHaveLength(0);
    expect(r.of('operators')[0]?.results.every((x) => !x.accepted)).toBe(true);
  });
});

describe('what a run must never do', () => {
  it('returns, logs or stores no key or token, and leaves no files behind', async () => {
    const logs: string[] = [];
    for (const m of ['log', 'error', 'warn', 'info'] as const)
      vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a.join(' ')));
    const dirs = () => readdirSync(tmpdir()).filter((d) => d.startsWith('shortpaid-live-'));
    const before = dirs();
    const all = await Promise.all([run('missed'), run('already-paid')]);
    vi.restoreAllMocks();
    expect(SECRET.test(JSON.stringify(all.map((r) => r.events)))).toBe(false);
    expect(logs.join('\n')).toBe('');
    expect(dirs()).toEqual(before);
  });

  it('uses new accounts for every run', async () => {
    const a = await run('wrong-amount');
    const b = await run('wrong-amount');
    const seen = [...Object.values(a.accounts), ...Object.values(b.accounts)];
    expect(new Set(seen).size).toBe(8);
  });

  it('refuses a network that is not Testnet before it makes or funds any account', async () => {
    fh.passphrase = 'Public Global Stellar Network ; September 2015';
    const fund = vi.fn(async () => undefined);
    const r = await run('missed', { fund });
    expect(r.last).toMatchObject({ type: 'failed', payoutPossible: false });
    expect(r.of('start')).toHaveLength(0);
    expect(fund).not.toHaveBeenCalled();
  });

  it('never sends more than 2 XLM', async () => {
    for (const c of ['missed', 'wrong-amount', 'already-paid'] as const) await run(c);
    expect(MAX_STROOPS).toBe(20_000_000n);
    const sent = fh.records.filter((r) => r.type === 'payment').map((r) => Number(r.amount));
    expect(sent.length).toBe(5);
    expect(Math.max(...sent)).toBe(2);
  });
});

describe('outages are said plainly', () => {
  it('Testnet down at the start', async () => {
    fh.faults.http503Next = 100;
    const r = await run('missed');
    expect(r.last).toMatchObject({ type: 'unavailable', service: 'Stellar Testnet', payoutPossible: false });
  });

  it('Friendbot down', async () => {
    const r = await run('missed', { fund: () => Promise.reject(new Error('friendbot HTTP 503')) });
    expect(r.last).toMatchObject({ type: 'unavailable', service: 'Friendbot', payoutPossible: false });
    expect(r.paidOut).toHaveLength(0);
  });

  it('a lost Friendbot answer is not an outage when the account exists', async () => {
    const r = await run('wrong-amount', {
      fund: async (a) => {
        fh.fund(a);
        throw new Error('timeout');
      },
    });
    expect(r.last.type).toBe('result');
  });

  it('Testnet goes silent during the payout: never "nothing was sent"', async () => {
    let submits = 0;
    fh.onRequest = (method) => {
      // the customer's payment is the first submission, Shortpaid's payout is the second
      if (method === 'POST' && ++submits === 2) fh.faults.http503Next = 10_000;
    };
    const r = await run('missed');
    expect(['unavailable', 'failed']).toContain(r.last.type);
    expect(r.last).toMatchObject({ payoutPossible: true });
    expect(r.paidOut.length).toBeLessThanOrEqual(1);
  });
});

describe('the endpoint', () => {
  const ok = async (_: LiveCase, emit: (e: LiveEvent) => void) =>
    emit({ type: 'failed', detail: 'test', payoutPossible: false });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new Request('https://site.example/api/live', { method: 'POST', body: JSON.stringify(body), headers });

  beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('streams one JSON object per line and is never cached', async () => {
    const r = await createHandler({ run: ok })(post({ case: 'missed' }));
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(JSON.parse((await r.text()).trim())).toMatchObject({ type: 'failed' });
  });

  it('refuses everything except one of the three case names', async () => {
    const h = createHandler({ run: ok });
    for (const body of [
      {},
      { case: 'other' },
      { case: 'missed', amount: '100' },
      { case: 'missed', to: 'G…' },
      [],
      null,
    ])
      expect((await h(post(body))).status).toBe(400);
    expect((await h(new Request('https://site.example/api/live'))).status).toBe(405);
  });

  it('refuses a request sent from another site', async () => {
    const h = createHandler({ run: ok });
    expect((await h(post({ case: 'missed' }, { origin: 'https://elsewhere.example' }))).status).toBe(403);
    expect((await h(post({ case: 'missed' }, { origin: 'null' }))).status).toBe(403);
    expect((await h(post({ case: 'missed' }, { origin: 'https://site.example' }))).status).toBe(200);
  });

  it('allows two runs at a time per visitor, and a limited number per hour', async () => {
    const waiting: (() => void)[] = [];
    let clock = 0;
    const h = createHandler({ run: () => new Promise((r) => waiting.push(r)), now: () => clock });
    const me = { 'x-real-ip': '1.1.1.1' };
    expect((await h(post({ case: 'missed' }, me))).status).toBe(200);
    expect((await h(post({ case: 'missed' }, me))).status).toBe(200);
    const third = await h(post({ case: 'missed' }, me));
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).toBeTruthy();
    expect((await h(post({ case: 'missed' }, { 'x-real-ip': '2.2.2.2' }))).status).toBe(200);
    for (const done of waiting.splice(0)) done();

    const quick = createHandler({ run: ok, now: () => clock });
    for (let i = 0; i < LIMITS.perHour; i++) {
      const r = await quick(post({ case: 'missed' }, me));
      expect(r.status).toBe(200);
      await r.text();
    }
    expect((await quick(post({ case: 'missed' }, me))).status).toBe(429);
    clock += 3_600_001;
    expect((await quick(post({ case: 'missed' }, me))).status).toBe(200);
  });

  it('refuses outage drills in production', async () => {
    const production = createHandler({ run: ok, allowOutage: false });
    expect((await production(post({ case: 'missed', outage: 'testnet' }))).status).toBe(400);
    const preview = createHandler({ run: ok, allowOutage: true });
    expect((await preview(post({ case: 'missed', outage: 'testnet' }))).status).toBe(200);
  });

  it('a closed page does not stop the run', async () => {
    let finish!: () => void;
    let finished = false;
    const h = createHandler({
      run: async (_, emit) => {
        await new Promise<void>((r) => (finish = r));
        emit({ type: 'failed', detail: 'still running', payoutPossible: false });
        finished = true;
      },
    });
    const r = await h(post({ case: 'missed' }));
    await r.body?.cancel();
    finish();
    await vi.waitFor(() => expect(finished).toBe(true));
  });
});

it('vercel.json keeps the API out of the page rewrite, sets 300 seconds, and keeps the strict headers', () => {
  const v = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
    functions: Record<string, { maxDuration: number }>;
    rewrites: { source: string }[];
    headers: { source: string; headers: { key: string; value: string }[] }[];
  };
  expect(v.functions['api/live.js']?.maxDuration).toBe(300);
  const page = new RegExp(`^${v.rewrites[0]?.source}$`);
  expect(page.test('/live')).toBe(true);
  expect(page.test('/api/live')).toBe(false);
  const csp = v.headers[0]?.headers.find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
  expect(v.headers[0]?.source).toBe('/(.*)');
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toMatch(/unsafe|\*/);
});
