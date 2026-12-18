/** Minimal Horizon client over fetch: fixed base URL, bounded timeout, bounded retries, typed failures. */
export type HorizonFailureKind = 'timeout' | 'network' | 'http' | 'bad_response';

export class HorizonError extends Error {
  readonly kind: HorizonFailureKind;
  readonly status: number | undefined;
  readonly body: unknown;
  constructor(kind: HorizonFailureKind, message: string, status?: number, body?: unknown) {
    super(message);
    this.name = 'HorizonError';
    this.kind = kind;
    this.status = status;
    this.body = body;
  }
}

export interface HorizonOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** extra attempts after the first for GET (timeouts, network errors, 429/5xx) */
  retries?: number;
  backoffMs?: number;
}

export const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org';
export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const FRIENDBOT = 'https://friendbot.stellar.org';

export class HorizonClient {
  readonly baseUrl: string;
  private f: typeof fetch;
  private timeoutMs: number;
  private retries: number;
  private backoffMs: number;
  /** number of HTTP requests issued (for the cost metric) */
  requests = 0;

  constructor(o: HorizonOptions) {
    this.baseUrl = o.baseUrl.replace(/\/+$/, '');
    this.f = o.fetchImpl ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 8000;
    this.retries = o.retries ?? 2;
    this.backoffMs = o.backoffMs ?? 300;
  }

  private async once(
    method: 'GET' | 'POST',
    path: string,
    body?: string,
  ): Promise<{ status: number; json: unknown }> {
    this.requests++;
    let res: Response;
    try {
      res = await this.f(this.baseUrl + path, {
        method,
        headers:
          body === undefined
            ? { accept: 'application/json' }
            : { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === 'TimeoutError' || name === 'AbortError')
        throw new HorizonError('timeout', `timeout after ${this.timeoutMs} ms: ${method} ${path}`);
      throw new HorizonError('network', `network error: ${(e as Error).message}`);
    }
    let json: unknown = null;
    const text = await res.text();
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new HorizonError('bad_response', `non-JSON response (${res.status}) from ${path}`, res.status);
      }
    }
    return { status: res.status, json };
  }

  /** GET with bounded retries on transient failures. 404 returns {status:404}; other 4xx throw. */
  async get(path: string): Promise<{ status: number; json: unknown }> {
    let last: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const r = await this.once('GET', path);
        if (r.status === 429 || r.status >= 500)
          throw new HorizonError('http', `HTTP ${r.status} from ${path}`, r.status, r.json);
        if (r.status >= 400 && r.status !== 404)
          throw new HorizonError('http', `HTTP ${r.status} from ${path}`, r.status, r.json);
        return r;
      } catch (e) {
        last = e;
        const transient =
          e instanceof HorizonError &&
          (e.kind === 'timeout' ||
            e.kind === 'network' ||
            (e.kind === 'http' && (e.status === 429 || (e.status ?? 0) >= 500)));
        if (!transient || attempt === this.retries) throw e;
        await new Promise((r) => setTimeout(r, this.backoffMs * 2 ** attempt));
      }
    }
    throw last;
  }

  /** POST /transactions is never retried here: the caller decides, using the stored envelope hash. */
  async postTransaction(xdr: string): Promise<{ status: number; json: unknown }> {
    return this.once('POST', '/transactions', `tx=${encodeURIComponent(xdr)}`);
  }
}

export interface LedgerHealth {
  latestLedger: number;
  closedAt: string;
  networkPassphrase: string;
  horizonVersion: string;
}

export async function fetchLedgerHealth(h: HorizonClient): Promise<LedgerHealth> {
  const { json } = await h.get('/');
  const j = json as Record<string, unknown> | null;
  if (!j || typeof j.history_latest_ledger !== 'number' || typeof j.network_passphrase !== 'string')
    throw new HorizonError('bad_response', 'unexpected Horizon root document');
  return {
    latestLedger: j.history_latest_ledger,
    closedAt: String(j.history_latest_ledger_closed_at),
    networkPassphrase: j.network_passphrase,
    horizonVersion: String(j.horizon_version ?? ''),
  };
}

export async function friendbotFund(
  address: string,
  fetchImpl: typeof fetch = fetch,
  base = FRIENDBOT,
): Promise<void> {
  const res = await fetchImpl(`${base}/?addr=${encodeURIComponent(address)}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status !== 200) throw new HorizonError('http', `friendbot HTTP ${res.status}`, res.status);
}
