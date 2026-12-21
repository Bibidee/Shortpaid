// Loaders for the saved evidence bundle served next to the site (read-only static files).
export interface ManifestRun {
  run_id: string;
  batch: 'spike' | 'frozen' | 'holdout';
  counted: boolean;
  mode: string;
  provider: string;
  code_commit: string;
  working_tree_dirty: boolean;
  started_utc: string;
  finished_utc: string;
  summary: {
    cases: number;
    eligible_missed: number;
    detection_tp: number;
    healthy_controls: number;
    healthy_false_proposals: number;
    invalid_or_ambiguous: number;
    invalid_refused: number;
    recoveries_confirmed: number;
    duplicate_payouts: number;
    time_to_flag_s: { median: number; worst: number; all: number[] } | null;
    failed_cases: string[];
  };
  files: { path: string; sha256: string; bytes: number }[];
}
export interface Manifest {
  schema: string;
  network: string;
  honesty: { provider: string; payout: string; verification: string };
  runs: ManifestRun[];
  crash_runs: {
    run_id: string;
    code_commit: string;
    all_pass: boolean;
    total_payout_payments_on_chain: number;
    cases: {
      case: string;
      crash_point: string;
      state_after_crash: string | null;
      final_state: string | null;
      outbound_tx_hash: string | null;
      expected_amount: string;
    }[];
  }[];
  mutation: { commit: string; mutants: number; caught: number; survived: number } | null;
  anchor_runs?: {
    run_id: string;
    protocol: string;
    code_commit: string;
    anchor: string;
    all_pass: boolean;
    metrics: {
      cases: number;
      healthy_untouched: number;
      healthy_cases: number;
      refused_for_review: number;
      proposals: number;
      genuine_anchor_misses: number;
      anchor_claims_consistent: number;
      anchor_claims_inconsistent: number;
      xlm_spent: number;
    };
    latency_ms_until_anchor_left_pending: { case: string; ms: number | null; status: string | null }[];
  }[];
  receipt_runs?: ReceiptRun[];
}

export interface ReceiptRun {
  run_id: string;
  code_commit: string;
  receipt_schema: string;
  disposition: string;
  customer_tx: string | null;
  payout_tx: string | null;
  verification_exit_code: number;
  doctored_copy_exit_code: number;
  refusals: { case: string; result: string; pass: boolean }[];
  pass: boolean;
  how_to_check: string;
}

export interface AnchorCase {
  case: string;
  anchor_transaction_id: string;
  anchor_status_final: string;
  anchor_stellar_transaction_id: string | null;
  payments: { caseId: string; hash: string; amount: string; memo: string; at: string }[];
  expected: { classification: string; reason: string | null };
  verdict: { classification: string; reason: string | null; proposal: boolean; operationIds: string[] };
  anchor_claim_check: { result: string };
  pass: boolean;
  anchor_record_raw: {
    withdraw_anchor_account: string;
    withdraw_memo: string;
    withdraw_memo_type: string;
    amount_in: string;
    status: string;
  };
}
export interface AnchorRun {
  run_id: string;
  anchor: { home_domain: string; signing_key: string };
  user_account: string;
  git_revision: string;
  final_reading_utc: string;
  all_pass: boolean;
  results: AnchorCase[];
}
export const loadAnchorRun = (id: string) => getJson<AnchorRun>(`anchor/${id}/run.json`);

export interface CaseRecord {
  case: string;
  kind: string;
  intent_id: string;
  memo: string;
  expected_amount: string;
  expected: { classification: string; reason: string | null; recovery: boolean; never_proposal: boolean };
  actual: { classification: string; reason: string | null; matched_operation_id: string | null };
  customer_tx: { hash: string; ledger: number; closed_at: string; horizon: string };
  ground_truth_operation_id: string;
  flagged_at: string | null;
  time_to_flag_s: number | null;
  baseline: { recovered_within_window: boolean; samples: { at: string; state: string; version: number }[] };
  shortpaid_timeline: {
    at: string;
    classification: string;
    reason: string | null;
    proposal: boolean;
    hold: string | null;
  }[];
  recovery: null | {
    state: string;
    approved_by: string;
    approved_at: string;
    outbound_tx_hash: string;
    outbound_horizon: string;
    provider_completed_at: string | null;
    confirmed_outbound_operations_on_chain: number;
  };
  recovery_run: null | { approvals: { ok: boolean; denial?: string }[]; outcome: { status: string } };
  replay: null | {
    secondApproval: { ok: boolean; denial?: string };
    secondExecute: { status: string; txHash?: string };
    secondPropose: { created?: boolean; error?: string };
  };
  pass: Record<string, boolean>;
}
export interface RunJson {
  run_id: string;
  batch: string;
  counted: boolean;
  commit: string;
  network: { passphrase: string };
  parameters: { grace_s: number; window_s: number; payout_cap_xlm: string };
  accounts: { customer: string; receiving: string; payout: string; recipient: string };
  metrics: Record<string, unknown>;
  cases: CaseRecord[];
  operator_probes: Record<string, number>;
  limitations: string[];
}

const base = () => `${import.meta.env.BASE_URL}evidence`;
async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(`${base()}/${path}`);
  if (!r.ok) throw new Error(`could not load ${path} (${r.status})`);
  return (await r.json()) as T;
}
export const loadManifest = () => getJson<Manifest>('manifest.json');
export const loadRun = (id: string) => getJson<RunJson>(`runs/${id}/run.json`);
export const loadRaw = <T = unknown>(id: string, file: string) => getJson<T>(`runs/${id}/raw/${file}`);
export const loadAudit = (id: string) =>
  getJson<
    { id: number; at: string; actor: string; event: string; intentId: string | null; details: unknown }[]
  >(`runs/${id}/audit.json`);

export const HORIZON = 'https://horizon-testnet.stellar.org';
export const txUrl = (h: string) => `${HORIZON}/transactions/${h}`;
export const short = (h: string, n = 10) => (h.length > n * 2 ? `${h.slice(0, n)}…${h.slice(-4)}` : h);
