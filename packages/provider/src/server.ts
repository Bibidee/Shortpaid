import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { formatStroops, parseStroops, type Network } from '@shortpaid/core';
import { HorizonError, fetchPaymentsPage, type HorizonClient } from '@shortpaid/stellar';
import { migrate, openDb, type Db } from '@shortpaid/store';
import { z } from 'zod';
import { DOMAINS, attest, type ProviderAcknowledgementStatement } from '@shortpaid/receipts';
import { Keypair } from '@stellar/stellar-sdk';
import { migrateProvider } from './db.ts';

export interface ProviderOptions {
  dbPath: string;
  receivingAccount: string;
  horizon: HorizonClient;
  network?: Network;
  providerToken?: string;
  adminToken?: string;
  /** Horizon poll interval of the provider's own observer */
  pollMs?: number;
  /** callback delivery attempts, as offsets (ms) from first observation; after the last one the event is abandoned */
  retryScheduleMs?: number[];
  /** healthy intents advance pending_receiver -> completed after this long (simulated off-chain payout) */
  completionMs?: number;
  /** run timers (false: tests drive tick() themselves) */
  autoTick?: boolean;
  now?: () => number;
  port?: number;
  /**
   * ed25519 secret (Stellar S... form) the fixture signs its completion acknowledgements with. It authenticates the
   * fixture's statements only and never controls funds. Generated per process when absent.
   */
  signingSecret?: string;
}

export interface FaultRule {
  intent: string; // intent id or '*'
  mode: 'drop' | 'delay';
  delayMs?: number;
}

type IntentRow = Record<string, unknown>;

const DEFAULT_SCHEDULE = [0, 2000, 4000];

const createBody = z
  .object({
    amount: z.string().regex(/^\d{1,12}(\.\d{1,7})?$/),
    recipient: z.string().regex(/^G[A-Z2-7]{55}$/),
    expiry_seconds: z.number().int().min(60).max(86_400).optional(),
  })
  .strict();
const releaseBody = z
  .object({ claim_key: z.string().regex(/^[0-9a-f]{64}$/), reason: z.string().min(3).max(500) })
  .strict();
const claimBody = z
  .object({ expected_version: z.number().int().min(1), claim_key: z.string().regex(/^[0-9a-f]{64}$/) })
  .strict();
