import {
  canonicalJson,
  isStickyHold,
  sha256Hex,
  type Asset,
  type IntentRecord,
  type LedgerOperation,
  type Memo,
  type Network,
  type RecoveryState,
  type Verdict,
} from '@shortpaid/core';
import { num, str, strOrNull, type Db, type Row } from './db.ts';

export interface ProviderIntentSnapshot {
  providerScope: string;
  intent: IntentRecord;
  providerState: string;
  providerVersion: number;
  /** recovery claim key currently recorded by the provider, if any */
  claimKey: string | null;
}

export interface StoredIntent extends IntentRecord {
  providerScope: string;
  providerState: string;
  providerVersion: number;
  /** when the provider last returned this record; null if never confirmed since migration 2 */
  providerObservedAt: string | null;
  updatedAt: string;
  version: number;
}

export type AckOutcome = 'accepted' | 'retryable' | 'conflict' | 'invalid';
export const ACK_RETRY_LIMIT = 12;
export interface AckAttempt {
  at: string;
  actor: string;
  outcome: AckOutcome;
  code: string;
  detail: string | null;
}
export interface AckStatus {
  attempts: number;
  last: AckAttempt | null;
  deadLetter: boolean;
  nextAttemptAt: string | null;
  history: AckAttempt[];
}

export interface RecoveryRow {
  intentId: string;
  network: Network;
  operationId: string;
  decisionVersion: number;
  idempotencyKey: string;
  state: RecoveryState;
  proposalPayload: string;
  senderAccount: string;
  approvalActor: string | null;
  approvedAt: string | null;
  immutablePayload: string | null;
  signedEnvelopeXdr: string | null;
  signedEnvelopeHash: string | null;
  outboundTxHash: string | null;
  validUntil: string | null;
  claimedBy: string | null;
  leaseExpiresAt: string | null;
  fence: number;
  providerClaimedAt: string | null;
  providerCompletedAt: string | null;
  /** the provider's signed acknowledgement (JSON), when it gave a valid one */
  providerAckAttestation: string | null;
  /** when the provider claim was released (release finding D1), and how (JSON: mode, actor, note) */
  providerClaimReleasedAt: string | null;
  providerClaimRelease: string | null;
  /** the deployment epoch that owns this recovery, and the claim key it was given when taken over (release finding E) */
  ownerEpoch: number;
  takeoverClaimKey: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MatchRow {
  intentId: string;
  network: Network | null;
  operationId: string | null;
  classification: Verdict['classification'];
  reason: string | null;
  hold: string | null;
  proposal: boolean;
  policyVersion: string;
  evidenceDigest: string | null;
  operationIds: string[];
  intentVersion: number;
  providerVersion: number | null;
  evaluatedAt: string;
}

export interface StoredOperation extends LedgerOperation {
  ledger: number;
  observedAt: string;
  rawEvidenceHash: string;
}

export interface ScanOp {
  op: LedgerOperation;
  ledger: number;
  rawEvidenceHash: string;
}

export type Denial =
  | 'NO_PROPOSAL'
  | 'NOT_PROPOSED'
  | 'STALE_APPROVAL'
  | 'SENDER_BUSY'
  | 'CONCURRENT_APPROVAL'
  | 'ALREADY_RECOVERED';

export class StaleWorkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleWorkerError';
  }
}

const isConstraint = (e: unknown): boolean => /constraint|UNIQUE/i.test(String((e as Error)?.message ?? e));

export interface StoreOptions {
  clock?: () => string;
}

/** All reads/writes go through here; every multi-row change is one BEGIN IMMEDIATE transaction. */
export class Store {
  readonly db: Db;
  private clock: () => string;

  constructor(db: Db, opts: StoreOptions = {}) {
    this.db = db;
    this.clock = opts.clock ?? (() => new Date().toISOString());
  }

  now(): string {
    return this.clock();
  }

  // ---------- audit ----------
  audit(actor: string, event: string, intentId: string | null, details: unknown = {}): void {
    this.db.run(
      'INSERT INTO audit_events (at, actor, event, intent_id, details) VALUES (?,?,?,?,?)',
      this.now(),
      actor,
      event,
      intentId,
      canonicalJson(details),
    );
  }

  listAudit(
    intentId?: string,
  ): { id: number; at: string; actor: string; event: string; intentId: string | null; details: unknown }[] {
    const rows = intentId
      ? this.db.all('SELECT * FROM audit_events WHERE intent_id = ? ORDER BY id', intentId)
      : this.db.all('SELECT * FROM audit_events ORDER BY id');
    return rows.map((r) => ({
      id: num(r.id),
      at: str(r.at),
      actor: str(r.actor),
      event: str(r.event),
      intentId: strOrNull(r.intent_id),
      details: JSON.parse(str(r.details)) as unknown,
    }));
  }

  hasEvent(intentId: string, event: string): boolean {
    return (
      this.db.get(
        'SELECT 1 AS x FROM audit_events WHERE intent_id = ? AND event = ? LIMIT 1',
        intentId,
        event,
      ) !== undefined
    );
  }

