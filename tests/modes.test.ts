// Observe / Review / Resolve (takeover §7) and capability-aware provider ports (takeover §8).
import { afterEach, describe, expect, it } from 'vitest';
import {
  ImportedObservationPort,
  ImportError,
  canResolve,
  parseCsv,
  type ObservationPort,
} from '@shortpaid/provider';
import { Sep24ObservationPort, type Sep24Record } from '@shortpaid/anchor';
import { ModeError, parseConfig } from '@shortpaid/runner';
import { canonicalJson } from '@shortpaid/core';
import { World } from './helpers/world.ts';

let w: World;
afterEach(async () => {
  await w?.close();
  w = undefined as unknown as World;
});

const noKey = (world: World, mode: 'observe' | 'review') => {
  world.config = { ...world.config, payoutSecret: undefined, payoutAccount: world.payout.publicKey, mode };
  return world.newReconciler();
};

async function missedPayment(world: World) {
  const s = await world.createIntent('3.0000000');
  await world.drop(s);
  world.customerPays(s);
  await world.runPastGrace();
  return s;
}

describe('runner modes', () => {
  it('observe: classifies and reports without a signing key; proposes, approves and executes nothing', async () => {
    w = await World.create();
    const s = await missedPayment(w);
    const r = noKey(w, 'observe');
    expect(r.mode).toBe('observe');
    const sum = await r.scan();
    expect(sum.verdicts.find((v) => v.intentId === s.intent.id)).toMatchObject({ classification: 'MATCHED' });
    expect(r.report(s.intent.id)?.resolution.recommendedAction).toBe('PROPOSE_RECOVERY');
    await expect(r.propose(s.intent.id)).rejects.toThrow(ModeError);
    expect(await r.approve(s.intent.id, 'operator')).toMatchObject({ ok: false, denial: 'MODE_FORBIDS' });
    expect(await r.execute(s.intent.id)).toMatchObject({ status: 'REFUSED' });
    expect(w.store.getRecovery(s.intent.id)).toBeUndefined();
    expect(w.fh.submits).toBe(0);
  });

  it('review: records the proposal but cannot approve it; nothing is claimed or sent', async () => {
    w = await World.create();
    const s = await missedPayment(w);
    const r = noKey(w, 'review');
    await r.propose(s.intent.id);
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('PROPOSED');
    expect(await r.approve(s.intent.id, 'operator')).toMatchObject({ ok: false, denial: 'MODE_FORBIDS' });
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('PROPOSED');
    expect(w.store.listAudit().some((e) => e.event === 'APPROVAL_DENIED')).toBe(true);
    expect((await w.client.getIntent(s.intent.id))?.claimKey).toBeNull();
    expect(w.fh.submits).toBe(0);
  });

  it('a non-resolve runner refuses to hold a signing key, and resolve refuses to run without one', async () => {
    w = await World.create();
    w.config = { ...w.config, mode: 'observe' };
    expect(() => w.newReconciler()).toThrow(/must not be given a payout signing key/);
    w.config = { ...w.config, mode: 'resolve', payoutSecret: undefined };
    expect(() => w.newReconciler()).toThrow(/needs the payout signing key/);
  });

  it('a recovery approved under resolve is not executed by a later review-mode process', async () => {
    w = await World.create();
    const s = await missedPayment(w);
    await w.recon.propose(s.intent.id);
    await w.recon.approve(s.intent.id, 'operator');
    const r = noKey(w, 'review');
    expect(await r.resumeAll()).toMatchObject({ [s.intent.id]: { status: 'REFUSED' } });
    expect(w.store.getRecovery(s.intent.id)?.state).toBe('AUTHORIZED');
    expect(w.fh.submits).toBe(0);
    expect(r.health()).toMatchObject({
      mode: 'review',
      provider: { scope: 'fixture', canResolve: true },
      ledger: { coverage: { complete: true } },
      outcomes: { authorizedNotStarted: 1, unresolved: 0 },
    });
  });

  it('configuration: SHORTPAID_MODE observe/review with TEST_PAYOUT_SECRET is refused', () => {
    const base = {
      STELLAR_NETWORK: 'testnet',
      TEST_DESTINATION: 'G' + 'A'.repeat(55),
      DEMO_PROVIDER_URL: 'http://127.0.0.1:4000',
      DEMO_PROVIDER_TOKEN: 'p'.repeat(32),
      DEMO_OPERATOR_TOKEN: 'o'.repeat(32),
      TEST_PAYOUT_SECRET: 'S' + 'A'.repeat(55),
    };
    expect(() => parseConfig({ ...base, SHORTPAID_MODE: 'observe' })).toThrow(
      /must not be given TEST_PAYOUT_SECRET/,
    );
    expect(parseConfig({ ...base, SHORTPAID_MODE: 'resolve' }).mode).toBe('resolve');
  });
});

