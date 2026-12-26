import { randomBytes } from 'node:crypto';
import {
  canonicalJson,
  evaluate,
  formatStroops,
  matcherPolicy,
  memoIdentity,
  obligationKey,
  obligationMemo,
  policyDigest,
  recoveryEligibility,
  type Asset,
  type DetectionPolicy,
  type IntentRecord,
  type LedgerStatus,
  type Memo,
  type Verdict,
} from '@shortpaid/core';
import { canRelease, canResolve, type ObservationPort, type ResolutionPort } from '@shortpaid/provider';
import type { HorizonClient } from '@shortpaid/stellar';
import {
  HorizonError,
  buildPayout,
  creditTo,
  fetchLedgerHealth,
  fetchPaymentsPage,
  historyOrigin,
  type HistoryOrigin,
  inspectEnvelope,
  loadSequence,
  lookupTransaction,
  publicKeyOf,
  submitEnvelope,
  type TxLookup,
} from '@shortpaid/stellar';
import {
  Store,
  StaleWorkerError,
  type Denial,
  type MatchRow,
  type RecoveryRow,
  type StoredIntent,
} from '@shortpaid/store';
import {
  DOMAINS,
  RECEIPT_SCHEMA,
  REPORT_SCHEMA,
  buildExceptionReport,
  digestOf,
  finalizeReceipt,
  signReceipt,
  verifyAttestation,
  type Attestation,
  type Disposition,
  type ExceptionReport,
  type ProviderAcknowledgementStatement,
  type Receipt,
  type SignedReceipt,
} from '@shortpaid/receipts';
import { fixturePolicy, type RunnerConfig } from './config.ts';

/** The least approval time left at signing; less than this and nothing is signed (release finding A). */
export const MIN_SIGNING_WINDOW_MS = 30_000;

export type CrashPoint =
  | 'afterProviderClaim'
  | 'afterEnvelopeStored'
  | 'beforeSubmit'
  | 'afterSubmitBeforeRecord'
  | 'afterConfirmedBeforeProviderComplete';

export interface ReconcilerDeps {
  store: Store;
  horizon: HorizonClient;
  /** an observation-only port runs Observe/Review; Resolve needs a port that implements resolution */
  provider: ObservationPort;
  config: RunnerConfig;
  /** test hook: called at named points; throwing simulates process death */
  crash?: (point: CrashPoint) => void;
  worker?: string;
  /** bounded: maximum pages read per scan */
  maxPagesPerScan?: number;
  pageSize?: number;
  /** a ledger whose last close is older than this is treated as unavailable */
  staleLedgerMs?: number;
  /** maximum resubmissions of the SAME envelope */
  maxSubmitAttempts?: number;
  /** how long an approval may wait before its provider claim; afterwards it is revoked unused (default 15 min) */
  approvalTtlMs?: number;
  /** execution lease length (default 60 s) and heartbeat period (default a third of it; 0 disables, tests only) */
  leaseMs?: number;
  heartbeatMs?: number;
}

export interface ScanSummary {
  ledger: LedgerStatus;
  ledgerDetail: string;
  providerOk: boolean;
  pages: number;
  inserted: number;
  verdicts: Verdict[];
}

/** ledgers a Horizon replica may lag behind the last ledger we saw before the read is refused */
export const LEDGER_LAG_TOLERANCE = 3;

export type ApproveResult =
  | { ok: true; recovery: RecoveryRow }
  | {
      ok: false;
      denial:
        | Denial
        | 'EVIDENCE_NOT_FRESH'
        | 'NOT_PROPOSABLE'
        | 'POLICY_REFUSED'
        | 'EVIDENCE_CHANGED'
        | 'MODE_FORBIDS';
      detail?: string;
    };

export type ExecuteOutcome =
  | { status: 'CONFIRMED'; txHash: string; providerCompleted: boolean }
  | { status: 'RETRY_LATER'; detail: string }
  | { status: 'BUSY' }
  | { status: 'STALE_WORKER' }
  | { status: 'REFUSED'; detail: string }
  | { status: 'REVIEW'; detail: string }
  | { status: 'NOT_AUTHORIZED'; state: string };

export const checkpointName = (account: string): string => `payments:${account}`;

/** A payment of the same amount that already reached the customer: why Shortpaid stopped, and the evidence. */
export interface EarlierPayment {
  txHash: string;
  operationId: string;
  from: string;
  amountStroops: string;
  ledger: number | null;
  closedAt: string;
  /** when Shortpaid found it, and before which step */
  foundAt: string;
  stage: 'before-proposal' | 'before-claim' | 'before-first-submit' | 'before-renewal';
}

/** Refused to propose: the customer has already received this amount since their own payment. */
export class AlreadyPaidError extends Error {
  readonly payment: EarlierPayment;
  constructor(payment: EarlierPayment) {
    super(alreadyPaidText(payment));
    this.name = 'AlreadyPaidError';
    this.payment = payment;
  }
}

const alreadyPaidText = (p: EarlierPayment): string =>
  `CUSTOMER_ALREADY_PAID: transaction ${p.txHash} already sent the customer ${formatStroops(BigInt(p.amountStroops))} XLM ` +
  `at ${p.closedAt}, after their own payment; a person must check it before anything else is paid`;

/** A stored history origin, or null when it is missing or not a well-formed record (then the origin is unknown). */
export function parseOrigin(raw: string | null): HistoryOrigin | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as { kind?: unknown; at?: unknown };
    if (o.kind === 'creation' || o.kind === 'boundary')
      return typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at))
        ? ({ kind: o.kind, at: o.at } as HistoryOrigin)
        : null;
    return null;
  } catch {
    return null;
  }
}

/**
 * A paging cursor must move forward. Horizon paging tokens are decimal integers; a token equal to or below the previous
 * one (an inconsistent replica, a reset) would re-read or skip history, so it is treated as not advancing.
 */
export function cursorAdvances(prev: string | null, next: string | null | undefined): boolean {
  if (!next || next === prev) return false;
  if (prev && /^\d+$/.test(prev) && /^\d+$/.test(next)) return BigInt(next) > BigInt(prev);
  return true;
}

/**
 * What this runner may do (takeover §7). Observe: read the provider and the ledger, classify, report; holds no signing
 * key. Review: also records reviewable proposals; still no signing key and no provider writes. Resolve: an authorized
 * operator may approve one recovery, which claims at the provider and signs one payout.
 */
export type RunnerMode = 'observe' | 'review' | 'resolve';

export class ModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModeError';
  }
}

export class Reconciler {
  readonly store: Store;
  readonly horizon: HorizonClient;
  readonly provider: ObservationPort;
  readonly mode: RunnerMode;
  readonly config: RunnerConfig;
  private crash: (p: CrashPoint) => void;
  private worker: string;
  private maxPages: number;
  private pageSize: number;
  private staleLedgerMs: number;
  private maxSubmitAttempts: number;
  readonly policy: DetectionPolicy;
  private approvalTtlMs: number;
  private leaseMs: number;
  private heartbeatMs: number;

  constructor(d: ReconcilerDeps) {
    this.store = d.store;
    this.horizon = d.horizon;
    this.provider = d.provider;
    this.config = d.config;
    this.crash = d.crash ?? (() => undefined);
    this.worker = d.worker ?? `runner-${process.pid}`;
    this.maxPages = d.maxPagesPerScan ?? 50;
    this.pageSize = d.pageSize ?? 50;
    this.staleLedgerMs = d.staleLedgerMs ?? 180_000;
    this.maxSubmitAttempts = d.maxSubmitAttempts ?? 5;
    this.policy = d.config.policy ?? fixturePolicy(d.config.graceMs);
    this.approvalTtlMs = d.approvalTtlMs ?? 15 * 60_000;
    this.leaseMs = d.leaseMs ?? 60_000;
    this.heartbeatMs = d.heartbeatMs ?? Math.floor(this.leaseMs / 3);
    const resolvable = canResolve(d.provider);
    this.mode = d.config.mode ?? (d.config.payoutSecret && resolvable ? 'resolve' : 'review');
    if (this.mode === 'resolve') {
      if (!resolvable)
        throw new ModeError(
          `mode resolve needs a provider with resolution capabilities; ${d.provider.scope} offers ${d.provider.capabilities.join(', ') || 'none'}`,
        );
      if (!d.config.payoutSecret) throw new ModeError('mode resolve needs the payout signing key');
    } else if (d.config.payoutSecret) {
      // a signing key must not sit in a process that is not allowed to use it
      throw new ModeError(`mode ${this.mode} must not be given a payout signing key`);
    }
  }

  /** The resolution port, only in Resolve mode. Every financial effect goes through here. */
  private resolver(): ResolutionPort {
    if (this.mode !== 'resolve' || !canResolve(this.provider))
      throw new ModeError(`refused: this runner is in ${this.mode} mode and cannot act at the provider`);
    return this.provider;
  }

  /** null if the configured policy may support a recovery for this provider; otherwise the refusal (takeover H7). */
  policyRefusal(): string | null {
    return recoveryEligibility(this.policy, {
      providerScope: this.provider.scope,
      network: this.config.network,
    });
  }

  /**
   * Why this runner cannot record proposals at all, or null if it can. A matcher verdict's `proposal` says the
   * evidence would support one; this says whether this runner (its mode, its provider's policy) may act on that.
   */
  proposalBlocker(): string | null {
    if (this.mode === 'observe') return 'MODE_OBSERVE';
    return this.policyRefusal();
  }

  // ------------------------------------------------------------------ scan

  /**
   * Refresh provider records. Returns the instant the refresh started, or null if the provider could not be read
   * (never inferred as healthy). A successful listing only refreshes the records it returned: any stored intent it
   * omitted is re-read individually, and one that still cannot be read is left un-refreshed, so it is evaluated as
   * PROVIDER_UNAVAILABLE rather than on its old snapshot (takeover H3).
   */
  async refreshProvider(): Promise<string | null> {
    const startedAt = this.store.now();
    try {
      const snaps = await this.provider.listIntents();
      const seen = new Set<string>();
      for (const s of snaps) {
        this.store.upsertIntentSnapshot(s);
        seen.add(s.intent.id);
      }
      const omitted = this.store.listIntents().filter((i) => !seen.has(i.id));
      for (const i of omitted) {
        try {
          const one = await this.provider.getIntent(i.id);
          if (one) this.store.upsertIntentSnapshot(one);
          else this.store.audit('system', 'PROVIDER_RECORD_MISSING', i.id, {});
        } catch (e) {
          this.store.audit('system', 'PROVIDER_RECORD_UNREADABLE', i.id, { error: (e as Error).message });
        }
      }
      if (omitted.length > 0)
        this.store.audit('system', 'PROVIDER_LISTING_INCOMPLETE', null, { omitted: omitted.length });
      this.store.setCheckpoint(`provider-refresh:${this.provider.scope}`, startedAt);
      return startedAt;
    } catch (e) {
      this.store.audit('system', 'PROVIDER_UNAVAILABLE', null, { error: (e as Error).message });
      return null;
    }
  }