  // ---------- intents ----------
  private toIntent(r: Row): StoredIntent {
    const asset: Asset =
      r.expected_asset_type === 'native'
        ? { type: 'native' }
        : {
            type: r.expected_asset_type as 'credit_alphanum4' | 'credit_alphanum12',
            code: str(r.asset_code),
            issuer: str(r.issuer),
          };
    return {
      id: str(r.id),
      externalId: str(r.external_id),
      network: str(r.network) as Network,
      asset,
      destination: str(r.destination),
      memo: { type: str(r.memo_type) as Memo['type'], value: str(r.memo_value) },
      amountStroops: r.expected_stroops as bigint,
      createdAt: str(r.created_at),
      expiryAt: str(r.expiry_at),
      recipient: str(r.recipient_test_account),
      providerScope: str(r.provider_scope),
      providerState: str(r.provider_state),
      providerVersion: num(r.provider_version),
      providerObservedAt: strOrNull(r.provider_observed_at),
      updatedAt: str(r.updated_at),
      version: num(r.version),
    };
  }

  getIntent(id: string): StoredIntent | undefined {
    const r = this.db.get('SELECT * FROM intents WHERE id = ?', id);
    return r ? this.toIntent(r) : undefined;
  }

  listIntents(): StoredIntent[] {
    return this.db.all('SELECT * FROM intents ORDER BY created_at, id').map((r) => this.toIntent(r));
  }

  /**
   * Record the provider's current view of an intent. Any change to the provider record or to a bound
   * attribute bumps the row version and revokes a proposal / not-yet-submitted approval built on older evidence.
   * A change explained by our own provider claim (matching idempotency key) is not stale.
   */
  upsertIntentSnapshot(s: ProviderIntentSnapshot): {
    intent: StoredIntent;
    changed: boolean;
    revoked: string[];
  } {
    return this.db.transaction(() => {
      const i = s.intent;
      const existing = this.getIntent(i.id);
      const now = this.now();
      if (!existing) {
        this.db.run(
          `INSERT INTO intents (id, provider_scope, external_id, network, expected_asset_type, asset_code, issuer,
             destination, memo_type, memo_value, expected_stroops, created_at, expiry_at, recipient_test_account,
             provider_state, provider_version, updated_at, version, provider_observed_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`,
          i.id,
          s.providerScope,
          i.externalId,
          i.network,
          i.asset.type,
          i.asset.type === 'native' ? null : i.asset.code,
          i.asset.type === 'native' ? null : i.asset.issuer,
          i.destination,
          i.memo.type,
          i.memo.value,
          i.amountStroops,
          i.createdAt,
          i.expiryAt,
          i.recipient,
          s.providerState,
          s.providerVersion,
          now,
          now,
        );
        return { intent: this.getIntent(i.id) as StoredIntent, changed: true, revoked: [] };
      }
      const boundChanged =
        existing.network !== i.network ||
        canonicalJson(existing.asset) !== canonicalJson(i.asset) ||
        existing.destination !== i.destination ||
        canonicalJson(existing.memo) !== canonicalJson(i.memo) ||
        existing.amountStroops !== i.amountStroops ||
        existing.createdAt !== i.createdAt ||
        existing.expiryAt !== i.expiryAt ||
        existing.recipient !== i.recipient;
      const providerChanged =
        existing.providerState !== s.providerState || existing.providerVersion !== s.providerVersion;
      if (!boundChanged && !providerChanged) {
        this.db.run('UPDATE intents SET provider_observed_at=? WHERE id=?', now, i.id);
        return { intent: this.getIntent(i.id) as StoredIntent, changed: false, revoked: [] };
      }
      if (s.providerVersion < existing.providerVersion) {
        // an older record arriving late (reordered response or replayed callback) never overwrites a newer one
        this.audit('system', 'PROVIDER_STALE_VERSION_IGNORED', i.id, {
          stored: existing.providerVersion,
          received: s.providerVersion,
        });
        return { intent: existing, changed: false, revoked: [] };
      }
      if (s.providerVersion === existing.providerVersion) {
        // same version, different content: the provider contradicts itself; never pick one silently
        this.audit('system', 'PROVIDER_CONFLICTING_SAME_VERSION', i.id, {
          version: s.providerVersion,
          stored: existing.providerState,
          received: s.providerState,
          boundChanged,
        });
        throw new Error(`provider returned conflicting records for ${i.id} at version ${s.providerVersion}`);
      }

      const recovery = this.getRecovery(i.id);
      const explainedByOwnClaim =
        !boundChanged &&
        recovery !== undefined &&
        s.claimKey !== null &&
        s.claimKey === Store.claimKeyOf(recovery);

      this.db.run(
        `UPDATE intents SET network=?, expected_asset_type=?, asset_code=?, issuer=?, destination=?, memo_type=?,
           memo_value=?, expected_stroops=?, created_at=?, expiry_at=?, recipient_test_account=?, provider_state=?,
           provider_version=?, updated_at=?, provider_observed_at=?, version=version+1 WHERE id=?`,
        i.network,
        i.asset.type,
        i.asset.type === 'native' ? null : i.asset.code,
        i.asset.type === 'native' ? null : i.asset.issuer,
        i.destination,
        i.memo.type,
        i.memo.value,
        i.amountStroops,
        i.createdAt,
        i.expiryAt,
        i.recipient,
        s.providerState,
        s.providerVersion,
        now,
        now,
        i.id,
      );
      const revoked: string[] = [];
      if (
        recovery &&
        !explainedByOwnClaim &&
        (recovery.state === 'PROPOSED' || recovery.state === 'AUTHORIZED')
      ) {
        this.db.run(
          "UPDATE recoveries SET state='REVOKED', last_error=?, updated_at=? WHERE intent_id=? AND state IN ('PROPOSED','AUTHORIZED')",
          boundChanged ? 'STALE: intent record changed at provider' : 'STALE: provider state changed',
          now,
          i.id,
        );
        revoked.push(i.id);
        this.audit('system', 'RECOVERY_REVOKED_STALE', i.id, {
          from: recovery.state,
          providerState: s.providerState,
          providerVersion: s.providerVersion,
          boundChanged,
        });
      } else if (
        recovery &&
        !explainedByOwnClaim &&
        ['SUBMISSION_PENDING', 'UNKNOWN_OUTCOME', 'RECONCILE', 'FINAL_CONFIRMED'].includes(recovery.state)
      ) {
        this.audit('system', 'PROVIDER_CHANGED_AFTER_SUBMISSION', i.id, {
          recoveryState: recovery.state,
          providerState: s.providerState,
        });
      }
      return { intent: this.getIntent(i.id) as StoredIntent, changed: true, revoked };
    });
  }

