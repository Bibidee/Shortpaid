import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { formatStroops, parseStroops } from '@shortpaid/core';
import { TESTNET_PASSPHRASE } from '@shortpaid/stellar';
import type { Transaction } from '@stellar/stellar-sdk';
import { TransactionBuilder } from '@stellar/stellar-sdk';

/**
 * In-memory stand-in for Horizon testnet used ONLY by offline tests (never as evidence of chain facts).
 * It speaks the subset Shortpaid uses and checks what matters for safety: XDR parse, sequence, time bounds,
 * balance. Fault knobs model timeouts, resets and lost submit responses.
 */
const FRIENDBOT = 'GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR';

export interface FakeRecord {
  id: string;
  type: 'payment' | 'create_account' | 'path_payment_strict_receive';
  from: string;
  /** transaction source when it differs from the operation source (`from`) */
  txSource?: string;
  to: string;
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  amount: string;
  success: boolean;
  txHash: string;
  memoType: string;
  memo: string;
  ledger: number;
  createdAt: string;
}

interface AcctState {
  sequence: bigint;
  balance: bigint;
}

export class FakeHorizon {
  server!: Server;
  url = '';
  clock: () => number = () => Date.now();
  records: FakeRecord[] = [];
  accounts = new Map<string, AcctState>();
  applied = new Map<string, { ledger: number; successful: boolean }>();
  ledger = 1000;
  nextId = 1_000_000;
  requests: string[] = [];
  submits = 0;
  /** knobs */
  faults = {
    timeoutNext: 0, // hang the next N requests (client times out)
    timeoutSubmitNext: 0, // hang the next N POST /transactions only
    http503Next: 0,
    loseSubmitResponseNext: 0, // apply the tx but answer 504 / drop
    rejectSubmitNext: null as null | string, // result code for next submit (tx not applied)
    resetBelowLedger: null as null | number,
    /** answer 404 to requests this predicate selects (history temporarily unavailable, pruned or reset) */
    notFoundWhen: null as null | ((method: string, path: string, search: string) => boolean),
  };
  passphrase = TESTNET_PASSPHRASE;
  /** called before every request is answered (tests use it to move the clock in the middle of an await) */
  onRequest: ((method: string, path: string) => void | Promise<void>) | null = null;

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  /** Create and fund an account. Like Horizon, its payment feed starts with the create_account operation. */
  fund(pub: string, balance = 10_000n * 10_000_000n): void {
    this.accounts.set(pub, { sequence: 1000n, balance });
    this.addPayment({ type: 'create_account', from: FRIENDBOT, to: pub, amount: formatStroops(balance) });
  }

  /** Retention: records with an id below this are no longer served (models pruned history). */
  prunedBelowId: bigint | null = null;

  private nowIso(): string {
    return new Date(this.clock()).toISOString();
  }

  /** Inject a payment as if it were already on the ledger (customer side). */
  addPayment(p: Partial<FakeRecord> & Pick<FakeRecord, 'from' | 'to' | 'amount'>): FakeRecord {
    this.ledger += 1;
    const id = String(this.nextId++);
    const rec: FakeRecord = {
      id,
      type: 'payment',
      asset_type: 'native',
      success: true,
      txHash: id.padStart(64, 'e'),
      memoType: 'none',
      memo: '',
      ledger: this.ledger,
      createdAt: this.nowIso(),
      ...p,
    };
    this.records.push(rec);
    return rec;
  }