  /** Read the receiving account's payment feed from the stored cursor, committing page by page. */
  async scanLedger(): Promise<{ status: LedgerStatus; detail: string; pages: number; inserted: number }> {
    const { store, horizon, config } = this;
    const name = checkpointName(config.receivingAccount);
    let pages = 0;
    let inserted = 0;
    try {
      const health = await fetchLedgerHealth(horizon);
      if (health.networkPassphrase !== config.passphrase) {
        store.audit('system', 'NETWORK_PASSPHRASE_MISMATCH', null, { got: health.networkPassphrase });
        throw new Error('Horizon reports a different network passphrase: refusing to read evidence');
      }
      const prev = store.getCheckpoint(`latest-ledger:${config.network}`);
      // A load-balanced Horizon can answer from a replica a ledger or two behind (observed on real testnet in Batch F:
      // 6320831 -> 6320830). A small lag only ever hides newer operations, so it is tolerated; a larger regression
      // (reset, wrong network, rolled-back node) is refused as before.
      if (prev !== null && health.latestLedger < Number(prev) - LEDGER_LAG_TOLERANCE) {
        store.audit('system', 'LEDGER_REGRESSION', null, { previous: prev, now: health.latestLedger });
        return {
          status: 'cursor_reset',
          detail: `latest ledger ${health.latestLedger} < checkpoint ${prev}`,
          pages,
          inserted,
        };
      }
      const closed = Date.parse(health.closedAt);
      if (
        this.staleLedgerMs > 0 &&
        !Number.isNaN(closed) &&
        Date.parse(store.now()) - closed > this.staleLedgerMs
      )
        return {
          status: 'timeout',
          detail: `latest ledger closed ${health.closedAt}: stale`,
          pages,
          inserted,
        };

      // where the receiving account's available history starts (post-takeover §6): recorded once; a pruned history
      // only reaches its boundary, and matches for intents older than that are not trusted
      if (store.getCheckpoint(`history-origin:${name}`) === null) {
        const first = await fetchPaymentsPage(horizon, config.receivingAccount, config.network, null, 1);
        const origin = historyOrigin(config.receivingAccount, first.raw[0]);
        if (origin.kind !== 'empty') {
          store.setCheckpoint(`history-origin:${name}`, JSON.stringify(origin));
          store.audit('system', 'LEDGER_HISTORY_ORIGIN', null, origin);
        }
      }
      let cursor = store.getCheckpoint(name);
      const startCursor = cursor;
      let reachedEnd = false;
      for (; pages < this.maxPages;) {
        const page = await fetchPaymentsPage(
          horizon,
          config.receivingAccount,
          config.network,
          cursor,
          this.pageSize,
        );
        pages++;
        if (page.notFound) {
          // release finding C: not the end of the feed. The account may not exist, or its history is unavailable,
          // pruned or reset; coverage stays incomplete and nothing read here supports a proposal.
          store.audit('system', 'LEDGER_HISTORY_UNAVAILABLE', null, {
            account: config.receivingAccount,
            pages,
            cursor,
          });
          store.recordCoverage({
            scope: name,
            network: config.network,
            fromCursor: startCursor,
            toCursor: cursor,
            complete: false,
            latestLedger: health.latestLedger,
            pages,
          });
          return {
            status: 'timeout',
            detail: 'Horizon has no payment history for the receiving account (404): coverage incomplete',
            pages,
            inserted,
          };
        }
        if (page.rawCount >= this.pageSize && !cursorAdvances(cursor, page.nextCursor)) {
          // a full page that does not move the cursor would make us re-read the same window forever
          store.audit('system', 'LEDGER_CURSOR_STUCK', null, { cursor });
          return {
            status: 'cursor_reset',
            detail: 'a full page did not advance the cursor',
            pages,
            inserted,
          };
        }
        const r = store.commitScanPage(
          name,
          page.nextCursor || cursor || '0',
          page.items.map((i) => ({ op: i.op, ledger: i.ledger, rawEvidenceHash: i.rawEvidenceHash })),
        );
        inserted += r.inserted;
        cursor = page.nextCursor || cursor;
        this.crashAfterPage?.(pages);
        if (page.rawCount < this.pageSize) {
          reachedEnd = true;
          break;
        }
      }
      // high-water mark: a lagging replica must never ratchet the reference downwards
      store.setCheckpoint(
        `latest-ledger:${config.network}`,
        String(Math.max(health.latestLedger, prev === null ? 0 : Number(prev))),
      );
      // coverage: only a scan that read the feed to its end (a short page) covers the account up to the observed tip.
      // Stopping at the page budget leaves an unread suffix that could hold a conflicting payment (takeover H1).
      store.recordCoverage({
        scope: name,
        network: config.network,
        fromCursor: startCursor,
        toCursor: cursor,
        complete: reachedEnd,
        latestLedger: health.latestLedger,
        pages,
      });
      if (!reachedEnd) {
        store.audit('system', 'LEDGER_COVERAGE_INCOMPLETE', null, { pages, cursor });
        return {
          status: 'partial',
          detail: `stopped after ${pages} page(s) with more of the feed unread`,
          pages,
          inserted,
        };
      }
      return { status: 'ok', detail: `latest ledger ${health.latestLedger}`, pages, inserted };
    } catch (e) {
      if (e instanceof HorizonError) {
        const badCursor = e.kind === 'http' && e.status === 400;
        store.audit('system', badCursor ? 'LEDGER_CURSOR_REJECTED' : 'LEDGER_UNAVAILABLE', null, {
          kind: e.kind,
          status: e.status ?? null,
        });
        return { status: badCursor ? 'cursor_reset' : 'timeout', detail: e.message, pages, inserted };
      }
      throw e;
    }
  }

  /** test hook: invoked after each committed page (e.g. to kill the process mid-scan) */
  crashAfterPage?: (page: number) => void;

  /** Evaluate every stored intent against stored operations and the freshly read provider state. */
  evaluateAll(ledger: LedgerStatus, providerRefreshedAt: string | null): Verdict[] {
    const intents = this.store.listIntents();
    const provider: Record<string, { state: string; version: number }> = {};
    // only records the provider confirmed during this refresh are current evidence (takeover H3)
    if (providerRefreshedAt !== null)
      for (const i of intents)
        if (i.providerObservedAt !== null && i.providerObservedAt >= providerRefreshedAt)
          provider[i.id] = { state: i.providerState, version: i.providerVersion };
    const verdicts = evaluate({
      intents,
      ops: this.store.listOperations(),
      provider,
      now: this.store.now(),
      ledger,
      policy: matcherPolicy(this.policy),
    }).map((v) => this.applyHistoryBoundary(v, intents));
    this.store.saveVerdicts(verdicts, this.config.network);
    return verdicts;
  }

  /**
   * The receiving account's history only reaches back to its origin. If that is a retention boundary (not the
   * account's creation), a payment for an intent created before the boundary, including a duplicate, may be unseen:
   * such a match supports no recovery (post-takeover §6). An unknown origin is treated the same way.
   */
  private applyHistoryBoundary(v: Verdict, intents: StoredIntent[]): Verdict {
    if (v.classification !== 'MATCHED') return v;
    const origin = parseOrigin(
      this.store.getCheckpoint(`history-origin:${checkpointName(this.config.receivingAccount)}`),
    );
    if (origin?.kind === 'creation') return v;
    const intent = intents.find((i) => i.id === v.intentId);
    if (origin?.kind === 'boundary' && intent && Date.parse(intent.createdAt) >= Date.parse(origin.at))
      return v;
    return {
      ...v,
      classification: 'INCONCLUSIVE',
      reason: 'LEDGER_HISTORY_BOUNDARY',
      proposal: false,
    };
  }

  async scan(): Promise<ScanSummary> {
    const refreshedAt = await this.refreshProvider();
    const providerOk = refreshedAt !== null;
    const l = await this.scanLedger();
    const verdicts = this.evaluateAll(l.status, refreshedAt);
    return {
      ledger: l.status,
      ledgerDetail: l.detail,
      providerOk,
      pages: l.pages,
      inserted: l.inserted,
      verdicts,
    };
  }

  // -------------------------------------------------------------- propose

  private proposalPayload(intent: StoredIntent, match: MatchRow) {
    const op = this.store.getOperation(match.network as string, match.operationId as string);
    return {
      kind: 'recovery-proposal',
      version: 1,
      intentId: intent.id,
      externalId: intent.externalId,
      network: intent.network,
      incoming: op
        ? {
            operationId: op.operationId,
            txHash: op.txHash,
            ledger: op.ledger,
            closedAt: op.closedAt,
            source: op.source,
          }
        : null,
      expected: {
        asset: intent.asset,
        amountStroops: intent.amountStroops,
        destination: intent.destination,
        memo: intent.memo,
        recipient: intent.recipient,
      },
      provider: { state: intent.providerState, version: intent.providerVersion },
      evidenceDigest: match.evidenceDigest,
      policyVersion: match.policyVersion,
      policy: this.policy,
      policyDigest: policyDigest(this.policy),
    };
  }

  /** Re-scan, then record the single reviewable proposal for an intent that is MATCHED and past the grace window. */
  async propose(intentId: string): Promise<{ created: boolean; recovery: RecoveryRow }> {
    if (this.mode === 'observe')
      throw new ModeError('refused: observe mode records no proposals (use review or resolve)');
    const summary = await this.scan();
    if (summary.ledger !== 'ok' || !summary.providerOk)
      throw new Error(
        `evidence not fresh (ledger ${summary.ledger}, provider ${summary.providerOk ? 'ok' : 'unavailable'})`,
      );
    const refusal = this.policyRefusal();
    if (refusal) throw new Error(`policy refuses recovery for this provider: ${refusal}`);
    const intent = this.store.getIntent(intentId);
    const match = this.store.getMatch(intentId);
    if (!intent || !match) throw new Error('unknown intent');
    const payout = this.payoutAccount();
    if (match.proposal && match.operationId && !this.store.getRecovery(intentId)) {
      const paid = await this.customerAlreadyPaid(
        intentId,
        {
          from: payout,
          to: intent.recipient,
          asset: intent.asset,
          amountStroops: intent.amountStroops,
          operationId: match.operationId,
        },
        null,
        'before-proposal',
      );
      if (paid.status === 'found') throw new AlreadyPaidError(paid.payment);
      if (paid.status === 'unknown')
        throw new Error(`cannot rule out that the customer was already paid (${paid.detail}); no proposal`);
    }
    return this.store.propose(intentId, payout, this.proposalPayload(intent, match));
  }

  /** The payout account (public key). Review mode names it without holding its key. */
  private payoutAccount(): string {
    if (this.config.payoutSecret) {
      const pub = publicKeyOf(this.config.payoutSecret);
      if (this.config.payoutAccount && this.config.payoutAccount !== pub)
        throw new ModeError('TEST_PAYOUT_ACCOUNT does not belong to TEST_PAYOUT_SECRET');
      return pub;
    }
    if (this.config.payoutAccount) return this.config.payoutAccount;
    throw new Error(
      'no payout account configured: set TEST_PAYOUT_ACCOUNT (review) or TEST_PAYOUT_SECRET (resolve) to propose',
    );
  }

  // -------------------------------------------------------------- approve