describe('observation-only ports cannot resolve', () => {
  it('resolve mode refuses a port that does not implement resolution, even if it declares the capability', async () => {
    w = await World.create();
    const real = w.client;
    const pretender: ObservationPort = {
      scope: real.scope,
      capabilities: ['observe.list', 'observe.get', 'resolve.claim', 'resolve.acknowledge'],
      listIntents: () => real.listIntents(),
      getIntent: (id) => real.getIntent(id),
    };
    expect(canResolve(pretender)).toBe(false);
    expect(canResolve(real)).toBe(true);
    w.port = pretender;
    w.config = { ...w.config, mode: 'resolve' };
    expect(() => w.newReconciler()).toThrow(/needs a provider with resolution capabilities/);
    // without an explicit mode, a runner on an observation-only port drops to review and must hold no key
    const { mode: _m, ...rest } = w.config;
    w.config = rest;
    expect(() => w.newReconciler()).toThrow(/review must not be given a payout signing key/);
  });

  it('SEP-24: reads tracked anchor records only, exposes no resolution, and drives an observe-mode runner', async () => {
    w = await World.create();
    const rec: Sep24Record = {
      id: 'a1',
      kind: 'withdrawal',
      status: 'pending_user_transfer_start',
      amount_in: '4.0000000',
      amount_in_asset: 'stellar:native',
      withdraw_anchor_account: w.receiving.publicKey,
      withdraw_memo: 'anchor-memo-1',
      withdraw_memo_type: 'text',
      started_at: new Date(w.t).toISOString(),
      from: w.recipient.publicKey,
    };
    const reads: string[] = [];
    const port = new Sep24ObservationPort(
      {
        homeDomain: 'testanchor.stellar.org',
        getTransaction: async (id) => {
          reads.push(id);
          if (id !== rec.id) throw new Error('not found');
          return { record: { ...rec, updated_at: new Date(w.t).toISOString() } };
        },
      },
      ['a1'],
    );
    expect(canResolve(port)).toBe(false);
    expect('claimRecovery' in port).toBe(false);
    expect(await port.getIntent('sep24:someone-else')).toBeNull();
    expect(reads).toEqual([]);

    w.fh.addPayment({
      from: w.customer.publicKey,
      to: w.receiving.publicKey,
      amount: '4.0000000',
      memoType: 'text',
      memo: 'anchor-memo-1',
    });
    w.t += 5 * 60_000;
    w.port = port;
    const r = noKey(w, 'observe');
    const sum = await r.scan();
    expect(sum.verdicts.find((v) => v.intentId === 'sep24:a1')).toMatchObject({ classification: 'MATCHED' });
    const report = r.report('sep24:a1')!;
    expect(report.scope.providerScope).toBe('sep24:testanchor.stellar.org');
    expect(report.resolution.recommendedAction).toBe('ESCALATE_TO_PROVIDER');
  });
});

