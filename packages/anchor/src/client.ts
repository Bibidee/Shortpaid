/**
 * Minimal SEP-1 / SEP-10 / SEP-24 client for an anchor's TESTNET reference deployment.
 * Read-only towards the anchor's records: it authenticates (signs a challenge, which moves no funds), starts a
 * withdrawal and reads transaction records. It never sends funds; payments are built by the caller.
 * Hosts are allow-listed and the network passphrase is fixed to testnet.
 */
import { Networks, WebAuth, type Keypair } from '@stellar/stellar-sdk';
import { redactSep24, type Sep24Record } from './sep24.ts';

export const ALLOWED_ANCHOR_HOSTS = new Set(['testanchor.stellar.org']);

export interface AnchorInfo {
  homeDomain: string;
  signingKey: string;
  webAuth: string;
  sep24: string;
}

export class AnchorError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AnchorError';
    this.status = status;
  }
}

function tomlString(toml: string, key: string): string | undefined {
  const m = new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm').exec(toml);
  return m?.[1];
}

function assertAllowed(url: string, homeDomain: string): void {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.hostname !== homeDomain || !ALLOWED_ANCHOR_HOSTS.has(u.hostname))
    throw new AnchorError(`endpoint ${u.origin} is not on the anchor allow-list`);
}

/** Parse the anchor's stellar.toml (SEP-1). Refuses a non-testnet passphrase or endpoints on another host. */
export function parseStellarToml(toml: string, homeDomain: string): AnchorInfo {
  if (!ALLOWED_ANCHOR_HOSTS.has(homeDomain)) throw new AnchorError(`${homeDomain} is not an allowed anchor`);
  const pass = tomlString(toml, 'NETWORK_PASSPHRASE');
  if (pass !== Networks.TESTNET)
    throw new AnchorError(`anchor network is not testnet: ${JSON.stringify(pass)}`);
  const signingKey = tomlString(toml, 'SIGNING_KEY');
  const webAuth = tomlString(toml, 'WEB_AUTH_ENDPOINT');
  const sep24 = tomlString(toml, 'TRANSFER_SERVER_SEP0024');
  if (!signingKey || !webAuth || !sep24)
    throw new AnchorError('stellar.toml lacks SIGNING_KEY, WEB_AUTH or SEP-24');
  assertAllowed(webAuth, homeDomain);
  assertAllowed(sep24, homeDomain);
  return { homeDomain, signingKey, webAuth, sep24: sep24.replace(/\/+$/, '') };
}

export interface AnchorClientOptions {
  homeDomain: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class AnchorClient {
  readonly homeDomain: string;
  private f: typeof fetch;
  private timeoutMs: number;
  private info: AnchorInfo | null = null;
  private token: string | null = null;
  requests = 0;

  constructor(o: AnchorClientOptions) {
    if (!ALLOWED_ANCHOR_HOSTS.has(o.homeDomain))
      throw new AnchorError(`${o.homeDomain} is not an allowed anchor`);
    this.homeDomain = o.homeDomain;
    this.f = o.fetchImpl ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 15_000;
  }

  private async call(url: string, init: RequestInit = {}): Promise<{ status: number; text: string }> {
    assertAllowed(url, this.homeDomain);
    this.requests++;
    const res = await this.f(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    return { status: res.status, text: await res.text() };
  }

  private async json(url: string, init: RequestInit = {}): Promise<unknown> {
    const { status, text } = await this.call(url, init);
    if (status < 200 || status >= 300)
      throw new AnchorError(`anchor answered ${status} for ${new URL(url).pathname}`, status);
    try {
      return JSON.parse(text);
    } catch {
      throw new AnchorError(`anchor answered non-JSON for ${new URL(url).pathname}`, status);
    }
  }

  async discover(): Promise<AnchorInfo> {
    const { status, text } = await this.call(`https://${this.homeDomain}/.well-known/stellar.toml`);
    if (status !== 200) throw new AnchorError(`stellar.toml answered ${status}`, status);
    this.info = parseStellarToml(text, this.homeDomain);
    return this.info;
  }

  /** SEP-10: fetch a challenge, verify the anchor's signature and fields, sign it with the user's key. */
  async authenticate(user: Keypair): Promise<void> {
    const info = this.info ?? (await this.discover());
    const ch = (await this.json(`${info.webAuth}?account=${encodeURIComponent(user.publicKey())}`)) as {
      transaction?: string;
    };
    if (!ch.transaction) throw new AnchorError('challenge lacks a transaction');
    const webAuthDomain = new URL(info.webAuth).hostname;
    const { tx, clientAccountID } = WebAuth.readChallengeTx(
      ch.transaction,
      info.signingKey,
      Networks.TESTNET,
      this.homeDomain,
      webAuthDomain,
    );
    if (clientAccountID !== user.publicKey()) throw new AnchorError('challenge is for another account');
    tx.sign(user);
    const r = (await this.json(info.webAuth, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ transaction: tx.toXDR() }),
    })) as { token?: string };
    if (!r.token) throw new AnchorError('SEP-10 answered without a token');
    this.token = r.token;
  }

  private auth(): Record<string, string> {
    if (!this.token) throw new AnchorError('not authenticated');
    return { authorization: `Bearer ${this.token}` };
  }

  /** SEP-24 interactive withdrawal. Returns the id and the anchor's interactive URL (token-bearing: never store it). */
  async startWithdrawal(p: {
    assetCode: string;
    amount: string;
    account: string;
  }): Promise<{ id: string; url: string }> {
    const info = this.info ?? (await this.discover());
    const r = (await this.json(`${info.sep24}/transactions/withdraw/interactive`, {
      method: 'POST',
      headers: { ...this.auth(), 'content-type': 'application/json' },
      body: JSON.stringify({ asset_code: p.assetCode, amount: p.amount, account: p.account }),
    })) as { type?: string; id?: string; url?: string };
    if (r.type !== 'interactive_customer_info_needed' || !r.id || !r.url)
      throw new AnchorError('unexpected interactive response');
    assertAllowedInteractive(r.url);
    return { id: r.id, url: r.url };
  }

  /** SEP-24 `GET /transaction`. Returns the redacted raw record (for evidence) and the typed view. */
  async getTransaction(id: string): Promise<{ raw: Record<string, unknown>; record: Sep24Record }> {
    const info = this.info ?? (await this.discover());
    const j = (await this.json(`${info.sep24}/transaction?id=${encodeURIComponent(id)}`, {
      headers: this.auth(),
    })) as { transaction?: Record<string, unknown> };
    if (!j.transaction || j.transaction.id !== id)
      throw new AnchorError('transaction record missing or for another id');
    const raw = redactSep24(j.transaction);
    return { raw, record: raw as unknown as Sep24Record };
  }
}

/** The SDF reference anchor serves its interactive page from a sibling host. */
export const ALLOWED_INTERACTIVE_HOSTS = new Set([
  'anchor-ref-ui-testanchor.stellar.org',
  'testanchor.stellar.org',
]);

function assertAllowedInteractive(url: string): void {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !ALLOWED_INTERACTIVE_HOSTS.has(u.hostname))
    throw new AnchorError(`interactive URL host ${u.hostname} is not allowed`);
}
