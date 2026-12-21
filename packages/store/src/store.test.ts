import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECOVERY_STATES, canTransition, canonicalJson, evaluate, type RecoveryState } from '@shortpaid/core';
import { describe, expect, it } from 'vitest';
import {
  PAYOUT,
  RECIPIENT,
  iso,
  makeIntent,
  makeOp,
  openStore,
  seedMatched,
  tmpPath,
} from '../../../tests/helpers/fixtures.ts';
import { StaleWorkerError, openDb } from './index.ts';

const here = dirname(fileURLToPath(import.meta.url));

function propose(store: ReturnType<typeof openStore>['store'], id: string) {
  return store.propose(id, PAYOUT, { amount: '10.0000000' });
}

describe('schema constraints', () => {
  it('refuses non-positive amounts, bad networks and inconsistent asset columns', () => {
    const { db } = openStore();
    const base = `INSERT INTO intents (id, provider_scope, external_id, network, expected_asset_type, asset_code, issuer, destination,
      memo_type, memo_value, expected_stroops, created_at, expiry_at, recipient_test_account, provider_state, provider_version, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
    const args = (o: Record<number, unknown> = {}) => {
      const a: unknown[] = [
        'i',
        's',
        'e',
        'testnet',
        'native',
        null,
        null,
        'G',
        'text',
        'm',
        1n,
        'a',
        'b',
        'r',
        'pending_sender',
        1n,
        'u',
      ];
      for (const [k, v] of Object.entries(o)) a[Number(k)] = v;
      return a as (string | bigint | null)[];
    };
    expect(() => db.run(base, ...args({ 10: 0n }))).toThrow(/constraint/i);
    expect(() => db.run(base, ...args({ 3: 'mainnet' }))).toThrow(/constraint/i);
    expect(() => db.run(base, ...args({ 4: 'credit_alphanum4' }))).toThrow(/constraint/i);
    expect(() => db.run(base, ...args({ 5: 'XLM', 6: 'GISS' }))).toThrow(/constraint/i);
    db.run(base, ...args());
  });

  it('refuses a second accepted intent for one operation (partial unique index)', () => {
    const { store, db } = openStore();
    seedMatched(store, 1);
    const second = makeIntent(2);
    store.upsertIntentSnapshot({
      providerScope: 'fixture',
      intent: second,
      providerState: 'pending_sender',
      providerVersion: 1,
      claimKey: null,
    });
    expect(() =>
      db.run(
        `INSERT INTO matches (intent_id, network, operation_id, classification, proposal, policy_version, operation_ids, intent_version, evaluated_at)
         VALUES ('ext-2','testnet','op-1','MATCHED',0,'policy-1','[]',1,'now')`,
      ),
    ).toThrow(/UNIQUE/i);
  });

  it('refuses a second recovery row for the same ledger operation, even for a different intent', () => {
    const { store, db } = openStore();
    seedMatched(store, 1);
    propose(store, 'ext-1');
    store.upsertIntentSnapshot({
      providerScope: 'fixture',
      intent: makeIntent(2),
      providerState: 'pending_sender',
      providerVersion: 1,
      claimKey: null,
    });
    const row = db.get(`SELECT * FROM recoveries WHERE intent_id='ext-1'`) as Record<string, string>;
    expect(() =>
      db.run(
        `INSERT INTO recoveries (intent_id, network, operation_id, decision_version, idempotency_key, state, proposal_payload,
           sender_account, created_at, updated_at)
         VALUES ('ext-2', ?, ?, 1, 'other-key', 'PROPOSED', '{}', ?, 'now', 'now')`,
        row.network!,
        row.operation_id!,
        row.sender_account!,
      ),
    ).toThrow(/UNIQUE/i);
  });

  it('downgrades to REVIEW when the database refuses a second accepted intent', () => {
    const { store } = openStore();
    seedMatched(store, 1);
    store.upsertIntentSnapshot({
      providerScope: 'fixture',
      intent: makeIntent(2),
      providerState: 'pending_sender',
      providerVersion: 1,
      claimKey: null,
    });
    const forged = evaluate({
      intents: [store.getIntent('ext-1')!],
      ops: store.listOperations(),
      provider: { 'ext-1': { state: 'pending_sender', version: 1 } },
      now: iso(200),
      ledger: 'ok',
    });
    store.saveVerdicts([{ ...forged[0]!, intentId: 'ext-2' }], 'testnet');
    const m = store.getMatch('ext-2')!;
    expect(m.classification).toBe('REVIEW');
    expect(m.reason).toBe('AMBIGUOUS_MANY_TO_ONE');
    expect(store.listAudit('ext-2').map((a) => a.event)).toContain('DB_REFUSED_SECOND_ACCEPTED_INTENT');
  });

  it('the DB transition trigger agrees with the core state machine for every state pair', () => {
    const { db } = openStore();
    // one fully-populated recovery per origin state (satisfies every CHECK), each with its own sender
    db.run(
      `INSERT INTO intents (id, provider_scope, external_id, network, expected_asset_type, destination, memo_type, memo_value,
         expected_stroops, created_at, expiry_at, recipient_test_account, provider_state, provider_version, updated_at)
       SELECT 'i' || value, 's', 'e' || value, 'testnet', 'native', 'G', 'text', 'm' || value, 1, 'a', 'b', 'r', 'pending_sender', 1, 'u'
       FROM (SELECT 1 AS value UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION SELECT 8)`,
    );
    RECOVERY_STATES.forEach((from, idx) => {
      const n = idx + 1;
      db.run(
        `INSERT INTO ledger_operations (network, operation_id, tx_hash, ledger, op_type, source, destination, asset_type, amount_stroops,
           memo_type, memo_value, success, closed_at, observed_at, raw_evidence_hash)
         VALUES ('testnet', 'o${n}', 't', 1, 'payment', 's', 'G', 'native', 1, 'text', 'm', 1, 'c', 'o', 'h')`,
      );
      db.run(
        `INSERT INTO recoveries (intent_id, network, operation_id, decision_version, idempotency_key, state, proposal_payload, sender_account,
           approval_actor, approved_at, immutable_payload, signed_envelope_xdr, signed_envelope_hash, outbound_tx_hash, created_at, updated_at)
         VALUES ('i${n}', 'testnet', 'o${n}', 1, 'k${n}', '${from}', '{}', 'sender${n}', 'op', 'a', '{}', 'xdr', 'h', 'th${n}', 'c', 'u')`,
      );
    });
    for (const [idx, from] of RECOVERY_STATES.entries()) {
      for (const to of RECOVERY_STATES) {
        if (to === from) continue;
        let allowed = true;
        db.raw.exec('SAVEPOINT t');
        try {
          db.run('UPDATE recoveries SET state = ? WHERE intent_id = ?', to, `i${idx + 1}`);
        } catch (e) {
          allowed = false;
          expect(String(e)).toMatch(/illegal recovery transition|constraint|never signed a payout/i);
        }
        db.raw.exec('ROLLBACK TO t');
        db.raw.exec('RELEASE t');
        // every row here carries a signed envelope, so the one conditional edge (REVIEW -> AUTHORIZED, only for a
        // recovery that never signed anything) must be refused as well
        const expected =
          canTransition(from as RecoveryState, to as RecoveryState) &&
          !(from === 'REVIEW' && to === 'AUTHORIZED');
        expect(allowed, `${from} -> ${to}`).toBe(expected);
      }
    }
    // the same edge for a recovery that was approved but never signed anything is allowed (and the envelope of a signed
    // one cannot be erased to get there: the immutability trigger refuses it)
    expect(() => db.run("UPDATE recoveries SET signed_envelope_xdr = NULL WHERE state = 'REVIEW'")).toThrow(
      /immutable/,
    );
    db.run(
      `INSERT INTO intents (id, provider_scope, external_id, network, expected_asset_type, destination, memo_type, memo_value,
         expected_stroops, created_at, expiry_at, recipient_test_account, provider_state, provider_version, updated_at)
       VALUES ('i9', 's', 'e9', 'testnet', 'native', 'G', 'text', 'm9', 1, 'a', 'b', 'r', 'pending_sender', 1, 'u')`,
    );
    db.run(
      `INSERT INTO ledger_operations (network, operation_id, tx_hash, ledger, op_type, source, destination, asset_type, amount_stroops,
         memo_type, memo_value, success, closed_at, observed_at, raw_evidence_hash)
       VALUES ('testnet', 'o9', 't', 1, 'payment', 's', 'G', 'native', 1, 'text', 'm', 1, 'c', 'o', 'h')`,
    );
    db.run(
      `INSERT INTO recoveries (intent_id, network, operation_id, decision_version, idempotency_key, state, proposal_payload, sender_account,
         approval_actor, approved_at, immutable_payload, created_at, updated_at)
       VALUES ('i9', 'testnet', 'o9', 1, 'k9', 'REVIEW', '{}', 'sender9', 'op', 'a', '{}', 'c', 'u')`,
    );
    // an unsigned REVIEW case can never be marked confirmed
    expect(() => db.run("UPDATE recoveries SET state = 'FINAL_CONFIRMED' WHERE intent_id = 'i9'")).toThrow(
      /holding a signed envelope/,
    );
    db.run("UPDATE recoveries SET state = 'AUTHORIZED' WHERE intent_id = 'i9'");
  });

  it('audit log is append-only and recoveries cannot be deleted', () => {
    const { store, db } = openStore();
    const id = seedMatched(store, 1);
    propose(store, id);
    store.audit('t', 'X', id, {});
    expect(() => db.run('UPDATE audit_events SET event = ?', 'Y')).toThrow(/append-only/);
    expect(() => db.run('DELETE FROM audit_events')).toThrow(/append-only/);
    expect(() => db.run('DELETE FROM recoveries')).toThrow(/never deleted/);
  });
});

describe('scan persistence', () => {
  it('commits operations and the cursor atomically; a failing page leaves both untouched', () => {
    const { store } = openStore();
    store.commitScanPage('acct', 'c1', [{ op: makeOp(1), ledger: 10, rawEvidenceHash: 'h1' }]);
    expect(store.getCheckpoint('acct')).toBe('c1');
    const bad = { op: makeOp(3), ledger: 12, rawEvidenceHash: 'h3' };
    expect(() =>
      store.commitScanPage('acct', 'c2', [
        { op: makeOp(2), ledger: 11, rawEvidenceHash: 'h2' },
        { ...bad, op: { ...bad.op, amountStroops: -1n } }, // violates CHECK (amount_stroops >= 0)
      ]),
    ).toThrow(/constraint/i);
    expect(store.getCheckpoint('acct')).toBe('c1');
    expect(store.listOperations().map((o) => o.operationId)).toEqual(['op-1']);
  });

  it('is idempotent for repeated pages and rejects conflicting evidence for one operation id', () => {
    const { store } = openStore();
    const page = [{ op: makeOp(1), ledger: 10, rawEvidenceHash: 'h1' }];
    expect(store.commitScanPage('a', 'c', page)).toEqual({ inserted: 1, duplicates: 0 });
    expect(store.commitScanPage('a', 'c', page)).toEqual({ inserted: 0, duplicates: 1 });
    expect(() => store.commitScanPage('a', 'c', [{ ...page[0]!, rawEvidenceHash: 'different' }])).toThrow(
      /conflicting evidence/,
    );
    expect(store.listOperations()).toHaveLength(1);
  });

  it('survives closing and reopening the database file (restart)', () => {
    const { store, path } = openStore();
    seedMatched(store, 1);
    store.db.close();
    const again = openStore(path);
    expect(again.store.getCheckpoint('acct:test')).toBe('cursor-1');
    expect(again.store.getMatch('ext-1')?.classification).toBe('MATCHED');
    expect(again.store.listOperations()).toHaveLength(1);
  });
});

describe('proposal, approval and holds', () => {
  it('proposes once per intent and only from a current MATCHED+proposal verdict', () => {
    const { store } = openStore();
    const id = seedMatched(store, 1);
    const a = propose(store, id);
    const b = propose(store, id);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.recovery.idempotencyKey).toBe(a.recovery.idempotencyKey);

    const { store: s2 } = openStore();
    s2.upsertIntentSnapshot({
      providerScope: 'f',
      intent: makeIntent(9),
      providerState: 'pending_sender',
      providerVersion: 1,
      claimKey: null,
    });
    s2.saveVerdicts(
      evaluate({ intents: [s2.getIntent('ext-9')!], ops: [], provider: {}, now: iso(0), ledger: 'ok' }),
      'testnet',
    );
    expect(() => propose(s2, 'ext-9')).toThrow(/no proposal: WAITING/);
  });

  it('authorises exactly once; later approvals are denied and audited', () => {
    const { store } = openStore();
    const id = seedMatched(store, 1);
    const p = propose(store, id).recovery;
    const first = store.authorize({
      intentId: id,
      actor: 'alice',
      expectedDecisionVersion: p.decisionVersion,
      immutablePayload: { n: 1 },
    });
    const second = store.authorize({
      intentId: id,
      actor: 'bob',
      expectedDecisionVersion: p.decisionVersion,
      immutablePayload: { n: 2 },
    });
    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, denial: 'CONCURRENT_APPROVAL' });
    const rec = store.getRecovery(id)!;
    expect(rec.approvalActor).toBe('alice');
    expect(rec.immutablePayload).toBe(canonicalJson({ n: 1 }));
    expect(store.listAudit(id).filter((a) => a.event === 'APPROVAL_DENIED')).toHaveLength(1);
  });

  it('refuses a stale approval after the provider record changed, and revokes the proposal', () => {
    const { store } = openStore();
    const id = seedMatched(store, 1);
    const p = propose(store, id).recovery;
    store.upsertIntentSnapshot({
      providerScope: 'fixture',
      intent: makeIntent(1),
      providerState: 'pending_receiver',
      providerVersion: 2,
      claimKey: null,
    });
    expect(store.getRecovery(id)!.state).toBe('REVOKED');
    const out = store.authorize({
      intentId: id,
      actor: 'alice',
      expectedDecisionVersion: p.decisionVersion,
      immutablePayload: {},
    });
    expect(out).toEqual({ ok: false, denial: 'NOT_PROPOSED' });
  });

  it('refuses an approval carrying an outdated decision version', () => {
    const { store } = openStore();
    const id = seedMatched(store, 1);
    const p = propose(store, id).recovery;
    expect(
      store.authorize({
        intentId: id,
        actor: 'a',
        expectedDecisionVersion: p.decisionVersion + 1,
        immutablePayload: {},
      }),
    ).toEqual({
      ok: false,
      denial: 'STALE_APPROVAL',
    });
  });

  it('serialises execution per sender account: a second concurrent approval is SENDER_BUSY', () => {
    const { store } = openStore();
    const a = seedMatched(store, 1);
    const b = seedMatched(store, 2);
    const pa = propose(store, a).recovery;
    const pb = propose(store, b).recovery;
    expect(
      store.authorize({
        intentId: a,
        actor: 'x',
        expectedDecisionVersion: pa.decisionVersion,
        immutablePayload: {},
      }).ok,
    ).toBe(true);
    expect(
      store.authorize({
        intentId: b,
        actor: 'x',
        expectedDecisionVersion: pb.decisionVersion,
        immutablePayload: {},
      }),
    ).toEqual({
      ok: false,
      denial: 'SENDER_BUSY',
    });
    expect(store.getRecovery(b)!.state).toBe('PROPOSED');
  });

  it('keeps a sticky ambiguity hold when a later scan reads a weaker result', () => {
    const { store } = openStore();
    const intent = makeIntent(1);
    store.upsertIntentSnapshot({
      providerScope: 'f',
      intent,
      providerState: 'pending_sender',
      providerVersion: 1,
      claimKey: null,
    });
    store.commitScanPage('a', 'c', [
      { op: makeOp(1, { operationId: 'opA' }), ledger: 1, rawEvidenceHash: 'a' },
      { op: makeOp(1, { operationId: 'opB', txHash: 'txB' }), ledger: 2, rawEvidenceHash: 'b' },
    ]);
    const stored = store.getIntent('ext-1')!;
    const provider = { 'ext-1': { state: 'pending_sender', version: 1 } };
    store.saveVerdicts(
      evaluate({ intents: [stored], ops: store.listOperations(), provider, now: iso(200), ledger: 'ok' }),
      'testnet',
    );
    expect(store.getMatch('ext-1')!.reason).toBe('AMBIGUOUS_ONE_TO_MANY');
    // a later partial read sees only one operation -> would be MATCHED; the hold must stay
    store.saveVerdicts(
      evaluate({
        intents: [stored],
        ops: [makeOp(1, { operationId: 'opA' })],
        provider,
        now: iso(200),
        ledger: 'ok',
      }),
      'testnet',
    );
    expect(store.getMatch('ext-1')!.classification).toBe('REVIEW');
    expect(store.listAudit('ext-1').map((a) => a.event)).toContain('HOLD_RETAINED');
  });
});

describe('immutability, leases and fencing', () => {
  function authorised() {
    const ctx = openStore();
    const id = seedMatched(ctx.store, 1);
    const p = propose(ctx.store, id).recovery;
    ctx.store.authorize({
      intentId: id,
      actor: 'alice',
      expectedDecisionVersion: p.decisionVersion,
      immutablePayload: { to: RECIPIENT },
    });
    return { ...ctx, id };
  }

  it('the immutable payload, approver and stored envelope can never be rewritten', () => {
    const { store, db, id } = authorised();
    expect(() =>
      db.run('UPDATE recoveries SET immutable_payload = ? WHERE intent_id = ?', '{"to":"GEVIL"}', id),
    ).toThrow(/immutable/);
    expect(() =>
      db.run('UPDATE recoveries SET approval_actor = ? WHERE intent_id = ?', 'mallory', id),
    ).toThrow(/immutable/);
    const fence = store.claimExecution(id, 'w1', 60_000)!;
    store.transition(id, fence, 'AUTHORIZED', 'SUBMISSION_PENDING', {
      signedEnvelopeXdr: 'XDR1',
      signedEnvelopeHash: 'H1',
      outboundTxHash: 'T1',
      validUntil: iso(500),
    });
    expect(() =>
      db.run("UPDATE recoveries SET signed_envelope_xdr = 'XDR2' WHERE intent_id = ?", id),
    ).toThrow(/immutable/);
    expect(() => db.run("UPDATE recoveries SET outbound_tx_hash = 'T2' WHERE intent_id = ?", id)).toThrow(
      /immutable/,
    );
    expect(() => db.run("UPDATE recoveries SET state = 'AUTHORIZED' WHERE intent_id = ?", id)).toThrow(
      /illegal recovery transition/,
    );
  });

  it('refuses SUBMISSION_PENDING without a stored envelope (CHECK) and a second envelope hash (UNIQUE)', () => {
    const { store, db, id } = authorised();
    const fence = store.claimExecution(id, 'w1', 60_000)!;
    expect(() => store.transition(id, fence, 'AUTHORIZED', 'SUBMISSION_PENDING', {})).toThrow(/constraint/i);
    expect(db.get('SELECT state FROM recoveries WHERE intent_id = ?', id)?.state).toBe('AUTHORIZED');
  });

  it('a live lease excludes other workers; an expired lease is taken over and the stale worker is fenced out', () => {
    let t = Date.parse(iso(0));
    const { store } = openStore(tmpPath(), () => new Date(t).toISOString());
    const id = seedMatched(store, 1);
    const p = propose(store, id).recovery;
    store.authorize({
      intentId: id,
      actor: 'a',
      expectedDecisionVersion: p.decisionVersion,
      immutablePayload: {},
    });
    const f1 = store.claimExecution(id, 'w1', 1000);
    expect(f1).toBe(1);
    expect(store.claimExecution(id, 'w2', 1000)).toBeNull();
    t += 2000; // w1's lease expires
    const f2 = store.claimExecution(id, 'w2', 1000);
    expect(f2).toBe(2);
    expect(() =>
      store.transition(id, f1!, 'AUTHORIZED', 'SUBMISSION_PENDING', {
        signedEnvelopeXdr: 'x',
        signedEnvelopeHash: 'h',
        outboundTxHash: 't',
      }),
    ).toThrow(StaleWorkerError);
    expect(() => store.note(id, f1!, { lastError: 'x' })).toThrow(StaleWorkerError);
    store.transition(id, f2!, 'AUTHORIZED', 'SUBMISSION_PENDING', {
      signedEnvelopeXdr: 'x',
      signedEnvelopeHash: 'h',
      outboundTxHash: 't',
    });
    expect(store.getRecovery(id)!.state).toBe('SUBMISSION_PENDING');
  });

  it('a provider change explained by our own claim key does not revoke the approval', () => {
    const { store, id } = authorised();
    const rec = store.getRecovery(id)!;
    const r = store.upsertIntentSnapshot({
      providerScope: 'fixture',
      intent: makeIntent(1),
      providerState: 'pending_receiver',
      providerVersion: 2,
      claimKey: rec.idempotencyKey,
    });
    expect(r.revoked).toEqual([]);
    expect(store.getRecovery(id)!.state).toBe('AUTHORIZED');
    const other = store.upsertIntentSnapshot({
      providerScope: 'fixture',
      intent: makeIntent(1),
      providerState: 'completed',
      providerVersion: 3,
      claimKey: 'someone-else',
    });
    expect(other.revoked).toEqual([id]);
  });
});

describe('multi-process races on one real database file (R06)', () => {
  it('N concurrent approvers: exactly one wins, the rest are denied and audited', async () => {
    const { store, path } = openStore();
    const id = seedMatched(store, 1);
    const p = propose(store, id).recovery;
    store.db.close();

    const startFile = join(dirname(path), 'go');
    const N = 6;
    const run = (actor: string) =>
      new Promise<string>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            '--disable-warning=ExperimentalWarning',
            join(here, 'test-child.ts'),
            path,
            startFile,
            'authorize',
            id,
            actor,
            String(p.decisionVersion),
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        child.on('exit', (code) =>
          code === 0 ? resolve(out.trim()) : reject(new Error(`child ${actor} exit ${code}: ${err}`)),
        );
      });
    const jobs = Array.from({ length: N }, (_, i) => run(`op-${i}`));
    await new Promise((r) => setTimeout(r, 600));
    writeFileSync(startFile, 'go');
    const results = (await Promise.all(jobs)).map((s) => JSON.parse(s) as { ok?: boolean; denial?: string });

    expect(results.filter((r) => r.ok).length).toBe(1);
    expect(results.filter((r) => !r.ok && r.denial === 'CONCURRENT_APPROVAL').length).toBe(N - 1);

    const db = openDb(path);
    const rows = db
      .all('SELECT event FROM audit_events WHERE intent_id = ? ORDER BY id', id)
      .map((r) => String(r.event));
    expect(rows.filter((e) => e === 'APPROVED')).toHaveLength(1);
    expect(rows.filter((e) => e === 'APPROVAL_DENIED')).toHaveLength(N - 1);
    expect(db.get("SELECT COUNT(*) AS c FROM recoveries WHERE state = 'AUTHORIZED'")?.c).toBe(1n);
    db.close();
  });
});