const completeBody = z
  .object({
    claim_key: z.string().regex(/^[0-9a-f]{64}$/),
    payout_tx_hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
const faultBody = z
  .object({
    intent: z.string().min(1).max(64),
    mode: z.enum(['drop', 'delay']),
    delay_ms: z.number().int().min(0).max(600_000).optional(),
  })
  .strict();

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface ProviderHandle {
  url: string;
  providerToken: string;
  adminToken: string;
  db: Db;
  /** drive one observer poll + due deliveries + completions (tests and manual stepping) */
  tick(): Promise<void>;
  faults: FaultRule[];
  /** public key the fixture signs acknowledgements with (also served at GET /identity) */
  signingKey: string;
  close(): Promise<void>;
}

export async function startProvider(o: ProviderOptions): Promise<ProviderHandle> {
  const db = openDb(o.dbPath);
  migrate(db); // shared helper tables are harmless; provider owns its own schema below
  migrateProvider(db);
  const network = o.network ?? 'testnet';
  const providerToken = o.providerToken ?? randomBytes(24).toString('hex');
  const signer = o.signingSecret ? Keypair.fromSecret(o.signingSecret) : Keypair.random();
  /** signed statement that this intent was completed with this payout under this claim (origin, not truth) */
  function acknowledge(r: IntentRow) {
    const statement: ProviderAcknowledgementStatement = {
      providerScope: 'fixture',
      intentId: String(r.id),
      claimKey: String(r.claim_key),
      payoutTxHash: String(r.payout_tx_hash),
      state: String(r.state),
      version: Number(r.version),
      acknowledgedAt: String(r.updated_at),
    };
    return attest(DOMAINS.providerAcknowledgement, statement, signer.secret());
  }
  const adminToken = o.adminToken ?? randomBytes(24).toString('hex');
  const schedule = o.retryScheduleMs ?? DEFAULT_SCHEDULE;
  const completionMs = o.completionMs ?? 3000;
  const now = o.now ?? Date.now;
  const faults: FaultRule[] = [];
  const iso = () => new Date(now()).toISOString();

  const history = (id: string, version: number, state: string, note: string) =>
    db.run(
      'INSERT INTO provider_history (intent_id, version, state, at, note) VALUES (?,?,?,?,?)',
      id,
      BigInt(version),
      state,
      iso(),
      note,
    );

  function record(r: IntentRow) {
    const ev = db.all('SELECT * FROM provider_events WHERE intent_id = ? ORDER BY id', String(r.id));
    const hist = db.all(
      'SELECT version, state, at, note FROM provider_history WHERE intent_id = ? ORDER BY id',
      String(r.id),
    );
    return {
      id: String(r.id),
      external_id: String(r.id),
      state: String(r.state),
      version: Number(r.version),
      network,
      destination: String(r.destination),
      memo: { type: 'text', value: String(r.memo) },
      asset: { type: 'native' },
      amount: formatStroops(r.amount_stroops as bigint),
      recipient_test_account: String(r.recipient),
      created_at: String(r.created_at),
      expiry_at: String(r.expiry_at),
      claim_key: r.claim_key === null ? null : String(r.claim_key),
      payout_tx_hash: r.payout_tx_hash === null ? null : String(r.payout_tx_hash),
      callbacks: ev.map((e) => ({
        operation_id: String(e.operation_id),
        status: String(e.status),
        attempts: Number(e.attempts),
        observed_at: String(e.observed_at),
        last_attempt_at: e.last_attempt_at === null ? null : String(e.last_attempt_at),
      })),
      history: hist.map((h) => ({
        version: Number(h.version),
        state: String(h.state),
        at: String(h.at),
        note: String(h.note),
      })),
    };
  }
  const getRow = (id: string) => db.get('SELECT * FROM provider_intents WHERE id = ?', id);

  // ---------- the provider's own (simple) observer and callback pipeline ----------
  async function observe(): Promise<void> {
    const name = `payments:${o.receivingAccount}`;
    for (let page = 0; page < 20; page++) {
      const cur = db.get('SELECT cursor FROM provider_cursor WHERE name = ?', name);
      let res;
      try {
        res = await fetchPaymentsPage(
          o.horizon,
          o.receivingAccount,
          network,
          cur ? String(cur.cursor) : null,
          50,
        );
      } catch (e) {
        if (e instanceof HorizonError) return; // try again next poll
        throw e;
      }
      db.transaction(() => {
        for (const { op } of res.items) {
          // the provider's naive rule: successful native payment to us whose memo text equals a pending intent's memo and amount
          if (
            !op.success ||
            op.type !== 'payment' ||
            op.destination !== o.receivingAccount ||
            op.asset.type !== 'native' ||
            op.memo.type !== 'text'
          )
            continue;
          const intent = db.get('SELECT * FROM provider_intents WHERE memo = ?', op.memo.value);
          if (
            !intent ||
            intent.state !== 'pending_sender' ||
            (intent.amount_stroops as bigint) !== op.amountStroops
          )
            continue;
          const fault = faults.find(
            (f) => (f.intent === '*' || f.intent === String(intent.id)) && f.mode === 'delay',
          );
          const first = now() + (fault?.delayMs ?? schedule[0] ?? 0);
          db.run(
            `INSERT OR IGNORE INTO provider_events (intent_id, operation_id, observed_at, next_attempt_ms, status) VALUES (?,?,?,?, 'pending')`,
            String(intent.id),
            op.operationId,
            iso(),
            BigInt(first),
          );
        }
        if (res.nextCursor)
          db.run(
            'INSERT INTO provider_cursor (name, cursor) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET cursor = excluded.cursor',
            name,
            res.nextCursor,
          );
      });
      if (res.rawCount < 50) return;
    }
  }

  /** The provider's callback receiver: 503 while an interruption fault is active for that intent. */
  function receiveCallback(intentId: string): 'applied' | 'interrupted' | 'noop' {
    if (faults.some((f) => (f.intent === '*' || f.intent === intentId) && f.mode === 'drop'))
      return 'interrupted';
    const r = db.run(
      "UPDATE provider_intents SET state='pending_receiver', version=version+1, updated_at=? WHERE id=? AND state='pending_sender'",
      iso(),
      intentId,
    );
    if (r.changes === 1) {
      const row = getRow(intentId) as IntentRow;
      history(intentId, Number(row.version), 'pending_receiver', 'callback delivered');
      return 'applied';
    }
    return 'noop';
  }

  function deliverDue(): void {
    const due = db.all(
      "SELECT * FROM provider_events WHERE status = 'pending' AND next_attempt_ms <= ? ORDER BY id",
      BigInt(now()),
    );
    for (const e of due) {
      const id = String(e.intent_id);
      const eventId = e.id as bigint;
      const result = receiveCallback(id);
      const attempts = Number(e.attempts) + 1;
      if (result === 'applied' || result === 'noop') {
        db.run(
          'UPDATE provider_events SET status = ?, attempts = ?, last_attempt_at = ? WHERE id = ?',
          result === 'applied' ? 'delivered' : 'ignored',
          BigInt(attempts),
          iso(),
          eventId,
        );
      } else if (attempts >= schedule.length) {
        db.run(
          "UPDATE provider_events SET status = 'abandoned', attempts = ?, last_attempt_at = ? WHERE id = ?",
          BigInt(attempts),
          iso(),
          eventId,
        );
        const row = getRow(id) as IntentRow;
        history(id, Number(row.version), String(row.state), 'callback abandoned after retries');
      } else {
        const observedMs = Date.parse(String(e.observed_at));
        db.run(
          'UPDATE provider_events SET attempts = ?, last_attempt_at = ?, next_attempt_ms = ? WHERE id = ?',
          BigInt(attempts),
          iso(),
          BigInt(observedMs + (schedule[attempts] ?? 0)),
          eventId,
        );
      }
    }
    // the provider's simulated off-chain payout for healthy (unclaimed) intents
    const ready = db.all(
      "SELECT id FROM provider_intents WHERE state = 'pending_receiver' AND claim_key IS NULL AND updated_at <= ?",
      new Date(now() - completionMs).toISOString(),
    );
    for (const r of ready) {
      const u = db.run(
        "UPDATE provider_intents SET state='completed', version=version+1, updated_at=? WHERE id=? AND state='pending_receiver' AND claim_key IS NULL",
        iso(),
        String(r.id),
      );
      if (u.changes === 1)
        history(
          String(r.id),
          Number((getRow(String(r.id)) as IntentRow).version),
          'completed',
          'provider payout simulated (off-chain)',
        );
    }
  }

  let ticking = false;
  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      await observe();
      deliverDue();
    } finally {
      ticking = false;
    }
  }
  const timer =
    o.autoTick === false
      ? null
      : setInterval(() => void tick().catch(() => undefined), Math.min(o.pollMs ?? 2000, 1000));
  timer?.unref();

  // ---------- HTTP ----------
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const readJson = async (req: IncomingMessage): Promise<unknown> => {
    let n = 0;
    const chunks: Buffer[] = [];
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > 16_384) throw Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' });
      chunks.push(c as Buffer);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      throw Object.assign(new Error('invalid json'), { code: 'BAD_JSON' });
    }
  };
  const bearer = (req: IncomingMessage): string => {
    const h = req.headers.authorization ?? '';
    return h.startsWith('Bearer ') ? h.slice(7) : '';
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const path = url.pathname;
        const isAdmin = path.startsWith('/admin/');
        const token = bearer(req);
        if (!safeEqual(token, isAdmin ? adminToken : providerToken))
          return send(res, 401, { code: 'UNAUTHORIZED' });

        if (req.method === 'POST' && path === '/intents') {
          const b = createBody.parse(await readJson(req));
          const id = `ext-${randomBytes(5).toString('hex')}`;
          const memo = `sp-${randomBytes(5).toString('hex')}`;
          const createdMs = now();
          db.run(
            "INSERT INTO provider_intents (id, destination, memo, amount_stroops, recipient, state, version, created_at, expiry_at, updated_at) VALUES (?,?,?,?,?, 'pending_sender', 1, ?,?,?)",
            id,
            o.receivingAccount,
            memo,
            parseStroops(b.amount),
            b.recipient,
            new Date(createdMs).toISOString(),
            new Date(createdMs + (b.expiry_seconds ?? 3600) * 1000).toISOString(),
            new Date(createdMs).toISOString(),
          );
          history(id, 1, 'pending_sender', 'intent created');
          return send(res, 201, record(getRow(id) as IntentRow));
        }
        if (req.method === 'GET' && path === '/identity') {
          return send(res, 200, {
            scope: 'fixture',
            kind: 'controlled-fixture',
            signingKey: signer.publicKey(),
            acknowledgementDomain: DOMAINS.providerAcknowledgement,
          });
        }
        if (req.method === 'GET' && path === '/intents') {
          return send(res, 200, {
            intents: db.all('SELECT * FROM provider_intents ORDER BY created_at, id').map(record),
          });
        }
        let m = /^\/intents\/([\w-]{1,64})$/.exec(path);
        if (req.method === 'GET' && m) {
          const r = getRow(m[1] as string);
          return r ? send(res, 200, record(r)) : send(res, 404, { code: 'NOT_FOUND' });
        }
        m = /^\/intents\/([\w-]{1,64})\/recovery-claim$/.exec(path);
        if (req.method === 'POST' && m) {
          const id = m[1] as string;
          const b = claimBody.parse(await readJson(req));
          const r = getRow(id);
          if (!r) return send(res, 404, { code: 'NOT_FOUND' });
          if (
            db.get(
              'SELECT 1 AS x FROM provider_released_claims WHERE intent_id = ? AND claim_key = ?',
              id,
              b.claim_key,
            )
          )
            return send(res, 409, { code: 'CLAIM_RELEASED', record: record(r) });
          // atomic exclusion: only the exact pending_sender version can be claimed; a late callback then no-ops
          const u = db.run(
            "UPDATE provider_intents SET state='pending_receiver', claim_key=?, version=version+1, updated_at=? WHERE id=? AND state='pending_sender' AND version=?",
            b.claim_key,
            iso(),
            id,
            BigInt(b.expected_version),
          );
          if (u.changes === 1) {
            const row = getRow(id) as IntentRow;
            history(id, Number(row.version), 'pending_receiver', 'recovery claimed');
            return send(res, 200, { idempotent: false, record: record(row) });
          }
          const cur = getRow(id) as IntentRow;
          if (cur.claim_key === b.claim_key) return send(res, 200, { idempotent: true, record: record(cur) });
          return send(res, 409, { code: 'PROVIDER_STATE_CHANGED', record: record(cur) });
        }
        m = /^\/intents\/([\w-]{1,64})\/recovery-release$/.exec(path);
        if (req.method === 'POST' && m) {
          // Release finding D1: only the holder of the claim can release it, and only while the intent is still
          // claimed and unfinished. The intent returns to the provider's own handling (pending_sender, new version);
          // a released claim key can never be used again. Repeating a release with the same key is idempotent.
          const id = m[1] as string;
          const b = releaseBody.parse(await readJson(req));
          const r = getRow(id);
          if (!r) return send(res, 404, { code: 'NOT_FOUND' });
          const done = db.get(
            'SELECT released_at FROM provider_released_claims WHERE intent_id = ? AND claim_key = ?',
            id,
            b.claim_key,
          );
          if (done) return send(res, 200, { idempotent: true, record: record(r) });
          if (r.claim_key !== b.claim_key)
            return send(res, 409, { code: 'CLAIM_MISMATCH', record: record(r) });
          if (r.state !== 'pending_receiver')
            return send(res, 409, { code: 'PROVIDER_STATE_CHANGED', record: record(r) });
          let released = false;
          db.transaction(() => {
            const u = db.run(
              "UPDATE provider_intents SET state='pending_sender', claim_key=NULL, version=version+1, updated_at=? WHERE id=? AND state='pending_receiver' AND claim_key=? AND payout_tx_hash IS NULL",
              iso(),
              id,
              b.claim_key,
            );
            if (u.changes !== 1) return;
            db.run(
              'INSERT INTO provider_released_claims (intent_id, claim_key, released_at, reason) VALUES (?, ?, ?, ?)',
              id,
              b.claim_key,
              iso(),
              b.reason,
            );
            released = true;
          });
          if (!released)
            return send(res, 409, {
              code: 'PROVIDER_STATE_CHANGED',
              record: record(getRow(id) as IntentRow),
            });
          const row = getRow(id) as IntentRow;
          history(id, Number(row.version), 'pending_sender', `recovery claim released: ${b.reason}`);
          return send(res, 200, { idempotent: false, record: record(row) });
        }
        m = /^\/intents\/([\w-]{1,64})\/complete$/.exec(path);
        if (req.method === 'POST' && m) {
          const id = m[1] as string;
          const b = completeBody.parse(await readJson(req));
          const r = getRow(id);
          if (!r) return send(res, 404, { code: 'NOT_FOUND' });
          if (r.claim_key !== b.claim_key)
            return send(res, 409, { code: 'CLAIM_MISMATCH', record: record(r) });
          if (r.state === 'completed') {
            return r.payout_tx_hash === b.payout_tx_hash
              ? send(res, 200, { idempotent: true, record: record(r), acknowledgement: acknowledge(r) })
              : send(res, 409, { code: 'ALREADY_COMPLETED_WITH_OTHER_HASH', record: record(r) });
          }
          const u = db.run(
            "UPDATE provider_intents SET state='completed', payout_tx_hash=?, version=version+1, updated_at=? WHERE id=? AND state='pending_receiver' AND claim_key=?",
            b.payout_tx_hash,
            iso(),
            id,
            b.claim_key,
          );
          if (u.changes !== 1)
            return send(res, 409, {
              code: 'PROVIDER_STATE_CHANGED',
              record: record(getRow(id) as IntentRow),
            });
          const row = getRow(id) as IntentRow;
          history(id, Number(row.version), 'completed', `recovery completed with payout ${b.payout_tx_hash}`);
          return send(res, 200, {
            idempotent: false,
            record: record(row),
            acknowledgement: acknowledge(row),
          });
        }
        // ----- admin (fault injection) -----
        if (req.method === 'POST' && path === '/admin/faults') {
          const b = faultBody.parse(await readJson(req));
          faults.push({
            intent: b.intent,
            mode: b.mode,
            ...(b.delay_ms === undefined ? {} : { delayMs: b.delay_ms }),
          });
          return send(res, 201, { faults });
        }
        if (req.method === 'DELETE' && path === '/admin/faults') {
          faults.length = 0;
          return send(res, 200, { faults });
        }
        if (req.method === 'GET' && path === '/admin/faults') return send(res, 200, { faults });
        return send(res, 404, { code: 'NOT_FOUND' });
      } catch (e) {
        if (e instanceof z.ZodError)
          return send(res, 400, { code: 'INVALID_INPUT', issues: e.issues.map((i) => i.path.join('.')) });
        const code = (e as { code?: string }).code;
        if (code === 'BODY_TOO_LARGE') return send(res, 413, { code });
        if (code === 'BAD_JSON') return send(res, 400, { code });
        return send(res, 500, { code: 'INTERNAL' });
      }
    })();
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    providerToken,
    adminToken,
    db,
    tick,
    faults,
    signingKey: signer.publicKey(),
    close: async () => {
      if (timer) clearInterval(timer);
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}
