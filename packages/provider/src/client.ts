import type { Attestation, ProviderAcknowledgementStatement } from '@shortpaid/receipts';
import { parseStroops, type IntentRecord } from '@shortpaid/core';
import type { ProviderIntentSnapshot } from '@shortpaid/store';
import type { ClaimReleasePort, ClaimResult, CompleteResult, ReleaseResult } from './port.ts';

interface ProviderRecordJson {
  id: string;
  external_id: string;
  state: string;
  version: number;
  network: 'testnet' | 'public';
  destination: string;
  memo: { type: 'text'; value: string };
  asset: { type: 'native' };
  amount: string;
  recipient_test_account: string;
  created_at: string;
  expiry_at: string;
  claim_key: string | null;
}

export function toSnapshot(scope: string, r: ProviderRecordJson): ProviderIntentSnapshot {
  const intent: IntentRecord = {
    id: r.external_id,
    externalId: r.external_id,
    network: r.network,
    asset: r.asset,
    destination: r.destination,
    memo: r.memo,
    amountStroops: parseStroops(r.amount),
    createdAt: r.created_at,
    expiryAt: r.expiry_at,
    recipient: r.recipient_test_account,
  };
  return {
    providerScope: scope,
    intent,
    providerState: r.state,
    providerVersion: r.version,
    claimKey: r.claim_key,
  };
}

/** ProviderPort implementation for the controlled fixture (HTTP, bearer token, loopback). */
export class FixtureProviderClient implements ClaimReleasePort {
  readonly scope: string;
  readonly capabilities = [
    'observe.list',
    'observe.get',
    'observe.version',
    'resolve.claim',
    'resolve.acknowledge',
    'resolve.signed-acknowledgement',
    'resolve.release',
  ] as const;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, token: string, scope = 'fixture', timeoutMs = 5000) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.scope = scope;
    this.timeoutMs = timeoutMs;
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  }

  async listIntents(): Promise<ProviderIntentSnapshot[]> {
    const { status, json } = await this.call('GET', '/intents');
    if (status !== 200) throw new Error(`provider list failed: HTTP ${status}`);
    return (json as { intents: ProviderRecordJson[] }).intents.map((r) => toSnapshot(this.scope, r));
  }

  async getIntent(id: string): Promise<ProviderIntentSnapshot | null> {
    const { status, json } = await this.call('GET', `/intents/${encodeURIComponent(id)}`);
    if (status === 404) return null;
    if (status !== 200) throw new Error(`provider get failed: HTTP ${status}`);
    return toSnapshot(this.scope, json as ProviderRecordJson);
  }

  /** The fixture's declared identity: scope, kind and acknowledgement signing key (to pin in the runner). */
  async identity(): Promise<{
    scope: string;
    kind: string;
    signingKey: string;
    acknowledgementDomain: string;
  }> {
    const { status, json } = await this.call('GET', '/identity');
    if (status !== 200) throw new Error(`provider identity failed: HTTP ${status}`);
    return json as { scope: string; kind: string; signingKey: string; acknowledgementDomain: string };
  }

  /** Raw provider record incl. callback attempts and history, for evidence export. */
  async rawRecord(id: string): Promise<unknown> {
    const { status, json } = await this.call('GET', `/intents/${encodeURIComponent(id)}`);
    if (status !== 200) throw new Error(`provider get failed: HTTP ${status}`);
    return json;
  }

  async createIntent(
    amount: string,
    recipient: string,
    expirySeconds?: number,
  ): Promise<ProviderIntentSnapshot> {
    const { status, json } = await this.call('POST', '/intents', {
      amount,
      recipient,
      ...(expirySeconds === undefined ? {} : { expiry_seconds: expirySeconds }),
    });
    if (status !== 201) throw new Error(`provider create failed: HTTP ${status} ${JSON.stringify(json)}`);
    return toSnapshot(this.scope, json as ProviderRecordJson);
  }

  async claimRecovery(id: string, expectedVersion: number, claimKey: string): Promise<ClaimResult> {
    try {
      const { status, json } = await this.call('POST', `/intents/${encodeURIComponent(id)}/recovery-claim`, {
        expected_version: expectedVersion,
        claim_key: claimKey,
      });
      const j = json as { idempotent?: boolean; record?: ProviderRecordJson; code?: string } | null;
      if (status === 200 && j?.record)
        return { ok: true, idempotent: j.idempotent === true, snapshot: toSnapshot(this.scope, j.record) };
      if (status === 409)
        return {
          ok: false,
          code: 'PROVIDER_STATE_CHANGED',
          snapshot: j?.record ? toSnapshot(this.scope, j.record) : null,
        };
      return { ok: false, code: 'PROVIDER_UNAVAILABLE', snapshot: null };
    } catch {
      return { ok: false, code: 'PROVIDER_UNAVAILABLE', snapshot: null };
    }
  }

  async releaseClaim(id: string, claimKey: string, reason: string): Promise<ReleaseResult> {
    try {
      const { status, json } = await this.call(
        'POST',
        `/intents/${encodeURIComponent(id)}/recovery-release`,
        {
          claim_key: claimKey,
          reason,
        },
      );
      const j = json as { idempotent?: boolean; record?: ProviderRecordJson; code?: string } | null;
      const snapshot = j?.record ? toSnapshot(this.scope, j.record) : null;
      if (status === 200 && snapshot) return { ok: true, idempotent: j?.idempotent === true, snapshot };
      if (status === 404) return { ok: false, code: 'NOT_FOUND', snapshot: null };
      if (status === 409)
        return {
          ok: false,
          code: j?.code === 'CLAIM_MISMATCH' ? 'CLAIM_MISMATCH' : 'PROVIDER_STATE_CHANGED',
          snapshot,
        };
      return { ok: false, code: 'PROVIDER_UNAVAILABLE', snapshot: null };
    } catch {
      return { ok: false, code: 'PROVIDER_UNAVAILABLE', snapshot: null };
    }
  }

  async completeRecovery(id: string, claimKey: string, payoutTxHash: string): Promise<CompleteResult> {
    try {
      const { status, json } = await this.call('POST', `/intents/${encodeURIComponent(id)}/complete`, {
        claim_key: claimKey,
        payout_tx_hash: payoutTxHash,
      });
      const j = json as {
        record?: ProviderRecordJson;
        code?: string;
        acknowledgement?: Attestation<ProviderAcknowledgementStatement>;
      } | null;
      if (status === 200 && j?.record)
        return {
          ok: true,
          snapshot: toSnapshot(this.scope, j.record),
          ...(j.acknowledgement ? { acknowledgement: j.acknowledgement } : {}),
        };
      return { ok: false, code: j?.code ?? `HTTP_${status}` };
    } catch {
      return { ok: false, code: 'PROVIDER_UNAVAILABLE' };
    }
  }

  // ----- admin / fault injection (needs the admin token; used by the demo driver and tests only) -----
  async admin(adminToken: string, method: 'POST' | 'DELETE' | 'GET', body?: unknown): Promise<unknown> {
    const res = await fetch(this.baseUrl + '/admin/faults', {
      method,
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return res.json();
  }
}
