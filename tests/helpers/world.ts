import { HorizonClient, generateWallet } from '@shortpaid/stellar';
import {
  FixtureProviderClient,
  startProvider,
  type ObservationPort,
  type ProviderHandle,
} from '@shortpaid/provider';
import { Reconciler, type CrashPoint, type RunnerConfig } from '@shortpaid/runner';
import {
  backupDatabase,
  migrate,
  openDb,
  restoreDatabase,
  Store,
  type ProviderIntentSnapshot,
} from '@shortpaid/store';
import { TESTNET_PASSPHRASE } from '@shortpaid/stellar';
import { FakeHorizon } from './fake-horizon.ts';
import { tmpPath } from './fixtures.ts';

export interface WorldOptions {
  graceMs?: number;
  validWindowSeconds?: number;
  pageSize?: number;
  maxPagesPerScan?: number;
  payoutCap?: bigint;
  retries?: number;
  /** start the fake clock at wall-clock now + this offset (needed when a child process uses the real clock) */
  wallClockOffsetMs?: number;
}

/** A complete offline Shortpaid world: fake Horizon + controlled provider + runner state on real SQLite files. */
export class World {
  t = Date.parse('2026-12-18T10:00:00Z');
  fh!: FakeHorizon;
  provider!: ProviderHandle;
  client!: FixtureProviderClient;
  receiving = generateWallet();
  customer = generateWallet();
  payout = generateWallet();
  recipient = generateWallet();
  /** signs receipts only; never funded (key separation from the payout account) */
  issuer = generateWallet();
  /** the provider fixture's acknowledgement signing key */
  providerSigner = generateWallet();
  dbPath = tmpPath('runner.sqlite');
  config!: RunnerConfig;
  store!: Store;
  recon!: Reconciler;
  /** a different provider port for the runner (e.g. an observation-only adapter); default: the fixture client */
  port?: ObservationPort;
  opts: WorldOptions;

  constructor(opts: WorldOptions = {}) {
    this.opts = opts;
  }

  static async create(opts: WorldOptions = {}): Promise<World> {
    const w = new World(opts);
    if (opts.wallClockOffsetMs !== undefined) w.t = Date.now() + opts.wallClockOffsetMs;
    w.fh = await new FakeHorizon().start();
    w.fh.clock = () => w.t;
    for (const x of [w.receiving, w.customer, w.payout, w.recipient]) w.fh.fund(x.publicKey);
    w.provider = await startProvider({
      dbPath: tmpPath('provider.sqlite'),
      receivingAccount: w.receiving.publicKey,
      horizon: new HorizonClient({ baseUrl: w.fh.url, timeoutMs: 400, retries: 0 }),
      autoTick: false,
      now: () => w.t,
      completionMs: 3000,
      signingSecret: w.providerSigner.secret,
    });
    w.client = new FixtureProviderClient(w.provider.url, w.provider.providerToken);
    w.config = {
      network: 'testnet',
      passphrase: TESTNET_PASSPHRASE,
      horizonUrl: w.fh.url,
      dbPath: w.dbPath,
      receivingAccount: w.receiving.publicKey,
      payoutSecret: w.payout.secret,
      providerUrl: w.provider.url,
      providerToken: w.provider.providerToken,
      operatorToken: 'o'.repeat(32),
      graceMs: opts.graceMs ?? 30_000,
      payoutCapStroops: opts.payoutCap ?? 100_000_000n,
      validWindowSeconds: opts.validWindowSeconds ?? 600,
      providerSigningKey: w.provider.signingKey,
      issuerSecret: w.issuer.secret,
    };
    w.recon = w.newReconciler();
    return w;
  }

  /** (Re)open the runner state from the same database file: models a process restart. */
  newReconciler(
    crash?: (p: CrashPoint) => void,
    worker = 'w-' + Math.random().toString(16).slice(2, 8),
  ): Reconciler {
    if (this.store) this.store.db.close();
    const db = openDb(this.dbPath);
    migrate(db);
    this.store = new Store(db, { clock: () => new Date(this.t).toISOString() });
    const horizon = new HorizonClient({
      baseUrl: this.fh.url,
      timeoutMs: 400,
      retries: this.opts.retries ?? 1,
      backoffMs: 1,
    });
    this.recon = new Reconciler({
      store: this.store,
      horizon,
      provider: this.port ?? this.client,
      config: this.config,
      worker,
      ...(crash ? { crash } : {}),
      ...(this.opts.pageSize ? { pageSize: this.opts.pageSize } : {}),
      ...(this.opts.maxPagesPerScan ? { maxPagesPerScan: this.opts.maxPagesPerScan } : {}),
    });
    return this.recon;
  }

