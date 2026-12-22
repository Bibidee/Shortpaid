// The canonical exception report (schema shortpaid.exception-report/1): what Shortpaid observed about one payment
// obligation, why it reached its finding, and what it cannot establish. Useful without the Shortpaid frontend.
import {
  canonicalJson,
  matcherPolicy,
  policyDigest,
  recoveryEligibility,
  sha256Hex,
  type Asset,
  type DetectionPolicy,
  type LedgerOperation,
  type Memo,
  type Network,
  type Verdict,
} from '@shortpaid/core';

export const REPORT_SCHEMA = 'shortpaid.exception-report/1';
const REPORT_ID_DOMAIN = 'shortpaid:exception-report:v1';

/** What the integrated provider lets Shortpaid do. Read-only providers list only observation capabilities. */
export type ProviderCapability =
  | 'observe.list' // enumerate records
  | 'observe.get' // read one record
  | 'observe.version' // records carry a monotonic version
  | 'resolve.claim' // atomic recovery claim on an exact version
  | 'resolve.acknowledge' // durable completion acknowledgement
  | 'resolve.signed-acknowledgement' // the acknowledgement is signed by the provider
  | 'resolve.release'; // a claim can be released, by its holder only, while nothing was paid (release finding D1)

export type RecommendedAction =
  | 'NONE'
  | 'WAIT'
  | 'WAIT_FOR_GRACE'
  | 'REFRESH_EVIDENCE'
  | 'OPERATOR_REVIEW'
  | 'ESCALATE_TO_PROVIDER'
  | 'PROPOSE_RECOVERY';

export interface ReportInput {
  providerScope: string;
  network: Network;
  /** fields that identify the customer/obligation inside the provider; kept private by default */
  privateRefs: { intentId: string; externalId: string; recipient: string };
  expected: {
    asset: Asset;
    amountStroops: bigint;
    destination: string;
    memo: Memo;
    createdAt: string;
    expiryAt: string;
  };
  provider: {
    state: string;
    version: number;
    observedAt: string | null;
    currentInThisRefresh: boolean;
    /** set when the records were imported from an export: the time the provider produced them */
    snapshotAt?: string;
  };
  verdict: Pick<
    Verdict,
    'classification' | 'reason' | 'hold' | 'proposal' | 'operationIds' | 'evidenceDigest' | 'policyVersion'
  >;
  candidates: (LedgerOperation & { ledger?: number })[];
  coverage: { complete: boolean; latestLedger: number; toCursor: string | null; observedAt: string } | null;
  policy: DetectionPolicy;
  capabilities: ProviderCapability[];
  /** state of a recovery already recorded for this obligation, if any (a live one rules out proposing again) */
  recoveryState?: string;
  generatedAt: string;
}

export interface ExceptionReport {
  schema: typeof REPORT_SCHEMA;
  reportId: string;
  scope: { providerScope: string; network: Network };
  obligation: { expected: ReportInput['expected']; privateRefs: ReportInput['privateRefs'] };
  provider: ReportInput['provider'];
  ledger: {
    coverage: ReportInput['coverage'];
    candidates: {
      operationId: string;
      txHash: string;
      ledger: number | null;
      type: string;
      success: boolean;
      source: string;
      destination: string;
      asset: Asset;
      amountStroops: bigint;
      memo: Memo;
      closedAt: string;
    }[];
  };
  finding: ReportInput['verdict'] & { policy: DetectionPolicy; policyDigest: string };
  resolution: {
    capabilities: ProviderCapability[];
    recommendedAction: RecommendedAction;
    why: string;
    recoveryState?: string;
  };
  uncertainty: string[];
  generatedAt: string;
}