  /**
   * One-time approval by an authenticated operator. Fresh ledger and provider evidence is required, the evidence
   * digest must equal the proposal's, and the immutable payout is checked against policy before the CAS.
   */
  async approve(intentId: string, actor: string): Promise<ApproveResult> {
    const { store, config } = this;
    if (this.mode !== 'resolve') {
      store.audit(actor, 'APPROVAL_DENIED', intentId, { denial: 'MODE_FORBIDS', mode: this.mode });
      return { ok: false, denial: 'MODE_FORBIDS', detail: `this runner is in ${this.mode} mode` };
    }
    const rec0 = store.getRecovery(intentId);
    if (!rec0) return { ok: false, denial: 'NO_PROPOSAL' };
    if (rec0.state !== 'PROPOSED') {
      // let the store audit the denial for this actor
      return store.authorize({
        intentId,
        actor,
        expectedDecisionVersion: rec0.decisionVersion,
        immutablePayload: {},
      });
    }
    const summary = await this.scan();
    if (summary.ledger !== 'ok' || !summary.providerOk) {
      store.audit(actor, 'APPROVAL_DENIED', intentId, {
        denial: 'EVIDENCE_NOT_FRESH',
        ledger: summary.ledger,
        providerOk: summary.providerOk,
      });
      return { ok: false, denial: 'EVIDENCE_NOT_FRESH' };
    }
    const rec = store.getRecovery(intentId);
    const intent = store.getIntent(intentId);
    const match = store.getMatch(intentId);
    if (!rec || !intent || !match) return { ok: false, denial: 'NO_PROPOSAL' };
    if (rec.state !== 'PROPOSED') {
      // someone else got there first (concurrent approval) or the evidence moved and the proposal was revoked
      const denial =
        rec.state === 'FINAL_CONFIRMED'
          ? 'ALREADY_RECOVERED'
          : ['AUTHORIZED', 'SUBMISSION_PENDING'].includes(rec.state)
            ? 'CONCURRENT_APPROVAL'
            : 'STALE_APPROVAL';
      store.audit(actor, 'APPROVAL_DENIED', intentId, { denial, state: rec.state });
      return { ok: false, denial, detail: `recovery is now ${rec.state}` };
    }
    const proposal = JSON.parse(rec.proposalPayload) as {
      evidenceDigest: string | null;
      provider: { version: number };
    };
    if (
      match.classification !== 'MATCHED' ||
      !match.proposal ||
      match.evidenceDigest !== proposal.evidenceDigest
    ) {
      store.revoke(
        intentId,
        'system',
        `evidence changed before approval: ${match.classification}${match.reason ? '/' + match.reason : ''}`,
      );
      store.audit(actor, 'APPROVAL_DENIED', intentId, {
        denial: 'EVIDENCE_CHANGED',
        classification: match.classification,
        reason: match.reason,
      });
      return {
        ok: false,
        denial: 'EVIDENCE_CHANGED',
        detail: `${match.classification}${match.reason ? '/' + match.reason : ''}`,
      };
    }
    const policy = this.checkPolicy(intent);
    if (policy) {
      store.audit(actor, 'APPROVAL_DENIED', intentId, { denial: 'POLICY_REFUSED', policy });
      return { ok: false, denial: 'POLICY_REFUSED', detail: policy };
    }
    const from = this.payoutAccount();
    const payload = {
      kind: 'testnet-payout-proxy',
      version: 1,
      network: config.network,
      from,
      to: intent.recipient,
      asset: { type: 'native' },
      amountStroops: intent.amountStroops,
      // derived from the inbound operation alone, so the ledger guard finds it whatever the provider calls the intent
      memoText: obligationMemo(config.network, rec.operationId),
      intentId,
      operationId: rec.operationId,
      incomingTxHash: store.getOperation(rec.network, rec.operationId)?.txHash ?? null,
      idempotencyKey: rec.idempotencyKey,
      // random per approval: another deployment (own database) claims with a different key and the provider refuses it
      claimKey: randomBytes(32).toString('hex'),
      providerVersion: intent.providerVersion,
      evidenceDigest: proposal.evidenceDigest,
      approvedBy: actor,
      // bound at approval (takeover H4): the complete policy, the ledger coverage the decision rested on, and a
      // validity window after which an unused approval is revoked rather than executed on aging evidence
      policyDigest: policyDigest(this.policy),
      coverage: store.latestCoverage(checkpointName(config.receivingAccount)),
      notAfter: new Date(Date.parse(store.now()) + this.approvalTtlMs).toISOString(),
    };
    const res = store.authorize({
      intentId,
      actor,
      expectedDecisionVersion: rec.decisionVersion,
      immutablePayload: payload,
    });
    return res.ok ? { ok: true, recovery: res.recovery } : { ok: false, denial: res.denial };
  }

  /** Fail-closed testnet policy: recipient/asset/amount/network are what the provider intent says, and bounded. */
  private checkPolicy(intent: StoredIntent): string | null {
    if (this.config.network !== 'testnet' || intent.network !== 'testnet') return 'writes are testnet-only';
    const refusal = this.policyRefusal();
    if (refusal) return refusal;
    if (intent.asset.type !== 'native') return 'only native XLM payouts are supported';
    if (intent.amountStroops > this.config.payoutCapStroops)
      return `amount ${formatStroops(intent.amountStroops)} exceeds the testnet cap ${formatStroops(this.config.payoutCapStroops)}`;
    if (!/^G[A-Z2-7]{55}$/.test(intent.recipient)) return 'recipient is not a plain public key';
    return null;
  }

  // -------------------------------------------------------------- execute

  /**
   * Drive an approved recovery as far as it can safely go. Idempotent and resumable: every step re-reads persisted
   * state, the envelope is built once and only ever re-submitted unchanged, and an unknown outcome is settled by
   * looking up the stored transaction hash.
   */
  async execute(intentId: string): Promise<ExecuteOutcome> {
    const { store } = this;
    if (this.mode !== 'resolve')
      return { status: 'REFUSED', detail: `this runner is in ${this.mode} mode and cannot execute` };
    let rec = store.getRecovery(intentId);
    if (!rec) return { status: 'NOT_AUTHORIZED', state: 'NONE' };
    if (rec.state === 'FINAL_CONFIRMED') return this.completeAtProvider(rec, null);
    if (rec.state === 'REVIEW') return this.settleReview(rec);
    if (!['AUTHORIZED', 'SUBMISSION_PENDING', 'UNKNOWN_OUTCOME', 'RECONCILE'].includes(rec.state))
      return { status: 'NOT_AUTHORIZED', state: rec.state };

    const fence = store.claimExecution(intentId, this.worker, this.leaseMs);
    if (fence === null) return { status: 'BUSY' };
    // Release finding D2: keep the lease while this worker is alive and working (slow provider, slow submission,
    // slow confirmation). A worker that stops renewing (paused, killed) loses it after leaseMs; another worker may
    // then claim, which bumps the fence, and every later write or external step of this one is refused.
    const beat =
      this.heartbeatMs > 0
        ? setInterval(() => {
            try {
              store.renewExecution(intentId, this.worker, fence, this.leaseMs);
            } catch {
              /* the next holdLease() decides */
            }
          }, this.heartbeatMs)
        : null;
    beat?.unref();
    try {
      rec = store.getRecovery(intentId) as RecoveryRow;
      const payload = JSON.parse(rec.immutablePayload as string) as PayoutPayload;

      if (rec.state === 'AUTHORIZED') {
        const refused = await this.stepClaimAndBuild(rec, payload, fence);
        if (refused) return refused;
        rec = store.getRecovery(intentId) as RecoveryRow;
      }
      if (rec.state === 'UNKNOWN_OUTCOME') {
        rec = store.transition(intentId, fence, 'UNKNOWN_OUTCOME', 'RECONCILE');
      }
      if (rec.state === 'SUBMISSION_PENDING' || rec.state === 'RECONCILE') {
        const out = await this.stepSubmitAndSettle(rec, fence);
        if (out) return out;
        rec = store.getRecovery(intentId) as RecoveryRow;
      }
      if (rec.state === 'FINAL_CONFIRMED') return this.completeAtProvider(rec, fence);
      return { status: 'REVIEW', detail: `recovery is ${rec.state}` };
    } catch (e) {
      if (e instanceof StaleWorkerError) return { status: 'STALE_WORKER' };
      throw e;
    } finally {
      if (beat) clearInterval(beat);
      store.releaseExecution(intentId, fence);
    }
  }

  /**
   * Renew-or-stop, immediately before an external step (provider claim, signing, submission): the renewal succeeds
   * only if no other worker has claimed since this one did, and it gives this worker a fresh exclusive window for the
   * step. An in-flight request cannot be recalled if ownership is lost during it; what it can do is bounded: claims
   * are idempotent per key, and a submission is always of the single stored envelope.
   */
  private holdLease(intentId: string, fence: number): void {
    if (!this.store.renewExecution(intentId, this.worker, fence, this.leaseMs))
      throw new StaleWorkerError(`lost the execution lease for ${intentId} (fence ${fence})`);
  }