  private toHorizon(r: FakeRecord): Record<string, unknown> {
    return {
      _links: { self: { href: `${this.url}/operations/${r.id}` } },
      id: r.id,
      paging_token: r.id,
      transaction_successful: r.success,
      source_account: r.from,
      type: r.type,
      created_at: r.createdAt,
      transaction_hash: r.txHash,
      ...(r.type === 'create_account'
        ? { account: r.to, funder: r.from, starting_balance: r.amount }
        : {
            asset_type: r.asset_type,
            ...(r.asset_code ? { asset_code: r.asset_code, asset_issuer: r.asset_issuer } : {}),
            from: r.from,
            to: r.to,
            amount: r.amount,
          }),
      transaction: {
        id: r.txHash,
        hash: r.txHash,
        successful: r.success,
        ledger: r.ledger,
        created_at: r.createdAt,
        memo_type: r.memoType,
        ...(r.memoType === 'none' ? {} : { memo: r.memo }),
      },
    };
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.url);
    this.requests.push(`${req.method} ${url.pathname}${url.search}`);
    if (this.onRequest) await this.onRequest(req.method ?? 'GET', url.pathname);
    if (this.faults.timeoutNext > 0) {
      this.faults.timeoutNext--;
      return; // never answer
    }
    if (req.method === 'POST' && this.faults.timeoutSubmitNext > 0) {
      this.faults.timeoutSubmitNext--;
      return;
    }
    if (this.faults.notFoundWhen?.(req.method ?? 'GET', url.pathname, url.search))
      return this.json(res, 404, { status: 404, title: 'Resource Missing' });
    if (this.faults.http503Next > 0) {
      this.faults.http503Next--;
      return this.json(res, 503, { title: 'Service Unavailable' });
    }
    const path = url.pathname;
    if (req.method === 'GET' && path === '/') {
      const latest = this.faults.resetBelowLedger ?? this.ledger;
      return this.json(res, 200, {
        horizon_version: 'fake-1',
        history_latest_ledger: latest,
        history_latest_ledger_closed_at: this.nowIso(),
        network_passphrase: this.passphrase,
      });
    }
    let m = /^\/accounts\/([^/]+)\/payments$/.exec(path);
    if (req.method === 'GET' && m) {
      const acct = decodeURIComponent(m[1] as string);
      if (!this.accounts.has(acct) && !this.records.some((r) => r.to === acct))
        return this.json(res, 404, { status: 404 });
      const cursor = url.searchParams.get('cursor');
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 10), 200);
      const includeFailed = url.searchParams.get('include_failed') === 'true';
      const all = this.records
        .filter((r) => r.to === acct || r.from === acct)
        .filter((r) => includeFailed || r.success)
        .filter((r) => this.prunedBelowId === null || BigInt(r.id) >= this.prunedBelowId)
        .filter((r) => cursor === null || BigInt(r.id) > BigInt(cursor));
      return this.json(res, 200, {
        _embedded: { records: all.slice(0, limit).map((r) => this.toHorizon(r)) },
      });
    }
    m = /^\/accounts\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && m) {
      const a = this.accounts.get(decodeURIComponent(m[1] as string));
      if (!a) return this.json(res, 404, { status: 404 });
      return this.json(res, 200, { id: m[1], sequence: a.sequence.toString() });
    }
    m = /^\/transactions\/([0-9a-f]{64})$/.exec(path);
    if (req.method === 'GET' && m) {
      const t = this.applied.get(m[1] as string);
      if (!t) return this.json(res, 404, { status: 404 });
      const recs = this.records.filter((r) => r.txHash === m![1]);
      const first = recs[0];
      return this.json(res, 200, {
        hash: m[1],
        ledger: t.ledger,
        successful: t.successful,
        created_at: this.nowIso(),
        ...(first
          ? {
              source_account: first.txSource ?? first.from,
              memo_type: first.memoType,
              ...(first.memoType === 'none' ? {} : { memo: first.memo }),
              operation_count: recs.length,
            }
          : {}),
      });
    }
    m = /^\/transactions\/([0-9a-f]{64})\/operations$/.exec(path);
    if (req.method === 'GET' && m) {
      if (!this.applied.has(m[1] as string)) return this.json(res, 404, { status: 404 });
      const recs = this.records.filter((r) => r.txHash === m![1]);
      return this.json(res, 200, { _embedded: { records: recs.map((r) => this.toHorizon(r)) } });
    }
    m = /^\/operations\/(\d+)$/.exec(path);
    if (req.method === 'GET' && m) {
      const r = this.records.find((x) => x.id === m![1]);
      if (!r) return this.json(res, 404, { status: 404 });
      return this.json(res, 200, this.toHorizon(r));
    }
    if (req.method === 'POST' && path === '/transactions') {
      let body = '';
      for await (const c of req) body += c;
      return this.submit(res, new URLSearchParams(body).get('tx') ?? '');
    }
    return this.json(res, 404, { status: 404 });
  }

  private submit(res: ServerResponse, xdr: string): void {
    this.submits++;
    let tx: Transaction;
    try {
      tx = TransactionBuilder.fromXDR(xdr, this.passphrase) as Transaction;
    } catch {
      return this.json(res, 400, { extras: { result_codes: { transaction: 'tx_malformed' } } });
    }
    const hash = Buffer.from(tx.hash()).toString('hex');
    const reject = (code: string) => this.json(res, 400, { extras: { result_codes: { transaction: code } } });
    if (this.faults.rejectSubmitNext) {
      const c = this.faults.rejectSubmitNext;
      this.faults.rejectSubmitNext = null;
      return reject(c);
    }
    const src = this.accounts.get(tx.source);
    if (!src) return reject('tx_no_source_account');
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    if (maxTime !== 0 && Math.floor(this.clock() / 1000) > maxTime) return reject('tx_too_late');
    if (BigInt(tx.sequence) !== src.sequence + 1n) return reject('tx_bad_seq');
    const op = tx.operations[0] as {
      type: string;
      destination: string;
      amount: string;
      asset: { isNative(): boolean };
    };
    const stroops = parseStroops(op.amount);
    if (op.type !== 'payment' || !op.asset.isNative()) return reject('tx_failed');
    if (src.balance < stroops + 1000n) return reject('tx_insufficient_balance');
    // apply
    src.sequence += 1n;
    src.balance -= stroops + BigInt(tx.fee);
    const dest = this.accounts.get(op.destination);
    if (dest) dest.balance += stroops;
    const memo = tx.memo as { type: string; value?: unknown };
    const rec = this.addPayment({
      from: tx.source,
      to: op.destination,
      amount: formatStroops(stroops),
      txHash: hash,
      memoType: memo.type === 'none' ? 'none' : memo.type,
      memo: memo.type === 'text' ? Buffer.from(memo.value as Uint8Array | string).toString('utf8') : '',
    });
    this.applied.set(hash, { ledger: rec.ledger, successful: true });
    if (this.faults.loseSubmitResponseNext > 0) {
      this.faults.loseSubmitResponseNext--;
      res.writeHead(504, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ title: 'Timeout', status: 504 }));
    }
    this.json(res, 200, { hash, ledger: rec.ledger, successful: true });
  }
}