function recommend(i: ReportInput): { action: RecommendedAction; why: string } {
  const v = i.verdict;
  if (i.recoveryState && i.recoveryState !== 'REVOKED')
    return i.recoveryState === 'REVIEW'
      ? { action: 'OPERATOR_REVIEW', why: 'the recovery for this obligation stopped for review' }
      : {
          action: 'NONE',
          why: `a recovery for this obligation already exists (${i.recoveryState}); never propose another`,
        };
  switch (v.classification) {
    case 'ALREADY_PROCESSED':
      return { action: 'NONE', why: 'the provider record already reflects the payment' };
    case 'WAITING':
      return { action: 'WAIT', why: 'no payment for this obligation is on the covered ledger range' };
    case 'INCONCLUSIVE':
      return { action: 'REFRESH_EVIDENCE', why: `evidence is not sufficient: ${v.reason}` };
    case 'REVIEW':
      return { action: 'OPERATOR_REVIEW', why: `no automated decision is possible: ${v.reason}` };
    case 'MATCHED': {
      if (!v.proposal) return { action: 'WAIT_FOR_GRACE', why: 'inside the provider-specific grace window' };
      const refusal = recoveryEligibility(i.policy, { providerScope: i.providerScope, network: i.network });
      if (refusal)
        return {
          action: 'ESCALATE_TO_PROVIDER',
          why: `detection policy cannot support recovery: ${refusal}`,
        };
      if (!i.capabilities.includes('resolve.claim'))
        return {
          action: 'ESCALATE_TO_PROVIDER',
          why: 'the provider offers no recovery claim; hand this report to the provider to reprocess the payment',
        };
      return {
        action: 'PROPOSE_RECOVERY',
        why: 'matched, past grace, provider still unresolved, claim available',
      };
    }
  }
}

function uncertaintyOf(i: ReportInput): string[] {
  const u: string[] = [];
  if (!i.coverage) u.push('the ledger range covered by this report is not recorded');
  else if (!i.coverage.complete) u.push('the last ledger scan did not reach the end of the account feed');
  if (i.provider.snapshotAt)
    u.push(
      `the provider record was imported from an export made at ${i.provider.snapshotAt}; it is not a live reading and the provider may have processed the payment since`,
    );
  if (!i.provider.currentInThisRefresh)
    u.push('the provider record was not confirmed in the latest refresh; it may be out of date');
  if (i.verdict.policyVersion !== matcherPolicy(i.policy).version)
    u.push('the finding was computed under a different detection policy than the one attached');
  if (i.policy.calibration === null) u.push('the detection policy is not calibrated for this provider');
  if (i.verdict.classification === 'MATCHED')
    u.push('a grace window is a detection policy, not a guarantee that the provider will not process later');
  u.push('ledger facts are public and re-checkable; the provider record is the provider’s statement only');
  return u;
}

function idOf(domain: string, body: unknown): string {
  return sha256Hex(`${domain}\n${canonicalJson(body)}`);
}

export function buildExceptionReport(i: ReportInput): ExceptionReport {
  const { action, why } = recommend(i);
  const body: Omit<ExceptionReport, 'reportId'> = {
    schema: REPORT_SCHEMA,
    scope: { providerScope: i.providerScope, network: i.network },
    obligation: { expected: i.expected, privateRefs: i.privateRefs },
    provider: i.provider,
    ledger: {
      coverage: i.coverage,
      candidates: i.candidates.map((o) => ({
        operationId: o.operationId,
        txHash: o.txHash,
        ledger: o.ledger ?? null,
        type: o.type,
        success: o.success,
        source: o.source,
        destination: o.destination,
        asset: o.asset,
        amountStroops: o.amountStroops,
        memo: o.memo,
        closedAt: o.closedAt,
      })),
    },
    finding: {
      ...i.verdict,
      policy: i.policy,
      policyDigest: policyDigest(i.policy),
    },
    resolution: {
      capabilities: [...i.capabilities].sort(),
      recommendedAction: action,
      why,
      ...(i.recoveryState ? { recoveryState: i.recoveryState } : {}),
    },
    uncertainty: uncertaintyOf(i),
    generatedAt: i.generatedAt,
  };
  return { reportId: idOf(REPORT_ID_DOMAIN, body), ...body };
}

/** Recompute a report's id from its body; false means the report was changed after it was issued. */
export function reportIdValid(r: ExceptionReport): boolean {
  const { reportId, ...body } = r;
  return idOf(REPORT_ID_DOMAIN, body) === reportId;
}

/**
 * A shareable projection, built from an allowlist: only the fields named below are copied, so a field added to the
 * report later stays private until it is added here on purpose. The customer-identifying references are replaced by
 * salted commitments; the salts stay with the issuer and can be disclosed one field at a time. Salts are 32 random
 * bytes, so a commitment to a low-entropy value (an external id, an account) cannot be recovered by guessing.
 * Everything that remains is either public on the ledger (accounts, memos, amounts, hashes) or Shortpaid's finding.
 */