  /** AUTHORIZED -> (provider claim) -> envelope stored -> SUBMISSION_PENDING. Returns an outcome to stop early. */
  private async stepClaimAndBuild(
    rec: RecoveryRow,
    payload: PayoutPayload,
    fence: number,
  ): Promise<ExecuteOutcome | null> {
    const { store, config } = this;
    const intent = store.getIntent(rec.intentId) as StoredIntent;

    // Release finding E: an approval inherited from before a restore never starts a payout here. The original
    // deployment may still be running with the same approval and claim key; only an explicit takeover (an operator
    // confirms the original is stopped; the recovery gets a fresh claim key) can authorize it again.
    const epoch = store.deploymentEpoch();
    if (rec.ownerEpoch < epoch) {
      const why =
        `APPROVAL_EXPIRED: INHERITED_FROM_BACKUP: approved before this database was restored (epoch ${rec.ownerEpoch} < ${epoch}); ` +
        'nothing was signed or sent; renew with --original-stopped to take it over, or close the case';
      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVIEW', { lastError: why });
      store.audit('system', 'EXECUTION_REFUSED', rec.intentId, {
        reason: 'INHERITED_FROM_BACKUP',
        ownerEpoch: rec.ownerEpoch,
        epoch,
      });
      return { status: 'REVIEW', detail: why };
    }

    // the approved payout must still be exactly what the provider's intent says (no different recipient/asset/amount/network)
    const drift = this.payloadDrift(payload, intent, rec);
    if (drift) {
      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVOKED', { lastError: `DRIFT: ${drift}` });
      store.audit('system', 'EXECUTION_REFUSED', rec.intentId, { drift });
      return { status: 'REFUSED', detail: drift };
    }

    // a payout for this exact obligation already on the ledger (e.g. this database was lost or restored) ends it
    const prior = await this.priorPayoutOnLedger(payload, null);
    if (prior.status === 'unknown') {
      store.note(rec.intentId, fence, { lastError: `payout history unreadable: ${prior.detail}` });
      return {
        status: 'RETRY_LATER',
        detail: 'cannot rule out an earlier payout on the ledger; nothing was sent',
      };
    }
    if (prior.status === 'found') {
      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVOKED', {
        lastError: `PRIOR_PAYOUT_ON_LEDGER: ${prior.txHash}`,
      });
      store.audit('system', 'PRIOR_PAYOUT_ON_LEDGER', rec.intentId, { txHash: prior.txHash });
      return {
        status: 'REFUSED',
        detail: `this obligation was already paid on the ledger (${prior.txHash}); nothing was sent`,
      };
    }

    // The provider may have paid from its own account and only its record is behind: look at what the customer received.
    const paid = await this.customerAlreadyPaid(rec.intentId, payload, null, 'before-claim');
    if (paid.status === 'unknown') {
      store.note(rec.intentId, fence, { lastError: `customer history unreadable: ${paid.detail}` });
      return {
        status: 'RETRY_LATER',
        detail: 'cannot rule out that the customer was already paid; nothing was sent',
      };
    }
    if (paid.status === 'found') {
      const why = alreadyPaidText(paid.payment);
      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVIEW', { lastError: why });
      return { status: 'REVIEW', detail: `${why}; nothing was signed or sent` };
    }

    // atomic exclusion with the provider: claim the exact version the approval was based on
    if (!rec.providerClaimedAt) {
      const stale = await this.revalidateBeforeClaim(rec, payload, fence);
      if (stale) return stale;
      this.holdLease(rec.intentId, fence);
      const claim = await this.resolver().claimRecovery(
        rec.intentId,
        payload.providerVersion,
        Store.claimKeyOf(rec),
      );
      if (!claim.ok && claim.code === 'PROVIDER_UNAVAILABLE') {
        // nothing was signed or sent: this must not consume the submit budget (`attempts`)
        store.note(rec.intentId, fence, { lastError: 'provider unavailable at claim' });
        return { status: 'RETRY_LATER', detail: 'provider unavailable; nothing was sent' };
      }
      if (!claim.ok) {
        // revoke first (we own the fence), then record what the provider now says
        store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVOKED', {
          lastError: 'PROVIDER_PROCESSED_FIRST: recovery claim refused',
        });
        if (claim.snapshot) store.upsertIntentSnapshot(claim.snapshot);
        store.audit('system', 'EXECUTION_REFUSED', rec.intentId, {
          reason: 'PROVIDER_PROCESSED_FIRST',
          providerState: claim.snapshot?.providerState ?? null,
        });
        return { status: 'REFUSED', detail: 'the provider processed this intent first; no payout was made' };
      }
      store.upsertIntentSnapshot(claim.snapshot);
      store.note(rec.intentId, fence, { providerClaimedAt: store.now() });
      store.audit('system', 'PROVIDER_CLAIMED', rec.intentId, { idempotent: claim.idempotent });
    }
    this.crash('afterProviderClaim');

    // The approval authorizes building and first-submitting a payout only inside its window. A resume after the window
    // (e.g. a crash between the provider claim and the build) signs nothing: the case goes to REVIEW with the claim
    // held, and only an operator renewal on re-checked evidence (renewApproval) can authorize the build again.
    const notAfter = this.approvalNotAfter(rec, payload);
    if (notAfter && Date.parse(store.now()) > Date.parse(notAfter)) {
      const why =
        'APPROVAL_EXPIRED: the approval window ended before a payout was signed; nothing was signed or sent; ' +
        'the provider claim is held (renew the approval on fresh evidence, or close the case)';
      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVIEW', { lastError: why });
      store.audit('system', 'EXECUTION_REFUSED', rec.intentId, { reason: 'APPROVAL_EXPIRED', notAfter });
      return { status: 'REVIEW', detail: why };
    }

    // build + persist the immutable signed envelope exactly once (CAS on 'AUTHORIZED' + trigger)
    const secret = config.payoutSecret;
    if (!secret || publicKeyOf(secret) !== payload.from) {
      store.note(rec.intentId, fence, { lastError: 'payout key missing or not the approved sender' });
      return {
        status: 'RETRY_LATER',
        detail: 'payout key unavailable or does not match the approved sender',
      };
    }
    let seq: string;
    try {
      seq = await loadSequence(this.horizon, payload.from);
    } catch (e) {
      store.note(rec.intentId, fence, { lastError: `cannot build envelope: ${(e as Error).message}` });
      return { status: 'RETRY_LATER', detail: 'could not read the sender sequence; nothing was sent' };
    }
    // Release finding A: the window is checked again immediately before signing (the sequence lookup above is an
    // await), and the envelope's ledger time bound never exceeds the approval window, so a signed envelope cannot
    // apply after its authorization ended even if a resumed or stale worker tried to submit it.
    const nowMs = Date.parse(store.now());
    const remainingMs = notAfter ? Date.parse(notAfter) - nowMs : Infinity;
    if (remainingMs < MIN_SIGNING_WINDOW_MS) {
      const why =
        `APPROVAL_EXPIRED: ${remainingMs <= 0 ? 'the approval window ended' : 'too little of the approval window remained'} ` +
        'before the payout was signed; nothing was signed or sent; the provider claim is held (renew the approval on ' +
        'fresh evidence, or close the case)';
      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVIEW', { lastError: why });
      store.audit('system', 'EXECUTION_REFUSED', rec.intentId, {
        reason: 'APPROVAL_EXPIRED',
        stage: 'before-signing',
        notAfter,
      });
      return { status: 'REVIEW', detail: why };
    }
    // renew for the signing step; a stale worker would sign but its fenced envelope write is refused (defense in depth)
    this.holdLease(rec.intentId, fence);
    const validForSeconds = Math.min(config.validWindowSeconds, Math.floor(remainingMs / 1000));
    let built;
    try {
      built = buildPayout({
        secret,
        destination: payload.to,
        amountStroops: BigInt(payload.amountStroops),
        memoText: payload.memoText,
        currentSequence: seq,
        validForSeconds,
        nowSeconds: Math.floor(nowMs / 1000),
        passphrase: config.passphrase,
      });
    } catch (e) {
      store.note(rec.intentId, fence, { lastError: `cannot build envelope: ${(e as Error).message}` });
      return { status: 'RETRY_LATER', detail: 'could not build the envelope; nothing was sent' };
    }
    store.transition(rec.intentId, fence, 'AUTHORIZED', 'SUBMISSION_PENDING', {
      signedEnvelopeXdr: built.xdr,
      signedEnvelopeHash: built.envelopeHash,
      outboundTxHash: built.txHash,
      validUntil: new Date(built.maxTime * 1000).toISOString(),
    });
    store.audit('system', 'ENVELOPE_STORED', rec.intentId, {
      txHash: built.txHash,
      validUntil: new Date(built.maxTime * 1000).toISOString(),
    });
    this.crash('afterEnvelopeStored');
    return null;
  }

  /**
   * Time-of-use check before the first externally visible effect (the provider claim): fresh, complete ledger
   * coverage and a fresh provider record must still give exactly the approved decision (takeover H4).
   * Uncertain evidence postpones; changed evidence revokes the unused approval. Nothing has been sent yet.
   */
  private async revalidateBeforeClaim(
    rec: RecoveryRow,
    payload: PayoutPayload,
    fence: number,
  ): Promise<ExecuteOutcome | null> {
    const { store } = this;
    const revoke = (why: string): ExecuteOutcome => {
      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVOKED', {
        lastError: `EVIDENCE_CHANGED: ${why}`,
      });
      store.audit('system', 'EXECUTION_REFUSED', rec.intentId, { reason: 'EVIDENCE_CHANGED', why });
      return { status: 'REFUSED', detail: `evidence changed after approval (${why}); nothing was sent` };
    };
    const notAfter = this.approvalNotAfter(rec, payload);
    if (notAfter && Date.parse(store.now()) > Date.parse(notAfter))
      return revoke('approval validity window ended before execution');
    if (payload.policyDigest && payload.policyDigest !== policyDigest(this.policy))
      return revoke('detection policy changed');
    const summary = await this.scan();
    if (summary.ledger !== 'ok' || !summary.providerOk) {
      store.note(rec.intentId, fence, {
        lastError: `evidence not fresh before claim (ledger ${summary.ledger}, provider ${summary.providerOk ? 'ok' : 'unavailable'})`,
      });
      return { status: 'RETRY_LATER', detail: 'evidence could not be refreshed; nothing was sent' };
    }
    const now = store.getRecovery(rec.intentId) as RecoveryRow;
    if (now.state !== 'AUTHORIZED') {
      // the refresh itself revoked the approval (the provider record changed after approval)
      store.audit('system', 'EXECUTION_REFUSED', rec.intentId, {
        reason: 'EVIDENCE_CHANGED',
        state: now.state,
      });
      return {
        status: 'REFUSED',
        detail: `the provider record changed after approval (${now.lastError ?? now.state}); nothing was sent`,
      };
    }
    const match = store.getMatch(rec.intentId);
    if (!match || match.classification !== 'MATCHED' || !match.proposal)
      return revoke(`${match?.classification ?? 'none'}${match?.reason ? '/' + match.reason : ''}`);
    if (match.evidenceDigest !== payload.evidenceDigest) return revoke('evidence digest differs');
    return null;
  }

  /**
   * Before the FIRST submission only (attempts = 0, hash not on the ledger): re-read the ledger to its end and make
   * sure no other successful payment for this intent appeared after the claim. Later submissions are retries of
   * an envelope that may already be applied and are never blocked by new evidence (takeover H4).
   */
  private async revalidateBeforeFirstSubmit(rec: RecoveryRow, fence: number): Promise<ExecuteOutcome | null> {
    const { store } = this;
    const l = await this.scanLedger();
    if (l.status !== 'ok') {
      store.note(rec.intentId, fence, { lastError: `ledger coverage ${l.status} before first submission` });
      return { status: 'RETRY_LATER', detail: 'ledger coverage incomplete; the envelope was not submitted' };
    }
    // Another deployment (own database, a provider that did not exclude it) may have paid this obligation since our
    // ledger check before the claim. Our envelope has never been submitted, so it is safe to hold it back.
    const payload = JSON.parse(rec.immutablePayload as string) as PayoutPayload;
    const prior = await this.priorPayoutOnLedger(payload, rec.outboundTxHash);
    if (prior.status === 'unknown') {
      store.note(rec.intentId, fence, {
        lastError: `payout history unreadable before first submission: ${prior.detail}`,
      });
      return {
        status: 'RETRY_LATER',
        detail: 'cannot rule out an earlier payout on the ledger; the envelope was not submitted',
      };
    }
    if (prior.status === 'found') {
      store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'REVIEW', {
        lastError: `PRIOR_PAYOUT_ON_LEDGER: ${prior.txHash} paid this obligation before our first submission`,
      });
      store.audit('system', 'PRIOR_PAYOUT_ON_LEDGER', rec.intentId, {
        txHash: prior.txHash,
        stage: 'before-first-submit',
      });
      return {
        status: 'REVIEW',
        detail: `this obligation was paid by ${prior.txHash}; our envelope was never submitted`,
      };
    }
    // last look at what the customer received; a provider that honours our claim cannot start a payment after it
    const paid = await this.customerAlreadyPaid(
      rec.intentId,
      payload,
      rec.outboundTxHash,
      'before-first-submit',
    );
    if (paid.status === 'unknown') {
      store.note(rec.intentId, fence, {
        lastError: `customer history unreadable before first submission: ${paid.detail}`,
      });
      return {
        status: 'RETRY_LATER',
        detail: 'cannot rule out that the customer was already paid; the envelope was not submitted',
      };
    }
    if (paid.status === 'found') {
      const why = alreadyPaidText(paid.payment);
      store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'REVIEW', { lastError: why });
      return { status: 'REVIEW', detail: `${why}; our envelope was never submitted` };
    }
    const others = this.conflictingPayments(rec);
    if (others.length > 0) {
      store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'REVIEW', {
        lastError: `CONFLICTING_PAYMENT: ${others.map((o) => o.operationId).join(',')} appeared before submission`,
      });
      store.audit('system', 'EXECUTION_REFUSED', rec.intentId, {
        reason: 'CONFLICTING_PAYMENT_BEFORE_SUBMIT',
        operationIds: others.map((o) => o.operationId),
      });
      return {
        status: 'REVIEW',
        detail: 'another payment for this intent appeared after approval; the envelope was never submitted',
      };
    }
    return null;
  }

  /**
   * The approval window ended before the stored envelope was ever submitted (attempts = 0, recorded durably and fenced
   * before every submission). The envelope is held, never submitted and never replaced; the case goes to REVIEW. It
   * can be closed as unpaid once the ledger is past the envelope's own time bound (resolveReview), which also lets the
   * provider claim be released.
   */
  private refuseExpiredFirstSubmission(rec: RecoveryRow, fence: number): ExecuteOutcome | null {
    const payload = JSON.parse(rec.immutablePayload as string) as PayoutPayload;
    const notAfter = this.approvalNotAfter(rec, payload);
    if (!notAfter || Date.parse(this.store.now()) <= Date.parse(notAfter)) return null;
    const why =
      'APPROVAL_EXPIRED_BEFORE_FIRST_SUBMISSION: the approval window ended before the signed envelope was first ' +
      'submitted; it was never submitted and will not be; close the case once the ledger passes its time bound';
    this.store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'REVIEW', { lastError: why });
    this.store.audit('system', 'EXECUTION_REFUSED', rec.intentId, {
      reason: 'APPROVAL_EXPIRED',
      stage: 'before-first-submission',
      notAfter,
      txHash: rec.outboundTxHash,
    });
    return { status: 'REVIEW', detail: why };
  }

  /** Other successful payments for this intent's destination and memo, from the stored (scanned) ledger. */
  private conflictingPayments(rec: RecoveryRow) {
    const intent = this.store.getIntent(rec.intentId) as StoredIntent;
    const id = memoIdentity(intent.memo);
    return this.store
      .listOperations()
      .filter(
        (o) =>
          o.success &&
          o.operationId !== rec.operationId &&
          o.destination === intent.destination &&
          id !== null &&
          memoIdentity(o.memo) === id,
      );
  }

  /** The end of the approval's validity window: the latest renewal, else the window set at approval. */
  private approvalNotAfter(rec: RecoveryRow, payload: PayoutPayload): string | null {
    return this.store.latestApprovalRenewal(rec.intentId)?.notAfter ?? payload.notAfter ?? null;
  }

  /**
   * Renew an approval that ended after the provider claim and before anything was signed (post-takeover §7). The
   * approved payout is NOT changed. Every check that would have been made before the claim is made again, adapted to a
   * claimed record: complete fresh ledger coverage, no other payment for this obligation, no payout for it anywhere in
   * the payout account's history, the same detection policy, the policy limits, the approved payout still equal to
   * the obligation, and the provider re-confirming that it still holds exactly this claim, unfinished.
   */
  async renewApproval(
    intentId: string,
    actor: string,
    o: { originalStopped?: boolean } = {},
  ): Promise<{ ok: true; notAfter: string } | { ok: false; denial: string; detail?: string }> {
    const { store } = this;
    const deny = (denial: string, detail?: string) => {
      store.audit(actor, 'RENEWAL_DENIED', intentId, { denial, detail: detail ?? null });
      return detail === undefined ? { ok: false as const, denial } : { ok: false as const, denial, detail };
    };
    if (this.mode !== 'resolve') return deny('MODE_FORBIDS', `this runner is in ${this.mode} mode`);
    const rec = store.getRecovery(intentId);
    if (!rec) return deny('NO_RECOVERY');
    if (
      rec.state !== 'REVIEW' ||
      rec.signedEnvelopeXdr !== null ||
      !rec.immutablePayload ||
      !rec.lastError?.startsWith('APPROVAL_EXPIRED')
    )
      return deny('NOT_RENEWABLE', 'only an approval that expired before anything was signed can be renewed');
    let rec2 = rec;
    if (rec.ownerEpoch < store.deploymentEpoch()) {
      // release finding E: an explicit takeover of an inherited recovery
      if (rec.providerClaimedAt)
        return deny(
          'INHERITED_CLAIM',
          'the provider claim was taken before the restore, by the original deployment; close the case and release the claim once the original is stopped',
        );
      if (!o.originalStopped)
        return deny(
          'TAKEOVER_REQUIRED',
          'inherited from before a restore: confirm that the original deployment is stopped (--original-stopped)',
        );
      if (!store.takeOverInherited(intentId, actor, randomBytes(32).toString('hex')))
        return deny('CONCURRENT_CHANGE');
      rec2 = store.getRecovery(intentId) as RecoveryRow;
    }
    const payload = JSON.parse(rec2.immutablePayload as string) as PayoutPayload;
    if (payload.policyDigest && payload.policyDigest !== policyDigest(this.policy))
      return deny('POLICY_CHANGED');
    const summary = await this.scan();
    if (summary.ledger !== 'ok' || !summary.providerOk) return deny('EVIDENCE_NOT_FRESH');
    const intent = store.getIntent(intentId) as StoredIntent;
    const policy = this.checkPolicy(intent);
    if (policy) return deny('POLICY_REFUSED', policy);
    const drift = this.payloadDrift(payload, intent, rec);
    if (drift) return deny('PAYOUT_DRIFT', drift);
    const others = this.conflictingPayments(rec);
    if (others.length > 0) return deny('CONFLICTING_PAYMENT', others.map((o) => o.operationId).join(','));
    const prior = await this.priorPayoutOnLedger(payload, null);
    if (prior.status !== 'none')
      return deny(
        prior.status === 'found' ? 'PRIOR_PAYOUT_ON_LEDGER' : 'PAYOUT_HISTORY_UNREADABLE',
        prior.status === 'found' ? prior.txHash : prior.detail,
      );
    const paid = await this.customerAlreadyPaid(intentId, payload, null, 'before-renewal');
    if (paid.status !== 'none')
      return paid.status === 'found'
        ? deny('CUSTOMER_ALREADY_PAID', paid.payment.txHash)
        : deny('CUSTOMER_HISTORY_UNREADABLE', paid.detail);
    const claim = await this.resolver().claimRecovery(
      intentId,
      payload.providerVersion,
      Store.claimKeyOf(rec2),
    );
    if (!claim.ok) return deny('PROVIDER_CLAIM_NOT_CONFIRMED', claim.code);
    if (claim.snapshot.providerState !== 'pending_receiver')
      return deny('PROVIDER_CLAIM_NOT_OPEN', claim.snapshot.providerState);
    const notAfter = new Date(Date.parse(store.now()) + this.approvalTtlMs).toISOString();
    let renewed;
    try {
      renewed = store.renewApproval(intentId, actor, notAfter, {
        coverage: store.latestCoverage(checkpointName(this.config.receivingAccount)),
        providerVersion: claim.snapshot.providerVersion,
        policyDigest: policyDigest(this.policy),
      });
    } catch (e) {
      return deny('STORE_REFUSED', (e as Error).message);
    }
    if (!renewed) return deny('CONCURRENT_CHANGE');
    return { ok: true, notAfter };
  }

  /**
   * Search the payout account's complete payment history for a successful payment carrying this obligation's
   * deterministic memo (takeover H5). The memo is derived from the idempotency key, which is derived from
   * (network, incoming operation, intent), so a runner with a lost or restored database finds the same payout.
   * Anything short of reading the whole history is 'unknown', and callers then send nothing.
   */
  async priorPayoutOnLedger(
    payload: Pick<PayoutPayload, 'from' | 'memoText' | 'operationId' | 'idempotencyKey'>,
    exceptTxHash: string | null,
  ): Promise<
    { status: 'none' } | { status: 'found'; txHash: string } | { status: 'unknown'; detail: string }
  > {
    // Every memo a payout for this obligation could carry: the approved one, the obligation memo (derived from the
    // inbound operation only) and the memo of approvals made before obligation memos existed (recovery key).
    const memos = new Set([
      payload.memoText,
      obligationMemo(this.config.network, payload.operationId),
      `sp:${payload.idempotencyKey.slice(0, 16)}`,
    ]);
    let cursor: string | null = null;
    try {
      for (let page = 0; page < this.maxPages; page++) {
        const p = await fetchPaymentsPage(this.horizon, payload.from, this.config.network, cursor, 200);
        // Release finding C: a 404 means "no such account", "not ingested", "pruned" or "reset"; none of them shows
        // that no payout happened. Only a readable history that starts at the account's creation can.
        if (p.notFound)
          return {
            status: 'unknown',
            detail:
              page === 0
                ? 'Horizon has no payment history for the payout account (404): absence of a payout cannot be shown'
                : `the payout account's history became unavailable after ${page} page(s) (404)`,
          };
        if (page === 0) {
          // the end of the available pages proves nothing about pruned history (post-takeover §6)
          const origin = historyOrigin(payload.from, p.raw[0]);
          if (origin.kind !== 'creation')
            return {
              status: 'unknown',
              detail: `the payout account's history does not reach its creation (${origin.kind}${'at' in origin ? ' ' + origin.at : ''})`,
            };
        }
        const hit = p.items.find(
          (i) =>
            i.op.success &&
            i.op.source === payload.from &&
            i.op.memo.type === 'text' &&
            memos.has(i.op.memo.value) &&
            i.op.txHash !== exceptTxHash,
        );
        if (hit) return { status: 'found', txHash: hit.op.txHash };
        if (p.rawCount < 200) return { status: 'none' };
        if (!cursorAdvances(cursor, p.nextCursor))
          return { status: 'unknown', detail: 'cursor did not advance' };
        cursor = p.nextCursor;
      }
      return { status: 'unknown', detail: 'payout history longer than the scan budget' };
    } catch (e) {
      return { status: 'unknown', detail: (e as Error).message };
    }
  }

  /**
   * Has the customer already received this amount since their own payment, from ANY account? The provider may have paid
   * from its own treasury while its record still says pending; `priorPayoutOnLedger` cannot see that, because it only
   * reads the Shortpaid payout account. This reads the recipient's own feed, starting right after the customer's payment
   * (operation ids are ledger-ordered cursors), and looks for a successful credit of the same asset and exact amount.
   *
   * Not counted: a Shortpaid payout that carries the memo of a DIFFERENT customer payment, because the ledger itself
   * says what it was for. Everything else counts, even if it might be a coincidence: a person decides, not the runner.
   * Anything short of reading to the end is 'unknown', and callers then neither propose nor send.
   */
  async customerAlreadyPaid(
    intentId: string,
    payout: Pick<PayoutPayload, 'from' | 'to' | 'amountStroops' | 'operationId'> & { asset: Asset },
    exceptTxHash: string | null,
    stage: EarlierPayment['stage'],
  ): Promise<
    { status: 'none' } | { status: 'found'; payment: EarlierPayment } | { status: 'unknown'; detail: string }
  > {
    const { store, config } = this;
    if (!/^\d+$/.test(payout.operationId))
      return { status: 'unknown', detail: 'the customer payment has no ledger-ordered operation id' };
    const amount = BigInt(payout.amountStroops);
    const forOthers = new Set([
      ...store
        .listOperations()
        .filter((o) => o.operationId !== payout.operationId)
        .map((o) => obligationMemo(config.network, o.operationId)),
      ...store
        .listRecoveries()
        .filter((r) => r.operationId !== payout.operationId)
        .map((r) => `sp:${r.idempotencyKey.slice(0, 16)}`),
    ]);
    let cursor = payout.operationId;
    try {
      for (let page = 0; page < this.maxPages; page++) {
        const p = await fetchPaymentsPage(this.horizon, payout.to, config.network, cursor, 200);
        if (p.notFound)
          return { status: 'unknown', detail: 'Horizon has no payment history for the customer (404)' };
        const hit = p.raw
          .map((r) => creditTo(payout.to, r))
          .find(
            (c) =>
              c !== null &&
              canonicalJson(c.asset) === canonicalJson(payout.asset) &&
              c.amountStroops === amount &&
              c.txHash !== exceptTxHash &&
              !(c.from === payout.from && c.memoText !== null && forOthers.has(c.memoText)),
          );
        if (hit) {
          const payment: EarlierPayment = {
            txHash: hit.txHash,
            operationId: hit.operationId,
            from: hit.from,
            amountStroops: hit.amountStroops.toString(),
            ledger: hit.ledger,
            closedAt: hit.closedAt,
            foundAt: store.now(),
            stage,
          };
          store.setCheckpoint(`earlier-payment:${intentId}`, JSON.stringify(payment));
          store.audit('system', 'CUSTOMER_ALREADY_PAID', intentId, { ...payment });
          return { status: 'found', payment };
        }
        if (p.rawCount < 200) return { status: 'none' };
        if (!cursorAdvances(cursor, p.nextCursor))
          return { status: 'unknown', detail: 'cursor did not advance' };
        cursor = p.nextCursor;
      }
      return { status: 'unknown', detail: 'customer history longer than the scan budget' };
    } catch (e) {
      return { status: 'unknown', detail: (e as Error).message };
    }
  }

  /** The earlier payment that stopped this case, if one was found (shown to the operator with the reason). */
  earlierPayment(intentId: string): EarlierPayment | null {
    const raw = this.store.getCheckpoint(`earlier-payment:${intentId}`);
    return raw === null ? null : (JSON.parse(raw) as EarlierPayment);
  }

  private payloadDrift(p: PayoutPayload, i: StoredIntent, rec: RecoveryRow): string | null {
    if (p.network !== this.config.network || i.network !== this.config.network) return 'network changed';
    if (p.to !== i.recipient) return 'recipient changed';
    if (BigInt(p.amountStroops) !== i.amountStroops) return 'amount changed';
    if (i.asset.type !== 'native' || p.asset.type !== 'native') return 'asset changed';
    if (p.operationId !== rec.operationId) return 'operation changed';
    if (p.idempotencyKey !== rec.idempotencyKey) return 'idempotency key changed';
    return null;
  }

  /** SUBMISSION_PENDING / RECONCILE: settle by hash, then (re)submit the same envelope only while it is valid. */
  private async stepSubmitAndSettle(start: RecoveryRow, fence: number): Promise<ExecuteOutcome | null> {
    const { store } = this;
    let rec = start;
    for (let guard = 0; guard < this.maxSubmitAttempts + 2; guard++) {
      rec = store.getRecovery(start.intentId) as RecoveryRow;
      const hash = rec.outboundTxHash as string;

      // 1. is it already on the ledger? (covers crash after submit, lost response, duplicate resume)
      let found: TxLookup;
      try {
        found = await lookupTransaction(this.horizon, hash);
      } catch (e) {
        store.note(rec.intentId, fence, { lastError: `lookup failed: ${(e as Error).message}` });
        return { status: 'RETRY_LATER', detail: 'ledger lookup unavailable; outcome stays unresolved' };
      }
      if (found.found) return this.settleFound(rec, fence, found);

      // 2. never submitted and the approval has ended: hold the envelope (release finding A)
      if (rec.attempts === 0 && rec.state === 'SUBMISSION_PENDING') {
        const expired = this.refuseExpiredFirstSubmission(rec, fence);
        if (expired) return expired;
      }

      // 3. not on the ledger: only re-submit while the envelope is still valid and attempts remain
      if (rec.attempts >= this.maxSubmitAttempts) {
        store.transition(rec.intentId, fence, ['SUBMISSION_PENDING', 'RECONCILE'], 'REVIEW', {
          lastError: 'submission attempts exhausted; outcome unresolved',
        });
        return { status: 'REVIEW', detail: 'submission attempts exhausted' };
      }
      const dead = await this.envelopeExpired(rec);
      if (dead === 'unknown')
        return { status: 'RETRY_LATER', detail: 'cannot read ledger time; outcome stays unresolved' };
      if (dead === 'expired') {
        store.transition(rec.intentId, fence, ['SUBMISSION_PENDING', 'RECONCILE'], 'REVIEW', {
          lastError: 'envelope validity window ended and the hash is not on the ledger',
        });
        store.audit('system', 'RECOVERY_NEEDS_OPERATOR', rec.intentId, {
          txHash: hash,
          reason: 'validity window ended unresolved; no new envelope is ever built automatically',
        });
        return {
          status: 'REVIEW',
          detail:
            'validity window ended with no ledger record; operator resolution required (no second payout is built)',
        };
      }

      const payload = JSON.parse(rec.immutablePayload as string) as PayoutPayload;
      const diff = inspectEnvelope(rec.signedEnvelopeXdr as string, {
        passphrase: this.config.passphrase,
        source: payload.from,
        destination: payload.to,
        amountStroops: BigInt(payload.amountStroops),
        memoText: payload.memoText,
        txHash: hash,
        envelopeHash: rec.signedEnvelopeHash as string,
      });
      if (diff.length > 0) {
        store.transition(rec.intentId, fence, ['SUBMISSION_PENDING', 'RECONCILE'], 'REVIEW', {
          lastError: `ENVELOPE_MISMATCH: ${diff.join('; ')}`,
        });
        store.audit('system', 'ENVELOPE_MISMATCH', rec.intentId, { diff });
        return {
          status: 'REVIEW',
          detail: `stored envelope does not match the approval: ${diff.join('; ')}`,
        };
      }
      if (rec.attempts === 0 && rec.state === 'SUBMISSION_PENDING') {
        // A first submission is a new financial action and needs a live approval, checked before and after the
        // ledger re-check (which awaits). A re-send (attempts > 0) is of the same envelope whose earlier submission
        // may already have applied, so it is not blocked by expiry; it can only happen while the envelope itself is
        // still valid on the ledger, and that bound never exceeds the approval window.
        const blocked = await this.revalidateBeforeFirstSubmit(rec, fence);
        if (blocked) return blocked;
        const expiredAfter = this.refuseExpiredFirstSubmission(rec, fence);
        if (expiredAfter) return expiredAfter;
      }

      this.crash('beforeSubmit');
      this.holdLease(rec.intentId, fence);
      store.note(rec.intentId, fence, { lastError: null }, true);
      const result = await submitEnvelope(this.horizon, rec.signedEnvelopeXdr as string);
      this.crash('afterSubmitBeforeRecord');
      if (result.status === 'success') {
        const again = await lookupTransaction(this.horizon, hash).catch(() => ({ found: false }) as TxLookup);
        if (again.found) return this.settleFound(rec, fence, again);
        // success answer but not yet readable: stay pending and retry the lookup
        store.note(rec.intentId, fence, { lastError: 'submit accepted; ledger record not yet readable' });
        return { status: 'RETRY_LATER', detail: 'accepted; awaiting ledger visibility' };
      }
      if (result.status === 'rejected') {
        // a definitive rejection can still follow an earlier success (bad_seq): look again before judging
        const again = await lookupTransaction(this.horizon, hash).catch(() => null);
        if (again?.found) return this.settleFound(rec, fence, again);
        if (again === null) return { status: 'RETRY_LATER', detail: 'rejected; ledger lookup unavailable' };
        store.transition(rec.intentId, fence, ['SUBMISSION_PENDING', 'RECONCILE'], 'REVIEW', {
          lastError: `rejected: ${result.codes.join(',')}`,
        });
        store.audit('system', 'RECOVERY_REJECTED', rec.intentId, { codes: result.codes, txHash: hash });
        return {
          status: 'REVIEW',
          detail: `the ledger rejected the stored envelope (${result.codes.join(', ')}); not applied; operator resolution required`,
        };
      }
      // unknown outcome: persist that fact, then reconcile by hash on the next loop turn
      if (rec.state === 'SUBMISSION_PENDING') {
        rec = store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'UNKNOWN_OUTCOME', {
          lastError: `unknown submit outcome: ${result.reason}`,
        });
        store.audit('system', 'UNKNOWN_OUTCOME', rec.intentId, { reason: result.reason, txHash: hash });
        rec = store.transition(rec.intentId, fence, 'UNKNOWN_OUTCOME', 'RECONCILE');
      } else {
        rec = store.getRecovery(rec.intentId) as RecoveryRow;
      }
      // brief pause so a just-applied transaction becomes readable before the lookup
      await new Promise((r) => setTimeout(r, 400));
      // after RECONCILE, a not-found-and-still-valid envelope returns to SUBMISSION_PENDING for the same envelope only
      const reLookup = await lookupTransaction(this.horizon, hash).catch(() => null);
      if (reLookup?.found) return this.settleFound(rec, fence, reLookup);
      if (reLookup === null)
        return { status: 'RETRY_LATER', detail: 'unknown submit outcome; ledger lookup unavailable' };
      if (rec.state === 'RECONCILE')
        rec = store.transition(rec.intentId, fence, 'RECONCILE', 'SUBMISSION_PENDING');
    }
    return { status: 'RETRY_LATER', detail: 'unresolved after bounded attempts' };
  }

  /**
   * A REVIEW case that holds a signed envelope: look its hash up. If it applied, the payout happened, so the case is
   * confirmed and the provider acknowledgement is pursued (post-takeover §8). Anything else leaves it in REVIEW: a
   * missing hash is not proof that nothing was paid, and nothing new is ever built here.
   */
  private async settleReview(rec: RecoveryRow): Promise<ExecuteOutcome> {
    const { store } = this;
    if (!rec.outboundTxHash) return { status: 'REVIEW', detail: rec.lastError ?? 'stopped for review' };
    let found: TxLookup;
    try {
      found = await lookupTransaction(this.horizon, rec.outboundTxHash);
    } catch {
      return { status: 'REVIEW', detail: 'ledger lookup unavailable; the case stays in review' };
    }
    if (!found.found || !found.successful)
      return {
        status: 'REVIEW',
        detail: found.found
          ? 'the stored envelope failed on the ledger; no payout; an operator may close the case'
          : (rec.lastError ?? 'stopped for review'),
      };
    const fence = store.claimExecution(rec.intentId, this.worker, 60_000);
    if (fence === null) return { status: 'BUSY' };
    try {
      const done = store.transition(rec.intentId, fence, 'REVIEW', 'FINAL_CONFIRMED', { lastError: null });
      store.audit('system', 'REVIEW_SETTLED_ON_LEDGER', rec.intentId, {
        txHash: done.outboundTxHash,
        ledger: found.ledger ?? null,
        reviewReason: rec.lastError,
      });
      return await this.completeAtProvider(done, fence);
    } catch (e) {
      if (e instanceof StaleWorkerError) return { status: 'STALE_WORKER' };
      throw e;
    } finally {
      store.releaseExecution(rec.intentId, fence);
    }
  }

  private async envelopeExpired(rec: RecoveryRow): Promise<'valid' | 'expired' | 'unknown'> {
    try {
      const health = await fetchLedgerHealth(this.horizon);
      // expired only when the ledger itself has closed past maxTime (+10 s margin): then the envelope can never apply
      return Date.parse(health.closedAt) > Date.parse(rec.validUntil as string) + 10_000
        ? 'expired'
        : 'valid';
    } catch {
      return 'unknown';
    }
  }

  private async settleFound(rec: RecoveryRow, fence: number, found: TxLookup): Promise<ExecuteOutcome> {
    const { store } = this;
    if (found.successful) {
      const done = store.transition(
        rec.intentId,
        fence,
        ['SUBMISSION_PENDING', 'RECONCILE'],
        'FINAL_CONFIRMED',
        { lastError: null },
      );
      store.audit('system', 'FINAL_CONFIRMED', rec.intentId, {
        txHash: done.outboundTxHash,
        ledger: found.ledger ?? null,
      });
      this.crash('afterConfirmedBeforeProviderComplete');
      return this.completeAtProvider(done, fence);
    }
    store.transition(rec.intentId, fence, ['SUBMISSION_PENDING', 'RECONCILE'], 'REVIEW', {
      lastError: 'transaction is on the ledger but FAILED',
    });
    store.audit('system', 'RECOVERY_TX_FAILED_ON_LEDGER', rec.intentId, { txHash: rec.outboundTxHash });
    return {
      status: 'REVIEW',
      detail:
        'the stored transaction is on the ledger but failed; no payout happened; operator resolution required',
    };
  }

  /**
   * After the ledger confirms the payout, tell the provider (idempotent at the provider, retried on every resume
   * until acknowledged). The acknowledgement is persisted with its own compare-and-set, not the execution lease,
   * which by design cannot be taken once a recovery is FINAL_CONFIRMED (takeover H2).
   */
  /**
   * Obtain the provider's acknowledgement of a payout confirmed on the ledger (post-takeover §8). Every attempt is
   * logged. An unavailable provider is retried with backoff (automatic callers respect it; an operator retry does not);
   * a definitive refusal or a statement that does not check out is dead-lettered and never retried automatically.
   * The provider is only recorded as completed on an acceptable answer: a valid statement about exactly this payout,
   * or no statement at all from a provider that does not sign.
   */
  private async completeAtProvider(
    rec: RecoveryRow,
    fence: number | null,
    actor: 'system' | string = 'system',
  ): Promise<ExecuteOutcome> {
    const { store } = this;
    const txHash = rec.outboundTxHash as string;
    if (rec.providerCompletedAt) return { status: 'CONFIRMED', txHash, providerCompleted: true };
    if (actor === 'system') {
      const st = store.acknowledgementStatus(rec.intentId);
      const waiting = st.nextAttemptAt !== null && Date.parse(store.now()) < Date.parse(st.nextAttemptAt);
      if (st.deadLetter || waiting) return { status: 'CONFIRMED', txHash, providerCompleted: false };
    }
    const res = await this.resolver().completeRecovery(rec.intentId, Store.claimKeyOf(rec), txHash);
    if (!res.ok) {
      const retryable = res.code === 'PROVIDER_UNAVAILABLE' || /^HTTP_(5\d\d|429)$/.test(res.code);
      store.recordAcknowledgementAttempt(rec.intentId, actor, retryable ? 'retryable' : 'conflict', res.code);
      if (fence !== null)
        store.note(rec.intentId, fence, { lastError: `provider completion pending: ${res.code}` });
      store.audit('system', retryable ? 'PROVIDER_ACK_PENDING' : 'PROVIDER_ACK_DEAD_LETTER', rec.intentId, {
        code: res.code,
      });
      return { status: 'CONFIRMED', txHash, providerCompleted: false };
    }
    const ack = this.checkAcknowledgement(rec, txHash, res.acknowledgement);
    const signs = this.provider.capabilities.includes('resolve.signed-acknowledgement');
    if (!ack.valid && (ack.reason !== 'UNSIGNED' || signs)) {
      store.recordAcknowledgementAttempt(rec.intentId, actor, 'invalid', ack.reason);
      store.audit('system', 'PROVIDER_ACK_DEAD_LETTER', rec.intentId, { code: ack.reason });
      return { status: 'CONFIRMED', txHash, providerCompleted: false };
    }
    store.upsertIntentSnapshot(res.snapshot);
    store.recordAcknowledgementAttempt(rec.intentId, actor, 'accepted', ack.valid ? 'SIGNED' : 'UNSIGNED');
    if (store.recordProviderAcknowledgement(rec.intentId, ack.valid ? JSON.stringify(ack.attestation) : null))
      store.audit('system', 'PROVIDER_COMPLETED', rec.intentId, {
        txHash,
        signedAcknowledgement: ack.valid ? ack.attestation.signer : ack.reason,
      });
    return { status: 'CONFIRMED', txHash, providerCompleted: true };
  }

  /** Operator: try the provider acknowledgement again now, also after it was dead-lettered. Moves no money. */
  async retryAcknowledgement(intentId: string, actor: string): Promise<ExecuteOutcome> {
    if (this.mode !== 'resolve')
      return {
        status: 'REFUSED',
        detail: `this runner is in ${this.mode} mode and cannot reach the provider`,
      };
    const rec = this.store.getRecovery(intentId);
    if (!rec || rec.state !== 'FINAL_CONFIRMED')
      return { status: 'NOT_AUTHORIZED', state: rec?.state ?? 'NONE' };
    this.store.audit(actor, 'ACK_RETRY_REQUESTED', intentId, {});
    return this.completeAtProvider(rec, null, actor);
  }

  /**
   * Accept a provider's signed acknowledgement only if the signature is valid for the acknowledgement domain, the
   * signer is the provider key this runner was configured with (when one is pinned) and the statement is about exactly
   * this intent, claim and payout. A signature proves who made the statement, not that it is true; the chain facts in a
   * receipt are verified separately.
   */
  private checkAcknowledgement(
    rec: RecoveryRow,
    txHash: string,
    a: Attestation<ProviderAcknowledgementStatement> | undefined,
  ):
    | { valid: true; attestation: Attestation<ProviderAcknowledgementStatement> }
    | { valid: false; reason: string } {
    if (!a) return { valid: false, reason: 'UNSIGNED' };
    if (!verifyAttestation(a, DOMAINS.providerAcknowledgement))
      return { valid: false, reason: 'SIGNATURE_INVALID' };
    const pinned = this.config.providerSigningKey;
    if (pinned && a.signer !== pinned) return { valid: false, reason: 'UNEXPECTED_SIGNER' };
    const st = a.statement;
    if (
      st.intentId !== rec.intentId ||
      st.claimKey !== Store.claimKeyOf(rec) ||
      st.payoutTxHash !== txHash ||
      st.state !== 'completed' ||
      st.providerScope !== this.provider.scope
    )
      return { valid: false, reason: 'STATEMENT_MISMATCH' };
    return { valid: true, attestation: a };
  }

  // -------------------------------------------------------------- health

  /**
   * Operational indicators (takeover §17), from the store only: no network call. Everything an operator needs to
   * see before trusting a finding or approving anything: mode, coverage watermark, provider freshness, and every
   * outcome that is not settled.
   */
  health() {
    const { store, config } = this;
    const recs = store.listRecoveries();
    const count = (pred: (r: RecoveryRow) => boolean) => recs.filter(pred).length;
    const refusal = this.policyRefusal();
    const epoch = store.deploymentEpoch();
    return {
      mode: this.mode,
      network: config.network,
      deployment: {
        epoch,
        inheritedOpen: count(
          (r) => r.ownerEpoch < epoch && !['FINAL_CONFIRMED', 'REVOKED'].includes(r.state),
        ),
      },
      revision: process.env.SHORTPAID_REVISION ?? 'unrecorded',
      provider: {
        scope: this.provider.scope,
        capabilities: [...this.provider.capabilities],
        canResolve: canResolve(this.provider),
        snapshotAt: this.provider.snapshotAt ?? null,
        lastRefresh: store.getCheckpoint(`provider-refresh:${this.provider.scope}`),
      },
      ledger: {
        coverage: store.latestCoverage(checkpointName(config.receivingAccount)),
        highestLedgerSeen: Number(store.getCheckpoint(`latest-ledger:${config.network}`) ?? 0) || null,
        /**
         * where the receiving account's readable history starts: 'creation' (complete), 'boundary' (older records
         * are gone, so older intents cannot be matched), or null (not probed yet: nothing older is concluded)
         */
        historyOrigin: ((): unknown => {
          const raw = store.getCheckpoint(`history-origin:${checkpointName(config.receivingAccount)}`);
          return raw === null ? null : (parseOrigin(raw) ?? { kind: 'malformed' });
        })(),
      },
      policy: {
        name: this.policy.name,
        digest: policyDigest(this.policy),
        supportsRecovery: refusal === null,
        refusal,
      },
      outcomes: {
        unresolved: count((r) => ['SUBMISSION_PENDING', 'UNKNOWN_OUTCOME', 'RECONCILE'].includes(r.state)),
        review: count((r) => r.state === 'REVIEW'),
        acknowledgementDeadLetter: count(
          (r) =>
            r.state === 'FINAL_CONFIRMED' &&
            !r.providerCompletedAt &&
            store.acknowledgementStatus(r.intentId).deadLetter,
        ),
        authorizedNotStarted: count((r) => r.state === 'AUTHORIZED'),
        pendingProviderAcknowledgement: count((r) => r.state === 'FINAL_CONFIRMED' && !r.providerCompletedAt),
        proposed: count((r) => r.state === 'PROPOSED'),
      },
    };
  }

  // -------------------------------------------------------------- reports and receipts

  /**
   * The canonical exception report for one intent, from what this runner has stored: the provider record, the
   * candidate ledger operations, the last coverage record, the stored finding and the detection policy. It reads the
   * store only; run `scan` first for current evidence. Null if the intent was never observed.
   */
  report(intentId: string, generatedAt: string = this.store.now()): ExceptionReport | null {
    const { store, config } = this;
    const intent = store.getIntent(intentId);
    if (!intent) return null;
    const m = store.getMatch(intentId);
    const lastRefresh = store.getCheckpoint(`provider-refresh:${this.provider.scope}`);
    const coverage = store.latestCoverage(checkpointName(config.receivingAccount));
    const candidates = (m?.operationIds ?? [])
      .map((id) => store.getOperation(config.network, id))
      .filter((o): o is NonNullable<typeof o> => o !== undefined);
    return buildExceptionReport({
      providerScope: intent.providerScope,
      network: config.network,
      privateRefs: { intentId: intent.id, externalId: intent.externalId, recipient: intent.recipient },
      expected: {
        asset: intent.asset,
        amountStroops: intent.amountStroops,
        destination: intent.destination,
        memo: intent.memo,
        createdAt: intent.createdAt,
        expiryAt: intent.expiryAt,
      },
      provider: {
        state: intent.providerState,
        version: intent.providerVersion,
        observedAt: intent.providerObservedAt,
        currentInThisRefresh:
          lastRefresh !== null &&
          intent.providerObservedAt !== null &&
          intent.providerObservedAt >= lastRefresh,
        ...(this.provider.snapshotAt ? { snapshotAt: this.provider.snapshotAt } : {}),
      },
      verdict: m
        ? {
            classification: m.classification,
            reason: m.reason as Verdict['reason'],
            hold: m.hold as Verdict['hold'],
            proposal: m.proposal,
            operationIds: m.operationIds,
            evidenceDigest: m.evidenceDigest,
            policyVersion: m.policyVersion,
          }
        : {
            classification: 'INCONCLUSIVE',
            reason: null,
            hold: null,
            proposal: false,
            operationIds: [],
            evidenceDigest: null,
            policyVersion: matcherPolicy(this.policy).version,
          },
      candidates,
      coverage,
      policy: this.policy,
      capabilities: [...this.provider.capabilities],
      ...(store.getRecovery(intentId) ? { recoveryState: store.getRecovery(intentId)?.state } : {}),
      generatedAt,
    });
  }

  /**
   * The resolution receipt for one recovery: ledger facts (re-checkable by anyone), the provider's signed
   * acknowledgement if it gave a valid one (origin, not truth), and this runner's own records as issuer assertions.
   * Signed with the configured issuer key, or unsigned when there is none. Null if no recovery exists.
   */
  receipt(intentId: string, issuedAt: string = this.store.now()): SignedReceipt | null {
    const rec = this.store.getRecovery(intentId);
    if (!rec) return null;
    const payload = rec.immutablePayload ? (JSON.parse(rec.immutablePayload) as PayoutPayload) : null;
    const proposal = JSON.parse(rec.proposalPayload) as {
      intentId?: string;
      externalId?: string;
      incoming?: { txHash: string; ledger: number } | null;
      expected?: {
        asset: Asset;
        amountStroops: string | number | bigint;
        destination: string;
        memo: Memo;
        recipient: string;
      };
      provider?: { version: number };
      policyDigest?: string;
      policyVersion?: string;
    };
    const inboundTx =
      payload?.incomingTxHash ??
      proposal.incoming?.txHash ??
      this.store.getOperation(rec.network, rec.operationId)?.txHash ??
      null;
    const report = this.report(intentId, issuedAt);
    const uncertainty: string[] = [];
    // The obligation comes from the proposal snapshot (immutable once recorded), never from the provider's current
    // record, which may have been edited since. Proposals written before the snapshot carried every field fall back to
    // the stored intent and say so.
    let expected = proposal.expected;
    if (!expected) {
      const intent = this.store.getIntent(intentId) as StoredIntent;
      expected = {
        asset: intent.asset,
        amountStroops: intent.amountStroops,
        destination: intent.destination,
        memo: intent.memo,
        recipient: intent.recipient,
      };
      uncertainty.push(
        'the proposal predates obligation snapshots: the obligation is the current intent record',
      );
    }
    const externalId = proposal.externalId ?? (this.store.getIntent(intentId) as StoredIntent).externalId;
    let disposition: Disposition;
    switch (rec.state) {
      case 'FINAL_CONFIRMED':
        disposition =
          rec.providerCompletedAt && rec.providerAckAttestation ? 'RESOLVED' : 'CHAIN_CONFIRMED_ACK_PENDING';
        if (!rec.providerCompletedAt) uncertainty.push('the provider has not acknowledged the payout yet');
        break;
      case 'SUBMISSION_PENDING':
      case 'UNKNOWN_OUTCOME':
      case 'RECONCILE':
        disposition = 'OUTCOME_UNRESOLVED';
        uncertainty.push(
          'a signed payout exists and its outcome is not established; no second payout will be built',
        );
        break;
      case 'REVIEW':
        disposition = 'REVIEW';
        uncertainty.push(
          rec.signedEnvelopeHash
            ? 'stopped for review after a payout was signed; whether it applied must be read from the ledger'
            : 'stopped for review before any payout was signed',
        );
        break;
      case 'REVOKED':
        disposition = 'NOT_EXECUTED';
        break;
      default:
        disposition = 'PENDING';
    }
    let ack: Attestation<ProviderAcknowledgementStatement> | null = null;
    if (rec.providerAckAttestation)
      ack = JSON.parse(rec.providerAckAttestation) as Attestation<ProviderAcknowledgementStatement>;
    else if (rec.providerCompletedAt)
      uncertainty.push('the provider acknowledged without a valid signed statement');
    if (this.provider.scope === 'fixture')
      uncertainty.push(
        'the provider is the controlled fixture: its acknowledgement shows the workflow, not a real provider',
      );
    uncertainty.push(
      'the payout is a testnet XLM transfer standing in for a provider payout; it is not fiat delivery',
    );
    const outbound =
      rec.state === 'FINAL_CONFIRMED' && payload && rec.outboundTxHash
        ? {
            txHash: rec.outboundTxHash,
            from: payload.from,
            to: payload.to,
            asset: payload.asset,
            amountStroops: BigInt(payload.amountStroops),
            memoText: payload.memoText,
          }
        : null;
    const openEnvelope =
      !outbound && rec.signedEnvelopeHash && rec.state !== 'REVOKED'
        ? { txHash: rec.signedEnvelopeHash, validUntil: rec.validUntil }
        : null;
    const r = finalizeReceipt<Receipt>({
      schema: RECEIPT_SCHEMA,
      scope: {
        network: this.config.network,
        providerScope: this.provider.scope,
        providerKind: this.provider.scope === 'fixture' ? 'controlled-fixture' : 'independent',
        payoutKind: 'testnet-xlm-proxy',
      },
      exceptionReportId: report?.reportId ?? null,
      obligation: {
        key: obligationKey(this.config.network, rec.operationId),
        intentId,
        externalId,
        amountStroops: BigInt(expected.amountStroops),
        asset: expected.asset,
        destination: expected.destination,
        memo: expected.memo,
        recipient: expected.recipient,
        providerVersion: proposal.provider?.version ?? payload?.providerVersion ?? 0,
      },
      bindings: {
        memoRule:
          payload && payload.memoText !== obligationMemo(this.config.network, rec.operationId)
            ? 'recovery-key-1'
            : 'obligation-1',
        proposalDigest: digestOf(rec.proposalPayload),
        approvalDigest: rec.immutablePayload ? digestOf(rec.immutablePayload) : null,
      },
      chainFacts: {
        inbound: {
          operationId: rec.operationId,
          txHash: inboundTx,
          ledger: proposal.incoming?.ledger ?? null,
        },
        outbound,
        openEnvelope,
      },
      issuerAssertions: {
        recoveryState: rec.state,
        idempotencyKey: rec.idempotencyKey,
        claimKey: Store.claimKeyOf(rec),
        evidenceDigest: payload?.evidenceDigest ?? null,
        policyDigest: payload?.policyDigest ?? proposal.policyDigest ?? null,
        policyVersion: proposal.policyVersion ?? null,
        coverage: payload?.coverage
          ? {
              complete: payload.coverage.complete,
              latestLedger: payload.coverage.latestLedger,
              observedAt: payload.coverage.observedAt,
            }
          : null,
        approvedBy: rec.approvalActor,
        approvedAt: rec.approvedAt,
        approvalNotAfter: payload?.notAfter ?? null,
      },
      providerAcknowledgement: ack,
      disposition,
      uncertainty,
      verification:
        'node scripts/receipt-verify.ts <receipt.json> --issuer-key <G..> --provider-key <G..>: checks ids, ' +
        'signatures and cross-field consistency offline, then re-reads every chain fact from Horizon and searches ' +
        'the full payout history for this memo',
      source: {
        revision: process.env.SHORTPAID_REVISION ?? 'unrecorded',
        schemas: [RECEIPT_SCHEMA, REPORT_SCHEMA],
      },
      issuedAt,
    });
    return signReceipt(r, this.config.issuerSecret ?? null);
  }

  /** `resume`: execute every recovery that is not terminal. */
  async resumeAll(): Promise<Record<string, ExecuteOutcome>> {
    const out: Record<string, ExecuteOutcome> = {};
    for (const r of this.store.listRecoveries()) {
      const terminal =
        r.state === 'REVOKED' ||
        (r.state === 'REVIEW' && r.outboundTxHash === null) ||
        r.state === 'PROPOSED' ||
        (r.state === 'FINAL_CONFIRMED' && r.providerCompletedAt !== null);
      if (!terminal) out[r.intentId] = await this.execute(r.intentId);
    }
    return out;
  }

  /**
   * Operator closes a REVIEW recovery without any payout (the obligation is resolved outside Shortpaid). Refused
   * while a stored envelope could still be applied: the ledger must show it failed, or its validity window must have
   * definitely ended with the hash absent (takeover H6). A provider claim taken for this recovery is NOT released:
   * releasing it needs a provider release capability (the fixture has none), so the closure records that the claim is
   * retained and must be handled at the provider.
   */
  async resolveReview(
    intentId: string,
    actor: string,
    note: string,
  ): Promise<{ ok: true; providerClaimRetained: boolean } | { ok: false; reason: string }> {
    const rec = this.store.getRecovery(intentId);
    if (!rec || rec.state !== 'REVIEW') return { ok: false, reason: 'NOT_IN_REVIEW' };
    if (rec.outboundTxHash) {
      let found: TxLookup;
      try {
        found = await lookupTransaction(this.horizon, rec.outboundTxHash);
      } catch {
        return { ok: false, reason: 'LEDGER_UNREADABLE: cannot rule out that the envelope applied' };
      }
      if (found.found && found.successful)
        return {
          ok: false,
          reason: 'PAYOUT_ON_LEDGER: the stored envelope applied; this is not a no-payout case',
        };
      if (!found.found) {
        const dead = await this.envelopeExpired(rec);
        if (dead !== 'expired')
          return {
            ok: false,
            reason: `ENVELOPE_STILL_VALID: the stored envelope could still apply (${dead})`,
          };
      }
    }
    const r = this.store.db.run(
      "UPDATE recoveries SET state='REVOKED', last_error=?, updated_at=? WHERE intent_id=? AND state='REVIEW'",
      `resolved by ${actor}: ${note}`,
      this.store.now(),
      intentId,
    );
    if (r.changes !== 1) return { ok: false, reason: 'CONCURRENT_CHANGE' };
    const providerClaimRetained = rec.providerClaimedAt !== null;
    this.store.audit(actor, 'REVIEW_RESOLVED_NO_PAYOUT', intentId, { note, providerClaimRetained });
    return { ok: true, providerClaimRetained };
  }

  /**
   * Release the provider claim of a recovery that ended without a payout (release finding D1), so the provider can
   * handle the obligation itself. Never automatic: an operator asks for it, and it is refused unless the ledger shows,
   * from complete history, that
   *   - no stored envelope of this recovery applied or can still apply (failed, or absent with the ledger past its
   *     time bound), and
   *   - no payout for this obligation exists in the payout account under any memo the runner derives for it.
   * Unreadable evidence refuses (the claim stays held). The provider compares and sets on the claim key and its
   * claimed, unfinished state, so only the holder can release, and only once. A provider without a release capability
   * keeps the claim: the operator releases it there and records that here (`manual`), after the same ledger checks.
   */
  async releaseClaim(
    intentId: string,
    actor: string,
    note: string,
    o: { manual?: boolean; inheritedAcknowledged?: boolean } = {},
  ): Promise<
    | { ok: true; mode: 'provider' | 'manual'; idempotent: boolean }
    | { ok: false; denial: ReleaseDenial; detail?: string }
  > {
    const { store } = this;
    const deny = (denial: ReleaseDenial, detail?: string) => {
      store.audit(actor, 'CLAIM_RELEASE_DENIED', intentId, { denial, detail: detail ?? null });
      return detail === undefined ? { ok: false as const, denial } : { ok: false as const, denial, detail };
    };
    const trimmed = note.trim();
    if (trimmed.length < 3 || trimmed.length > 500)
      return deny('INVALID_NOTE', 'a note of 3 to 500 characters is required');
    const rec = store.getRecovery(intentId);
    if (!rec) return deny('NO_RECOVERY');
    if (rec.providerClaimReleasedAt) return deny('ALREADY_RELEASED', rec.providerClaimReleasedAt);
    if (rec.state !== 'REVOKED')
      return deny('NOT_CLOSED', `recovery is ${rec.state}; close it as unpaid first`);
    if (!rec.providerClaimedAt) return deny('NO_CLAIM_HELD');
    if (this.inheritedFromBackup(rec) && !o.inheritedAcknowledged)
      return deny(
        'INHERITED_CLAIM',
        'this claim was inherited from a restored backup; the original deployment may still hold it: confirm the original is stopped',
      );
    if (rec.outboundTxHash) {
      let found: TxLookup;
      try {
        found = await lookupTransaction(this.horizon, rec.outboundTxHash);
      } catch (e) {
        return deny('LEDGER_UNREADABLE', (e as Error).message);
      }
      if (found.found && found.successful) return deny('PAYOUT_ON_LEDGER', rec.outboundTxHash);
      if (!found.found) {
        const dead = await this.envelopeExpired(rec);
        if (dead === 'unknown') return deny('LEDGER_UNREADABLE', 'cannot read ledger time');
        if (dead !== 'expired') return deny('ENVELOPE_STILL_VALID', rec.outboundTxHash);
      }
    }
    const payload = JSON.parse(rec.immutablePayload as string) as PayoutPayload;
    const prior = await this.priorPayoutOnLedger(payload, null);
    if (prior.status === 'found') return deny('PAYOUT_ON_LEDGER', prior.txHash);
    if (prior.status === 'unknown') return deny('PAYOUT_HISTORY_UNREADABLE', prior.detail);

    if (o.manual) {
      if (!store.recordClaimRelease(intentId, actor, { mode: 'manual', note: trimmed }))
        return deny('CONCURRENT_CHANGE');
      return { ok: true, mode: 'manual', idempotent: false };
    }
    if (!canRelease(this.provider))
      return deny(
        'MANUAL_RELEASE_REQUIRED',
        `${this.provider.scope} offers no claim release; release it at the provider, then record it with --manual`,
      );
    const r = await this.provider.releaseClaim(intentId, Store.claimKeyOf(rec), trimmed);
    if (!r.ok) {
      if (r.snapshot) store.upsertIntentSnapshot(r.snapshot);
      return deny(r.code === 'NOT_FOUND' ? 'PROVIDER_STATE_CHANGED' : r.code, r.snapshot?.providerState);
    }
    store.upsertIntentSnapshot(r.snapshot);
    if (
      !store.recordClaimRelease(intentId, actor, {
        mode: 'provider',
        note: trimmed,
        providerVersion: r.snapshot.providerVersion,
      })
    )
      return deny('CONCURRENT_CHANGE');
    return { ok: true, mode: 'provider', idempotent: r.idempotent };
  }

  /** Release finding E hook: true when this recovery's approval came from a database restored from a backup. */
  private inheritedFromBackup(rec: RecoveryRow): boolean {
    return rec.ownerEpoch < this.store.deploymentEpoch() && rec.takeoverClaimKey === null;
  }
}

