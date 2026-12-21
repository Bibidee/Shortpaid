/**
 * Provider records imported from a file (JSON or CSV), for operators whose provider offers an export but no API
 * (takeover §8). Observation only: an export is the provider's statement at the time it was produced, so the port
 * declares `snapshotAt`, reports say "imported", and `canResolve()` is false for it whatever capabilities it lists.
 *
 * The whole file is refused on the first invalid row: a partly-read export would look like a complete listing.
 */
import { parseStroops, type Asset, type Memo } from '@shortpaid/core';
import type { ProviderCapability } from '@shortpaid/receipts';
import type { ProviderIntentSnapshot } from '@shortpaid/store';
import { z } from 'zod';
import type { ObservationPort } from './port.ts';

const G = /^G[A-Z2-7]{55}$/;
const row = z
  .object({
    id: z.string().regex(/^[\w.:-]{1,64}$/),
    external_id: z.string().min(1).max(128),
    asset: z.string().regex(/^(native|[A-Za-z0-9]{1,12}:G[A-Z2-7]{55})$/),
    amount: z.string().regex(/^\d{1,12}(\.\d{1,7})?$/),
    destination: z.string().regex(G),
    memo_type: z.enum(['none', 'text', 'id', 'hash']),
    memo: z.string().max(64),
    state: z.string().min(1).max(64),
    version: z.coerce.number().int().min(0),
    created_at: z.iso.datetime(),
    expiry_at: z.iso.datetime(),
    recipient: z.string().regex(G),
  })
  .strict();
export type ImportRow = z.infer<typeof row>;

const file = z
  .object({
    schema: z.literal('shortpaid.provider-export/1'),
    provider: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,62}$/),
    network: z.literal('testnet'),
    exported_at: z.iso.datetime(),
    records: z.array(z.unknown()).max(100_000),
  })
  .strict();

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

function assetOf(a: string): Asset {
  if (a === 'native') return { type: 'native' };
  const [code, issuer] = a.split(':') as [string, string];
  return { type: code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12', code, issuer };
}

function rowsToSnapshots(scope: string, rows: unknown[]): ProviderIntentSnapshot[] {
  const seen = new Set<string>();
  return rows.map((raw, i) => {
    const r = row.safeParse(raw);
    if (!r.success)
      throw new ImportError(
        `record ${i + 1}: ${r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}`,
      );
    const v = r.data;
    if (seen.has(v.id)) throw new ImportError(`record ${i + 1}: duplicate id ${v.id}`);
    seen.add(v.id);
    if ((v.memo_type === 'none') !== (v.memo === ''))
      throw new ImportError(`record ${i + 1}: memo and memo_type disagree`);
    const memo: Memo = { type: v.memo_type, value: v.memo };
    return {
      providerScope: scope,
      intent: {
        id: `${scope}:${v.id}`,
        externalId: v.external_id,
        network: 'testnet',
        asset: assetOf(v.asset),
        destination: v.destination,
        memo,
        amountStroops: parseStroops(v.amount),
        createdAt: new Date(v.created_at).toISOString(),
        expiryAt: new Date(v.expiry_at).toISOString(),
        recipient: v.recipient,
      },
      providerState: v.state,
      providerVersion: v.version,
      claimKey: null,
    };
  });
}

/** Minimal RFC 4180 CSV: comma separated, double-quoted fields may contain commas, quotes ("") and newlines. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let field = '';
  let cur: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      cur.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      cur.push(field);
      if (cur.some((x) => x !== '')) rows.push(cur);
      cur = [];
      field = '';
    } else field += c;
  }
  if (quoted) throw new ImportError('CSV ends inside a quoted field');
  cur.push(field);
  if (cur.some((x) => x !== '')) rows.push(cur);
  const [header, ...body] = rows;
  if (!header) throw new ImportError('CSV has no header');
  return body.map((r, i) => {
    if (r.length !== header.length)
      throw new ImportError(`CSV row ${i + 2}: ${r.length} fields, header has ${header.length}`);
    return Object.fromEntries(header.map((h, j) => [h.trim(), r[j] as string]));
  });
}

export class ImportedObservationPort implements ObservationPort {
  readonly scope: string;
  readonly capabilities: readonly ProviderCapability[] = ['observe.list', 'observe.get', 'observe.version'];
  readonly snapshotAt: string;
  private readonly records: Map<string, ProviderIntentSnapshot>;

  private constructor(provider: string, exportedAt: string, snaps: ProviderIntentSnapshot[]) {
    this.scope = `import:${provider}`;
    this.snapshotAt = exportedAt;
    this.records = new Map(snaps.map((s) => [s.intent.id, s]));
  }

  /** A `shortpaid.provider-export/1` JSON document. */
  static fromJson(text: string): ImportedObservationPort {
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new ImportError('not JSON');
    }
    const f = file.safeParse(doc);
    if (!f.success)
      throw new ImportError(f.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; '));
    const scope = `import:${f.data.provider}`;
    return new ImportedObservationPort(
      f.data.provider,
      new Date(f.data.exported_at).toISOString(),
      rowsToSnapshots(scope, f.data.records),
    );
  }

  /** CSV with the JSON record fields as header; the provider name and export time are given by the operator. */
  static fromCsv(text: string, provider: string, exportedAt: string): ImportedObservationPort {
    const meta = file
      .pick({ provider: true, exported_at: true })
      .safeParse({ provider, exported_at: exportedAt });
    if (!meta.success) throw new ImportError('provider name or export time is invalid');
    return new ImportedObservationPort(
      provider,
      new Date(exportedAt).toISOString(),
      rowsToSnapshots(`import:${provider}`, parseCsv(text)),
    );
  }

  async listIntents(): Promise<ProviderIntentSnapshot[]> {
    return [...this.records.values()];
  }

  async getIntent(id: string): Promise<ProviderIntentSnapshot | null> {
    return this.records.get(id) ?? null;
  }
}