  /** A second, independent runner process view (own connection) on the same database file. */
  extraReconciler(
    worker: string,
    lease: { leaseMs?: number; heartbeatMs?: number } = {},
  ): { recon: Reconciler; close(): void } {
    const db = openDb(this.dbPath);
    const store = new Store(db, { clock: () => new Date(this.t).toISOString() });
    const horizon = new HorizonClient({ baseUrl: this.fh.url, timeoutMs: 400, retries: 1, backoffMs: 1 });
    const recon = new Reconciler({
      store,
      horizon,
      provider: this.client,
      config: this.config,
      worker,
      ...lease,
    });
    return { recon, close: () => db.close() };
  }

  /**
   * A restored deployment (release finding E): a verified backup of OUR database, restored into its own file with the
   * supported restore command, running beside the original. The operator's --original-stopped is taken at its word.
   */
  restoredInstance(o: { worker?: string; crash?: (p: CrashPoint) => void } = {}): {
    recon: Reconciler;
    store: Store;
    close(): void;
  } {
    const backup = tmpPath('backup.sqlite');
    backupDatabase(this.store.db, backup);
    const target = tmpPath('restored.sqlite');
    restoreDatabase(backup, target, { originalStopped: true, now: new Date(this.t).toISOString() });
    const db = openDb(target);
    migrate(db);
    const store = new Store(db, { clock: () => new Date(this.t).toISOString() });
    const horizon = new HorizonClient({ baseUrl: this.fh.url, timeoutMs: 400, retries: 1, backoffMs: 1 });
    const recon = new Reconciler({
      store,
      horizon,
      provider: this.client,
      config: this.config,
      worker: o.worker ?? 'restored',
      ...(o.crash ? { crash: o.crash } : {}),
    });
    return { recon, store, close: () => db.close() };
  }

  /**
   * A second Shortpaid deployment: its OWN database file (not a second connection to ours), the same provider,
   * ledger and payout key. Models two instances, or an instance plus a restored copy, running at the same time.
   */
  independentInstance(
    o: { provider?: ObservationPort; worker?: string; crash?: (p: CrashPoint) => void } = {},
  ): { recon: Reconciler; store: Store; close(): void } {
    const db = openDb(tmpPath('instance.sqlite'));
    migrate(db);
    const store = new Store(db, { clock: () => new Date(this.t).toISOString() });
    const horizon = new HorizonClient({ baseUrl: this.fh.url, timeoutMs: 400, retries: 1, backoffMs: 1 });
    const recon = new Reconciler({
      store,
      horizon,
      provider: o.provider ?? this.client,
      config: this.config,
      worker: o.worker ?? 'instance-b',
      ...(o.crash ? { crash: o.crash } : {}),
    });
    return { recon, store, close: () => db.close() };
  }

  createIntent(amount = '10.0000000'): Promise<ProviderIntentSnapshot> {
    return this.client.createIntent(amount, this.recipient.publicKey);
  }

  customerPays(s: ProviderIntentSnapshot, o: { amount?: string; memo?: string } = {}) {
    return this.fh.addPayment({
      from: this.customer.publicKey,
      to: this.receiving.publicKey,
      amount: o.amount ?? (Number(s.intent.amountStroops) / 1e7).toFixed(7),
      memoType: 'text',
      memo: o.memo ?? s.intent.memo.value,
    });
  }

  async drop(s: ProviderIntentSnapshot): Promise<void> {
    await this.client.admin(this.provider.adminToken, 'POST', { intent: s.intent.id, mode: 'drop' });
  }

  async advance(ms: number): Promise<void> {
    this.t += ms;
    await this.provider.tick();
  }

  /** Run the provider's retry schedule to exhaustion (0 / +2 s / +4 s) and let the grace window elapse. */
  async runPastGrace(): Promise<void> {
    await this.provider.tick();
    await this.advance(2000);
    await this.advance(2000);
    await this.advance(30_000);
  }

  payoutsOnLedger(): number {
    return this.fh.records.filter(
      (r) => r.type === 'payment' && r.from === this.payout.publicKey && r.to === this.recipient.publicKey,
    ).length;
  }

  async close(): Promise<void> {
    this.store.db.close();
    await this.provider.close();
    await this.fh.stop();
  }
}