describe('imported provider records', () => {
  const exportDoc = (world: World, records: unknown[]) =>
    JSON.stringify({
      schema: 'shortpaid.provider-export/1',
      provider: 'acme-pay',
      network: 'testnet',
      exported_at: new Date(world.t).toISOString(),
      records,
    });
  const row = (world: World, over: Record<string, unknown> = {}) => ({
    id: 'r1',
    external_id: 'ORDER-1',
    asset: 'native',
    amount: '7.5',
    destination: world.receiving.publicKey,
    memo_type: 'text',
    memo: 'imp-1',
    state: 'pending_sender',
    version: 3,
    created_at: new Date(world.t - 60_000).toISOString(),
    expiry_at: new Date(world.t + 3_600_000).toISOString(),
    recipient: world.recipient.publicKey,
    ...over,
  });

  it('an export is observation only, labelled imported, and its findings are escalations, never recoveries', async () => {
    w = await World.create();
    const port = ImportedObservationPort.fromJson(exportDoc(w, [row(w)]));
    expect(port.scope).toBe('import:acme-pay');
    expect(canResolve(port)).toBe(false);
    w.fh.addPayment({
      from: w.customer.publicKey,
      to: w.receiving.publicKey,
      amount: '7.5000000',
      memoType: 'text',
      memo: 'imp-1',
    });
    w.t += 5 * 60_000;
    w.port = port;
    const r = noKey(w, 'review');
    const sum = await r.scan();
    expect(sum.verdicts.find((v) => v.intentId === 'import:acme-pay:r1')).toMatchObject({
      classification: 'MATCHED',
    });
    const rep = r.report('import:acme-pay:r1')!;
    expect(rep.provider.snapshotAt).toBe(port.snapshotAt);
    expect(rep.uncertainty.join('\n')).toMatch(/imported from an export/);
    expect(rep.resolution.recommendedAction).toBe('ESCALATE_TO_PROVIDER');
    expect(rep.ledger.candidates[0]?.amountStroops).toBe(75_000_000n);
  });

  it('refuses the whole file on any invalid or duplicate row (no partial listing)', () => {
    const fake = {
      t: Date.parse('2026-12-18T10:00:00Z'),
      receiving: { publicKey: 'G' + 'B'.repeat(55) },
      recipient: { publicKey: 'G' + 'C'.repeat(55) },
    } as unknown as World;
    expect(() =>
      ImportedObservationPort.fromJson(exportDoc(fake, [row(fake), row(fake, { amount: '1.12345678' })])),
    ).toThrow(ImportError);
    expect(() => ImportedObservationPort.fromJson(exportDoc(fake, [row(fake), row(fake)]))).toThrow(
      /duplicate id/,
    );
    expect(() =>
      ImportedObservationPort.fromJson(exportDoc(fake, [row(fake, { memo_type: 'none' })])),
    ).toThrow(/disagree/);
    expect(() => ImportedObservationPort.fromJson(exportDoc(fake, [row(fake, { extra: 1 })]))).toThrow(
      ImportError,
    );
    expect(() =>
      ImportedObservationPort.fromJson(
        '{"schema":"shortpaid.provider-export/1","provider":"x","network":"public","exported_at":"2026-12-18T10:00:00Z","records":[]}',
      ),
    ).toThrow(ImportError);
  });

  it('CSV: quoted fields, header mapping, exact amounts', async () => {
    const t = Date.parse('2026-12-18T10:00:00Z');
    const g = 'G' + 'B'.repeat(55);
    const csv =
      'id,external_id,asset,amount,destination,memo_type,memo,state,version,created_at,expiry_at,recipient\r\n' +
      `r1,"ORDER, ""one""",native,0.0000001,${g},text,m1,pending_sender,1,2026-12-18T09:00:00Z,2026-12-18T11:00:00Z,${g}\r\n`;
    expect(parseCsv(csv)[0]?.external_id).toBe('ORDER, "one"');
    const port = ImportedObservationPort.fromCsv(csv, 'acme-pay', new Date(t).toISOString());
    const [s] = await port.listIntents();
    expect(s?.intent.amountStroops).toBe(1n);
    expect(s?.intent.externalId).toBe('ORDER, "one"');
    expect(() => parseCsv('a,b\n1')).toThrow(/1 fields/);
    expect(() => parseCsv('a\n"open')).toThrow(/quoted/);
    expect(s?.claimKey).toBeNull();
    expect(canonicalJson(s)).toContain('"providerScope":"import:acme-pay"');
  });
});