export const SHARED_SCHEMA = 'shortpaid.exception-report.shared/1';

export interface SharedReport {
  schema: typeof SHARED_SCHEMA;
  /** the full report's id: a holder of the private report can confirm both describe the same report */
  sourceReportId: string;
  scope: ExceptionReport['scope'];
  obligation: { expected: ReportInput['expected']; privateRefCommitments: Record<string, string> };
  provider: { state: string; version: number; currentInThisRefresh: boolean; snapshotAt?: string };
  ledger: ExceptionReport['ledger'];
  finding: {
    classification: ExceptionReport['finding']['classification'];
    reason: ExceptionReport['finding']['reason'];
    hold: ExceptionReport['finding']['hold'];
    proposal: boolean;
    operationIds: string[];
    evidenceDigest: string | null;
    policyVersion: string;
    policyDigest: string;
  };
  resolution: ExceptionReport['resolution'];
  uncertainty: string[];
  generatedAt: string;
}

export function commit(value: string, saltHex: string): string {
  return sha256Hex(`shortpaid:commitment:v1\n${saltHex}\n${value}`);
}

export function shareReport(
  r: ExceptionReport,
  randomBytes: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n)),
): { shared: SharedReport; salts: Record<string, string> } {
  const salts: Record<string, string> = {};
  const commitments: Record<string, string> = {};
  for (const k of ['intentId', 'externalId', 'recipient'] as const) {
    const salt = Buffer.from(randomBytes(32)).toString('hex');
    salts[k] = salt;
    commitments[k] = commit(r.obligation.privateRefs[k], salt);
  }
  const e = r.obligation.expected;
  const f = r.finding;
  return {
    shared: {
      schema: SHARED_SCHEMA,
      sourceReportId: r.reportId,
      scope: { providerScope: r.scope.providerScope, network: r.scope.network },
      obligation: {
        expected: {
          asset: e.asset,
          amountStroops: e.amountStroops,
          destination: e.destination,
          memo: e.memo,
          createdAt: e.createdAt,
          expiryAt: e.expiryAt,
        },
        privateRefCommitments: commitments,
      },
      provider: {
        state: r.provider.state,
        version: r.provider.version,
        currentInThisRefresh: r.provider.currentInThisRefresh,
        ...(r.provider.snapshotAt ? { snapshotAt: r.provider.snapshotAt } : {}),
      },
      ledger: {
        coverage: r.ledger.coverage && {
          complete: r.ledger.coverage.complete,
          latestLedger: r.ledger.coverage.latestLedger,
          toCursor: r.ledger.coverage.toCursor,
          observedAt: r.ledger.coverage.observedAt,
        },
        candidates: r.ledger.candidates.map((c) => ({
          operationId: c.operationId,
          txHash: c.txHash,
          ledger: c.ledger,
          type: c.type,
          success: c.success,
          source: c.source,
          destination: c.destination,
          asset: c.asset,
          amountStroops: c.amountStroops,
          memo: c.memo,
          closedAt: c.closedAt,
        })),
      },
      finding: {
        classification: f.classification,
        reason: f.reason,
        hold: f.hold,
        proposal: f.proposal,
        operationIds: [...f.operationIds],
        evidenceDigest: f.evidenceDigest,
        policyVersion: f.policyVersion,
        policyDigest: f.policyDigest,
      },
      resolution: {
        capabilities: [...r.resolution.capabilities],
        recommendedAction: r.resolution.recommendedAction,
        why: r.resolution.why,
        ...(r.resolution.recoveryState ? { recoveryState: r.resolution.recoveryState } : {}),
      },
      uncertainty: [...r.uncertainty],
      generatedAt: r.generatedAt,
    },
    salts,
  };
}

/** Check a disclosed field against the shared report's commitment. */
export function openCommitment(shared: SharedReport, field: string, value: string, saltHex: string): boolean {
  const c = shared.obligation.privateRefCommitments[field];
  return c !== undefined && commit(value, saltHex) === c;
}