  // ---------- ledger operations & checkpoints ----------
  getCheckpoint(name: string): string | null {
    const r = this.db.get('SELECT cursor FROM checkpoints WHERE name = ?', name);
    return r ? str(r.cursor) : null;
  }

  setCheckpoint(name: string, cursor: string): void {
    this.db.run(
      `INSERT INTO checkpoints (name, cursor, updated_at) VALUES (?,?,?)
       ON CONFLICT(name) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
      name,
      cursor,
      this.now(),
    );
  }

  /** Append what one scan covered of an account's payment feed (takeover H1). */
  recordCoverage(c: {
    scope: string;
    network: Network;
    fromCursor: string | null;
    toCursor: string | null;
    complete: boolean;
    latestLedger: number;
    pages: number;
  }): void {
    this.db.run(
      `INSERT INTO ledger_coverage (scope, network, from_cursor, to_cursor, complete, latest_ledger, pages, observed_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      c.scope,
      c.network,
      c.fromCursor,
      c.toCursor,
      c.complete ? 1 : 0,
      BigInt(c.latestLedger),
      BigInt(c.pages),
      this.now(),
    );
  }

  /** The most recent coverage record for a scope, or null if it was never scanned. */
  latestCoverage(scope: string): {
    complete: boolean;
    toCursor: string | null;
    latestLedger: number;
    observedAt: string;
  } | null {
    const r = this.db.get('SELECT * FROM ledger_coverage WHERE scope = ? ORDER BY id DESC LIMIT 1', scope);
    return r
      ? {
          complete: num(r.complete) === 1,
          toCursor: strOrNull(r.to_cursor),
          latestLedger: num(r.latest_ledger),
          observedAt: str(r.observed_at),
        }
      : null;
  }

  /** Atomically persist a page of operations and advance the cursor: both or neither. */
  commitScanPage(
    checkpoint: string,
    cursor: string,
    page: ScanOp[],
  ): { inserted: number; duplicates: number } {
    return this.db.transaction(() => {
      let inserted = 0;
      let duplicates = 0;
      for (const { op, ledger, rawEvidenceHash } of page) {
        const existing = this.db.get(
          'SELECT raw_evidence_hash FROM ledger_operations WHERE network = ? AND operation_id = ?',
          op.network,
          op.operationId,
        );
        if (existing) {
          if (str(existing.raw_evidence_hash) !== rawEvidenceHash) {
            this.audit('system', 'EVIDENCE_CONFLICT', null, { operationId: op.operationId });
            throw new Error(`conflicting evidence for operation ${op.operationId}`);
          }
          duplicates++;
          continue;
        }
        this.db.run(
          `INSERT INTO ledger_operations (network, operation_id, tx_hash, ledger, op_type, source, destination,
             asset_type, asset_code, issuer, amount_stroops, memo_type, memo_value, success, closed_at, observed_at,
             raw_evidence_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          op.network,
          op.operationId,
          op.txHash,
          BigInt(ledger),
          op.type,
          op.source,
          op.destination,
          op.asset.type,
          op.asset.type === 'native' ? null : op.asset.code,
          op.asset.type === 'native' ? null : op.asset.issuer,
          op.amountStroops,
          op.memo.type,
          op.memo.value,
          op.success ? 1 : 0,
          op.closedAt,
          this.now(),
          rawEvidenceHash,
        );
        inserted++;
      }
      this.setCheckpoint(checkpoint, cursor);
      return { inserted, duplicates };
    });
  }

  private toOp(r: Row): StoredOperation {
    const asset: Asset =
      r.asset_type === 'native'
        ? { type: 'native' }
        : {
            type: r.asset_type as 'credit_alphanum4' | 'credit_alphanum12',
            code: str(r.asset_code),
            issuer: str(r.issuer),
          };
    return {
      operationId: str(r.operation_id),
      txHash: str(r.tx_hash),
      network: str(r.network) as Network,
      type: str(r.op_type),
      source: str(r.source),
      destination: str(r.destination),
      asset,
      amountStroops: r.amount_stroops as bigint,
      memo: { type: str(r.memo_type) as Memo['type'], value: str(r.memo_value) },
      success: num(r.success) === 1,
      closedAt: str(r.closed_at),
      ledger: num(r.ledger),
      observedAt: str(r.observed_at),
      rawEvidenceHash: str(r.raw_evidence_hash),
    };
  }

  listOperations(): StoredOperation[] {
    return this.db
      .all('SELECT * FROM ledger_operations ORDER BY closed_at, operation_id')
      .map((r) => this.toOp(r));
  }

  getOperation(network: string, operationId: string): StoredOperation | undefined {
    const r = this.db.get(
      'SELECT * FROM ledger_operations WHERE network = ? AND operation_id = ?',
      network,
      operationId,
    );
    return r ? this.toOp(r) : undefined;
  }

  // ---------- matches ----------
  private toMatch(r: Row): MatchRow {
    return {
      intentId: str(r.intent_id),
      network: strOrNull(r.network) as Network | null,
      operationId: strOrNull(r.operation_id),
      classification: str(r.classification) as MatchRow['classification'],
      reason: strOrNull(r.reason),
      hold: strOrNull(r.hold),
      proposal: num(r.proposal) === 1,
      policyVersion: str(r.policy_version),
      evidenceDigest: strOrNull(r.evidence_digest),
      operationIds: JSON.parse(str(r.operation_ids)) as string[],
      intentVersion: num(r.intent_version),
      providerVersion: r.provider_version === null ? null : num(r.provider_version),
      evaluatedAt: str(r.evaluated_at),
    };
  }

  getMatch(intentId: string): MatchRow | undefined {
    const r = this.db.get('SELECT * FROM matches WHERE intent_id = ?', intentId);
    return r ? this.toMatch(r) : undefined;
  }

  listMatches(): MatchRow[] {
    return this.db.all('SELECT * FROM matches ORDER BY intent_id').map((r) => this.toMatch(r));
  }

  /**
   * Persist verdicts. A sticky ambiguity hold is never cleared by a later, weaker reading; and if the
   * database refuses a second accepted intent for one operation, the verdict is downgraded to REVIEW.
   */
  saveVerdicts(verdicts: Verdict[], network: Network): void {
    this.db.transaction(() => {
      const now = this.now();
      for (const v0 of verdicts) {
        const intent = this.getIntent(v0.intentId);
        if (!intent) continue;
        let v = v0;
        const prev = this.getMatch(v.intentId);
        if (
          prev &&
          isStickyHold(prev.classification, prev.reason) &&
          !(v.classification === 'REVIEW' && isStickyHold(v.classification, v.reason))
        ) {
          this.audit('system', 'HOLD_RETAINED', v.intentId, {
            held: prev.reason,
            newReading: v.classification,
            newReason: v.reason,
          });
          continue;
        }
        if (v.proposal && !prev?.proposal && !this.hasEvent(v.intentId, 'FLAGGED'))
          this.audit('system', 'FLAGGED', v.intentId, {
            operationIds: v.operationIds,
            evidenceDigest: v.evidenceDigest,
          });
        const accepted = v.classification === 'MATCHED' || v.classification === 'ALREADY_PROCESSED';
        const opId = accepted ? (v.operationIds[0] ?? null) : null;
        const write = (x: Verdict, op: string | null) =>
          this.db.run(
            `INSERT INTO matches (intent_id, network, operation_id, classification, reason, hold, proposal, policy_version,
               evidence_digest, operation_ids, intent_version, provider_version, evaluated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(intent_id) DO UPDATE SET network=excluded.network, operation_id=excluded.operation_id,
               classification=excluded.classification, reason=excluded.reason, hold=excluded.hold, proposal=excluded.proposal,
               policy_version=excluded.policy_version, evidence_digest=excluded.evidence_digest,
               operation_ids=excluded.operation_ids, intent_version=excluded.intent_version,
               provider_version=excluded.provider_version, evaluated_at=excluded.evaluated_at`,
            x.intentId,
            op ? network : null,
            op,
            x.classification,
            x.reason,
            x.hold,
            x.proposal ? 1 : 0,
            x.policyVersion,
            x.evidenceDigest,
            JSON.stringify(x.operationIds),
            intent.version,
            intent.providerVersion,
            now,
          );
        try {
          this.db.raw.exec('SAVEPOINT m');
          write(v, opId);
          this.db.raw.exec('RELEASE m');
        } catch (e) {
          this.db.raw.exec('ROLLBACK TO m');
          this.db.raw.exec('RELEASE m');
          if (!isConstraint(e)) throw e;
          v = {
            ...v,
            classification: 'REVIEW',
            reason: 'AMBIGUOUS_MANY_TO_ONE',
            proposal: false,
            hold: null,
          };
          this.audit('system', 'DB_REFUSED_SECOND_ACCEPTED_INTENT', v.intentId, { operationId: opId });
          write(v, null);
        }
      }
    });
  }

  // ---------- recoveries ----------
  private toRecovery(r: Row): RecoveryRow {
    return {
      intentId: str(r.intent_id),
      network: str(r.network) as Network,
      operationId: str(r.operation_id),
      decisionVersion: num(r.decision_version),
      idempotencyKey: str(r.idempotency_key),
      state: str(r.state) as RecoveryState,
      proposalPayload: str(r.proposal_payload),
      senderAccount: str(r.sender_account),
      approvalActor: strOrNull(r.approval_actor),
      approvedAt: strOrNull(r.approved_at),
      immutablePayload: strOrNull(r.immutable_payload),
      signedEnvelopeXdr: strOrNull(r.signed_envelope_xdr),
      signedEnvelopeHash: strOrNull(r.signed_envelope_hash),
      outboundTxHash: strOrNull(r.outbound_tx_hash),
      validUntil: strOrNull(r.valid_until),
      claimedBy: strOrNull(r.claimed_by),
      leaseExpiresAt: strOrNull(r.lease_expires_at),
      fence: num(r.fence),
      providerClaimedAt: strOrNull(r.provider_claimed_at),
      providerCompletedAt: strOrNull(r.provider_completed_at),
      providerAckAttestation: strOrNull(r.provider_ack_attestation),
      providerClaimReleasedAt: strOrNull(r.provider_claim_released_at),
      providerClaimRelease: strOrNull(r.provider_claim_release),
      ownerEpoch: num(r.owner_epoch),
      takeoverClaimKey: strOrNull(r.takeover_claim_key),
      attempts: num(r.attempts),
      lastError: strOrNull(r.last_error),
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    };
  }

  /**
   * Record a provider claim release once (release finding D1). Compare-and-set on a closed (REVOKED) recovery that
   * held a claim and has no release yet; the database triggers enforce the same rules.
   */
  recordClaimRelease(
    intentId: string,
    actor: string,
    detail: { mode: 'provider' | 'manual'; note: string; providerVersion?: number },
  ): boolean {
    const at = this.now();
    const r = this.db.run(
      `UPDATE recoveries SET provider_claim_released_at=?, provider_claim_release=?, updated_at=?
       WHERE intent_id=? AND state='REVOKED' AND provider_claimed_at IS NOT NULL AND provider_claim_released_at IS NULL`,
      at,
      JSON.stringify({ ...detail, actor }),
      at,
      intentId,
    );
    if (r.changes !== 1) return false;
    this.audit(actor, 'PROVIDER_CLAIM_RELEASED', intentId, detail);
    return true;
  }

  /** The current deployment epoch: 0 for a database that was never restored, n after the n-th restore (finding E). */
  deploymentEpoch(): number {
    const r = this.db.get('SELECT COALESCE(MAX(epoch), 0) AS e FROM deployment_epochs') as { e: unknown };
    return num(r.e);
  }

  /**
   * Take over a recovery inherited from an earlier deployment epoch (release finding E): only an unsigned REVIEW case
   * that never held a provider claim; it moves to the current epoch with a fresh claim key, so the provider refuses one
   * of the original and the restored deployment. Returns false if anything changed meanwhile.
   */
  takeOverInherited(intentId: string, actor: string, claimKey: string): boolean {
    const epoch = this.deploymentEpoch();
    const r = this.db.run(
      `UPDATE recoveries SET owner_epoch=?, takeover_claim_key=?, updated_at=?
       WHERE intent_id=? AND owner_epoch < ? AND state='REVIEW' AND signed_envelope_xdr IS NULL
         AND provider_claimed_at IS NULL`,
      epoch,
      claimKey,
      this.now(),
      intentId,
      epoch,
    );
    if (r.changes !== 1) return false;
    this.audit(actor, 'DEPLOYMENT_TAKEOVER', intentId, { epoch });
    return true;
  }

  getRecovery(intentId: string): RecoveryRow | undefined {
    const r = this.db.get('SELECT * FROM recoveries WHERE intent_id = ?', intentId);
    return r ? this.toRecovery(r) : undefined;
  }

  listRecoveries(): RecoveryRow[] {
    return this.db
      .all('SELECT * FROM recoveries ORDER BY created_at, intent_id')
      .map((r) => this.toRecovery(r));
  }

  /**
   * The key this recovery claims the provider intent with. Approvals since 2026-12-21 carry a random claim key in the
   * immutable approval, so a second Shortpaid deployment with its own database claims with a different key and the
   * provider's compare-and-set excludes it (post-takeover R9). Older approvals claimed with the recovery key.
   */
  static claimKeyOf(
    rec: Pick<RecoveryRow, 'immutablePayload' | 'idempotencyKey'> & { takeoverClaimKey?: string | null },
  ): string {
    // a recovery taken over after a restore claims under its own key, never the original deployment's (finding E)
    if (rec.takeoverClaimKey && /^[0-9a-f]{64}$/.test(rec.takeoverClaimKey)) return rec.takeoverClaimKey;
    if (rec.immutablePayload) {
      const k = (JSON.parse(rec.immutablePayload) as { claimKey?: unknown }).claimKey;
      if (typeof k === 'string' && /^[0-9a-f]{64}$/.test(k)) return k;
    }
    return rec.idempotencyKey;
  }

  /** Deterministic idempotency key for one obligation: identical on every retry, unique per incoming operation. */
  static idempotencyKey(network: string, operationId: string, intentId: string): string {
    return sha256Hex(canonicalJson({ v: 'shortpaid-recovery-1', network, operationId, intentId }));
  }

  /** Create (or return) the single proposal for an intent. Needs a current MATCHED verdict with proposal=true. */
  propose(
    intentId: string,
    senderAccount: string,
    proposalPayload: unknown,
  ): { created: boolean; recovery: RecoveryRow } {
    return this.db.transaction(() => {
      const intent = this.getIntent(intentId);
      const match = this.getMatch(intentId);
      if (!intent || !match) throw new Error('unknown intent or no evaluation');
      const existing = this.getRecovery(intentId);
      if (existing) return { created: false, recovery: existing };
      if (
        match.classification !== 'MATCHED' ||
        !match.proposal ||
        match.operationId === null ||
        match.network === null
      )
        throw new Error(
          `no proposal: ${match.classification}${match.reason ? '/' + match.reason : ''}${match.hold ? '/' + match.hold : ''}`,
        );
      if (match.intentVersion !== intent.version) throw new Error('evaluation is stale; rescan first');
      const now = this.now();
      this.db.run(
        `INSERT INTO recoveries (intent_id, network, operation_id, decision_version, idempotency_key, state,
           proposal_payload, sender_account, created_at, updated_at)
         VALUES (?,?,?,?,?,'PROPOSED',?,?,?,?)`,
        intentId,
        match.network,
        match.operationId,
        BigInt(intent.version),
        Store.idempotencyKey(match.network, match.operationId, intentId),
        canonicalJson(proposalPayload),
        senderAccount,
        now,
        now,
      );
      this.audit('system', 'PROPOSED', intentId, {
        operationId: match.operationId,
        decisionVersion: intent.version,
      });
      return { created: true, recovery: this.getRecovery(intentId) as RecoveryRow };
    });
  }

  /**
   * One-time approval. Compare-and-set PROPOSED -> AUTHORIZED; the loser of a race, a stale approval and a busy
   * sender are denied and audited. The immutable payload is written exactly once (trigger-enforced).
   */
  authorize(args: {
    intentId: string;
    actor: string;
    expectedDecisionVersion: number;
    immutablePayload: unknown;
  }): { ok: true; recovery: RecoveryRow } | { ok: false; denial: Denial } {
    const deny = (denial: Denial, extra: Record<string, unknown> = {}) => {
      this.audit(args.actor, 'APPROVAL_DENIED', args.intentId, { denial, ...extra });
      return { ok: false as const, denial };
    };
    try {
      return this.db.transaction(() => {
        const intent = this.getIntent(args.intentId);
        const rec = this.getRecovery(args.intentId);
        if (!intent || !rec) return deny('NO_PROPOSAL');
        if (rec.state !== 'PROPOSED')
          return deny(
            rec.state === 'FINAL_CONFIRMED'
              ? 'ALREADY_RECOVERED'
              : rec.state === 'AUTHORIZED' || rec.state === 'SUBMISSION_PENDING'
                ? 'CONCURRENT_APPROVAL'
                : 'NOT_PROPOSED',
            { state: rec.state },
          );
        if (rec.decisionVersion !== args.expectedDecisionVersion || intent.version !== rec.decisionVersion)
          return deny('STALE_APPROVAL', {
            decisionVersion: rec.decisionVersion,
            intentVersion: intent.version,
            expected: args.expectedDecisionVersion,
          });
        const now = this.now();
        const r = this.db.run(
          `UPDATE recoveries SET state='AUTHORIZED', approval_actor=?, approved_at=?, immutable_payload=?, updated_at=?
           WHERE intent_id=? AND state='PROPOSED' AND decision_version=?`,
          args.actor,
          now,
          canonicalJson(args.immutablePayload),
          now,
          args.intentId,
          BigInt(args.expectedDecisionVersion),
        );
        if (r.changes !== 1) return deny('CONCURRENT_APPROVAL');
        this.audit(args.actor, 'APPROVED', args.intentId, { decisionVersion: args.expectedDecisionVersion });
        return { ok: true as const, recovery: this.getRecovery(args.intentId) as RecoveryRow };
      });
    } catch (e) {
      if (isConstraint(e)) return deny('SENDER_BUSY');
      throw e;
    }
  }

  /** Revoke a proposal/approval that has no envelope yet (operator or stale evidence). */
  revoke(intentId: string, actor: string, reason: string): boolean {
    return this.db.transaction(() => {
      const r = this.db.run(
        "UPDATE recoveries SET state='REVOKED', last_error=?, updated_at=? WHERE intent_id=? AND state IN ('PROPOSED','AUTHORIZED')",
        reason,
        this.now(),
        intentId,
      );
      if (r.changes === 1) this.audit(actor, 'REVOKED', intentId, { reason });
      return r.changes === 1;
    });
  }

  /** Lease-based execution claim with a fencing token. Returns the fence, or null if someone else holds a live lease. */
  claimExecution(intentId: string, worker: string, leaseMs: number): number | null {
    return this.db.transaction(() => {
      const now = this.now();
      const until = new Date(Date.parse(now) + leaseMs).toISOString();
      const r = this.db.run(
        `UPDATE recoveries SET claimed_by=?, lease_expires_at=?, fence=fence+1, updated_at=?
         WHERE intent_id=?
           AND (state IN ('AUTHORIZED','SUBMISSION_PENDING','UNKNOWN_OUTCOME','RECONCILE')
                OR (state = 'REVIEW' AND outbound_tx_hash IS NOT NULL))
           AND (claimed_by IS NULL OR lease_expires_at < ?)`,
        worker,
        until,
        now,
        intentId,
        now,
      );
      if (r.changes !== 1) return null;
      return (this.getRecovery(intentId) as RecoveryRow).fence;
    });
  }

  /**
   * Durably record the provider's acknowledgement of a ledger-confirmed recovery (takeover H2). A narrow
   * compare-and-set, separate from the execution lease: it can only set the acknowledgement time, only once, and
   * only on FINAL_CONFIRMED, so it cannot be used to move money or change any other field. Returns true if this
   * call recorded it, false if it was already recorded (or the recovery is not confirmed).
   */
  recordProviderAcknowledgement(intentId: string, attestationJson: string | null = null): boolean {
    const r = this.db.run(
      `UPDATE recoveries SET provider_completed_at=?, provider_ack_attestation=?, last_error=NULL, updated_at=?
       WHERE intent_id=? AND state='FINAL_CONFIRMED' AND provider_completed_at IS NULL`,
      this.now(),
      attestationJson,
      this.now(),
      intentId,
    );
    return r.changes === 1;
  }

  /**
   * Renew an approval that ended after the provider claim and before anything was signed (REVIEW -> AUTHORIZED). The
   * approved payout is unchanged; the renewal row records who extended the window, until when, and the evidence
   * re-checked. The database refuses it if an envelope was ever signed, and the live-recovery-per-sender index still
   * applies. Returns null when the recovery is no longer in that state (a concurrent change).
   */
  renewApproval(intentId: string, actor: string, notAfter: string, evidence: unknown): RecoveryRow | null {
    return this.db.transaction(() => {
      const r = this.db.run(
        // the renewal has just confirmed the provider claim under this recovery's key: record it (a takeover after a
        // restore claims for the first time here)
        `UPDATE recoveries SET state='AUTHORIZED', last_error=NULL, updated_at=?,
           provider_claimed_at=COALESCE(provider_claimed_at, ?)
         WHERE intent_id=? AND state='REVIEW' AND signed_envelope_xdr IS NULL AND immutable_payload IS NOT NULL`,
        this.now(),
        this.now(),
        intentId,
      );
      if (r.changes !== 1) return null;
      this.db.run(
        'INSERT INTO approval_renewals (intent_id, actor, renewed_at, not_after, evidence) VALUES (?, ?, ?, ?, ?)',
        intentId,
        actor,
        this.now(),
        notAfter,
        canonicalJson(evidence),
      );
      this.audit(actor, 'APPROVAL_RENEWED', intentId, { notAfter, evidence });
      return this.getRecovery(intentId) ?? null;
    });
  }

  /** The latest renewal of an approval's validity window, if any. */
  latestApprovalRenewal(intentId: string): { actor: string; renewedAt: string; notAfter: string } | null {
    const r = this.db.get(
      'SELECT actor, renewed_at, not_after FROM approval_renewals WHERE intent_id = ? ORDER BY id DESC LIMIT 1',
      intentId,
    );
    return r
      ? { actor: String(r.actor), renewedAt: String(r.renewed_at), notAfter: String(r.not_after) }
      : null;
  }

  recordAcknowledgementAttempt(
    intentId: string,
    actor: string,
    outcome: AckOutcome,
    code: string,
    detail: string | null = null,
  ): void {
    this.db.run(
      'INSERT INTO acknowledgement_attempts (intent_id, at, actor, outcome, code, detail) VALUES (?, ?, ?, ?, ?, ?)',
      intentId,
      this.now(),
      actor,
      outcome,
      code,
      detail,
    );
  }

  /**
   * Where the provider acknowledgement of a confirmed payout stands, from the append-only attempt log. Dead-lettered:
   * the last attempt was a conflict or an invalid statement, or retryable failures reached the limit. Automatic retries
   * back off exponentially (30 s doubling, at most 1 h) after each retryable failure.
   */
  acknowledgementStatus(intentId: string): AckStatus {
    const rows = this.db.all(
      'SELECT at, actor, outcome, code, detail FROM acknowledgement_attempts WHERE intent_id = ? ORDER BY id',
      intentId,
    );
    const attempts = rows.map((r) => ({
      at: String(r.at),
      actor: String(r.actor),
      outcome: String(r.outcome) as AckOutcome,
      code: String(r.code),
      detail: r.detail === null ? null : String(r.detail),
    }));
    const last = attempts.at(-1) ?? null;
    let retryable = 0;
    for (let i = attempts.length - 1; i >= 0 && attempts[i]!.outcome === 'retryable'; i--) retryable++;
    const deadLetter =
      last !== null &&
      last.outcome !== 'accepted' &&
      (last.outcome === 'conflict' || last.outcome === 'invalid' || retryable >= ACK_RETRY_LIMIT);
    const nextAttemptAt =
      last && last.outcome === 'retryable' && !deadLetter
        ? new Date(Date.parse(last.at) + Math.min(30_000 * 2 ** (retryable - 1), 3_600_000)).toISOString()
        : null;
    return { attempts: attempts.length, last, deadLetter, nextAttemptAt, history: attempts };
  }

  /**
   * Extend the execution lease (release finding D2). Compare-and-set on the fence AND the holder: every other worker
   * must claim first, which bumps the fence, so an unchanged fence proves nobody else has acted since this worker's
   * claim, even if the lease ran out meanwhile. Returns false when ownership is lost.
   */
  renewExecution(intentId: string, worker: string, fence: number, leaseMs: number): boolean {
    const until = new Date(Date.parse(this.now()) + leaseMs).toISOString();
    return (
      this.db.run(
        'UPDATE recoveries SET lease_expires_at=? WHERE intent_id=? AND fence=? AND claimed_by=?',
        until,
        intentId,
        BigInt(fence),
        worker,
      ).changes === 1
    );
  }

  releaseExecution(intentId: string, fence: number): void {
    this.db.run(
      'UPDATE recoveries SET claimed_by=NULL, lease_expires_at=NULL WHERE intent_id=? AND fence=?',
      intentId,
      BigInt(fence),
    );
  }

  private fenced(intentId: string, fence: number): RecoveryRow {
    const rec = this.getRecovery(intentId);
    if (!rec || rec.fence !== fence)
      throw new StaleWorkerError(`stale worker for ${intentId} (fence ${fence})`);
    return rec;
  }

  /** Write a state change (and optional columns) only if the caller still owns the fence and the expected state. */
  transition(
    intentId: string,
    fence: number,
    from: RecoveryState | RecoveryState[],
    to: RecoveryState,
    patch: Partial<{
      providerClaimedAt: string;
      providerCompletedAt: string;
      lastError: string | null;
      signedEnvelopeXdr: string;
      signedEnvelopeHash: string;
      outboundTxHash: string;
      validUntil: string;
    }> = {},
  ): RecoveryRow {
    return this.db.transaction(() => {
      this.fenced(intentId, fence);
      const froms = Array.isArray(from) ? from : [from];
      const sets: string[] = ['state=?', 'updated_at=?'];
      const params: (string | bigint | null)[] = [to, this.now()];
      const col: Record<string, string> = {
        providerClaimedAt: 'provider_claimed_at',
        providerCompletedAt: 'provider_completed_at',
        lastError: 'last_error',
        signedEnvelopeXdr: 'signed_envelope_xdr',
        signedEnvelopeHash: 'signed_envelope_hash',
        outboundTxHash: 'outbound_tx_hash',
        validUntil: 'valid_until',
      };
      for (const [k, v] of Object.entries(patch)) {
        sets.push(`${col[k] as string}=?`);
        params.push(v as string | null);
      }
      const r = this.db.run(
        `UPDATE recoveries SET ${sets.join(', ')} WHERE intent_id=? AND fence=? AND state IN (${froms.map(() => '?').join(',')})`,
        ...params,
        intentId,
        BigInt(fence),
        ...froms,
      );
      if (r.changes !== 1)
        throw new StaleWorkerError(`transition ${froms.join('|')} -> ${to} lost for ${intentId}`);
      return this.getRecovery(intentId) as RecoveryRow;
    });
  }

  /** Update a non-state column set under the fence (provider claim/complete markers, errors, attempts). */
  note(
    intentId: string,
    fence: number,
    patch: Partial<{ providerClaimedAt: string; providerCompletedAt: string; lastError: string | null }>,
    attempt = false,
  ): void {
    this.db.transaction(() => {
      this.fenced(intentId, fence);
      const sets: string[] = ['updated_at=?'];
      const params: (string | null)[] = [this.now()];
      if (patch.providerClaimedAt !== undefined) {
        sets.push('provider_claimed_at=?');
        params.push(patch.providerClaimedAt);
      }
      if (patch.providerCompletedAt !== undefined) {
        sets.push('provider_completed_at=?');
        params.push(patch.providerCompletedAt);
      }
      if (patch.lastError !== undefined) {
        sets.push('last_error=?');
        params.push(patch.lastError);
      }
      if (attempt) sets.push('attempts=attempts+1');
      this.db.run(
        `UPDATE recoveries SET ${sets.join(', ')} WHERE intent_id=? AND fence=?`,
        ...params,
        intentId,
        BigInt(fence),
      );
    });
  }
}