/** Why a claim release was refused; nothing was changed at the provider or here. */
export type ReleaseDenial =
  | 'NO_RECOVERY'
  | 'NOT_CLOSED'
  | 'NO_CLAIM_HELD'
  | 'ALREADY_RELEASED'
  | 'PAYOUT_ON_LEDGER'
  | 'ENVELOPE_STILL_VALID'
  | 'LEDGER_UNREADABLE'
  | 'PAYOUT_HISTORY_UNREADABLE'
  | 'INHERITED_CLAIM'
  | 'MANUAL_RELEASE_REQUIRED'
  | 'CLAIM_MISMATCH'
  | 'PROVIDER_STATE_CHANGED'
  | 'PROVIDER_UNAVAILABLE'
  | 'CONCURRENT_CHANGE'
  | 'INVALID_NOTE';

export interface PayoutPayload {
  kind: 'testnet-payout-proxy';
  version: 1;
  network: 'testnet';
  from: string;
  to: string;
  asset: { type: 'native' };
  amountStroops: string | number | bigint;
  memoText: string;
  intentId: string;
  operationId: string;
  incomingTxHash: string | null;
  idempotencyKey: string;
  /** absent in approvals before 2026-12-21, which claimed with the recovery key */
  claimKey?: string;
  providerVersion: number;
  evidenceDigest: string | null;
  approvedBy: string;
  /** absent only in approvals written before 2026-12-21 */
  policyDigest?: string;
  coverage?: { complete: boolean; toCursor: string | null; latestLedger: number; observedAt: string } | null;
  notAfter?: string;
}

export type { IntentRecord };
export const payloadHash = (p: unknown): string => canonicalJson(p);
