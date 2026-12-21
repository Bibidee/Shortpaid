/**
 * SEP-24 as an observation-only provider port (takeover §8). It reads the anchor's own transaction records and
 * maps them for the matcher. It has no claim or completion method: Shortpaid holds no authority over an independent
 * anchor, so a runner given this port can observe and review, never resolve.
 */
import type { ObservationPort } from '@shortpaid/provider';
import type { ProviderCapability } from '@shortpaid/receipts';
import type { ProviderIntentSnapshot } from '@shortpaid/store';
import { mapSep24Withdrawal, type Sep24Record } from './sep24.ts';

/** The one call this port needs; AnchorClient implements it after SEP-10 authentication. */
export interface Sep24Reader {
  readonly homeDomain: string;
  getTransaction(id: string): Promise<{ record: Sep24Record }>;
}

export class Sep24ObservationPort implements ObservationPort {
  readonly scope: string;
  /** read one record by id; no listing, no versions (the anchor's updated_at orders readings), no resolution */
  readonly capabilities: readonly ProviderCapability[] = ['observe.get'];
  private readonly reader: Sep24Reader;
  private readonly tracked: string[];

  /** `tracked`: the SEP-24 transaction ids this operator is entitled to read (from its own SEP-24 sessions) */
  constructor(reader: Sep24Reader, tracked: string[]) {
    this.reader = reader;
    this.scope = `sep24:${reader.homeDomain}`;
    this.tracked = [...new Set(tracked)];
  }

  private snapshot(r: Sep24Record): ProviderIntentSnapshot | null {
    const m = mapSep24Withdrawal(r);
    if (!m) return null;
    return {
      providerScope: this.scope,
      intent: m.intent,
      providerState: m.provider.state,
      providerVersion: m.provider.version,
      claimKey: null,
    };
  }

  /** Every tracked record, read one by one. One unreadable record fails the listing (never a partial "success"). */
  async listIntents(): Promise<ProviderIntentSnapshot[]> {
    const out: ProviderIntentSnapshot[] = [];
    for (const id of this.tracked) {
      const s = this.snapshot((await this.reader.getTransaction(id)).record);
      if (s) out.push(s);
    }
    return out;
  }

  /** `id` is the intent id (`sep24:<anchor id>`) the mapping produced. */
  async getIntent(id: string): Promise<ProviderIntentSnapshot | null> {
    const anchorId = id.startsWith('sep24:') ? id.slice('sep24:'.length) : id;
    if (!this.tracked.includes(anchorId)) return null;
    return this.snapshot((await this.reader.getTransaction(anchorId)).record);
  }
}
