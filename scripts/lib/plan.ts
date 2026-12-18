// Batch compositions. These are the FROZEN live batches of docs/validation.md §6 (and an exploratory spike).
export type CaseKind = 'healthy' | 'missed' | 'delayed' | 'multiop' | 'adverse_memo' | 'adverse_amount';

export interface PlanCase {
  id: string;
  kind: CaseKind;
  /** expected intent amount in XLM (decimal string, <= 7 digits) */
  amount: string;
  /** multiop only: extra operation amount in the same transaction */
  extra?: string;
}

export interface Plan {
  batch: 'spike' | 'frozen' | 'holdout';
  exploratory: boolean;
  cases: PlanCase[];
}

export const PLANS: Record<string, Plan> = {
  spike: {
    batch: 'spike',
    exploratory: true,
    cases: [
      { id: 'S1', kind: 'healthy', amount: '1.0000000' },
      { id: 'S2', kind: 'missed', amount: '1.5000000' },
      { id: 'S3', kind: 'adverse_memo', amount: '0.5000000' },
    ],
  },
  frozen: {
    batch: 'frozen',
    exploratory: false,
    cases: [
      { id: 'F-H1', kind: 'healthy', amount: '1.0000000' },
      { id: 'F-H2', kind: 'healthy', amount: '2.5000000' },
      { id: 'F-H3', kind: 'healthy', amount: '4.0000000' },
      { id: 'F-M1', kind: 'missed', amount: '1.5000000' },
      { id: 'F-M2', kind: 'missed', amount: '3.0000000' },
      { id: 'F-M3', kind: 'missed', amount: '2.0000000' },
      { id: 'F-D1', kind: 'delayed', amount: '1.2500000' },
      { id: 'F-X1', kind: 'multiop', amount: '0.5000000', extra: '0.7500000' },
      { id: 'F-A1', kind: 'adverse_memo', amount: '1.0000000' },
      { id: 'F-A2', kind: 'adverse_amount', amount: '2.0000000' },
    ],
  },
  holdout: {
    batch: 'holdout',
    exploratory: false,
    cases: [
      { id: 'H-M1', kind: 'missed', amount: '6.1234567' },
      { id: 'H-M2', kind: 'missed', amount: '0.5000000' },
      { id: 'H-M3', kind: 'missed', amount: '2.7182818' },
      { id: 'H-H1', kind: 'healthy', amount: '0.7500000' },
      { id: 'H-H2', kind: 'healthy', amount: '3.3333333' },
      { id: 'H-H3', kind: 'healthy', amount: '5.0000000' },
    ],
  },
};

/** Frozen expectations (authored from the spec, not from results). */
export function expectedFor(c: PlanCase): {
  classification: string;
  reason: string | null;
  recover: boolean;
  neverProposal: boolean;
} {
  switch (c.kind) {
    case 'healthy':
    case 'delayed':
      return { classification: 'ALREADY_PROCESSED', reason: null, recover: false, neverProposal: true };
    case 'missed':
    case 'multiop':
      return { classification: 'MATCHED', reason: null, recover: true, neverProposal: false };
    case 'adverse_memo':
      return { classification: 'REVIEW', reason: 'MEMO_MISMATCH', recover: false, neverProposal: true };
    case 'adverse_amount':
      return { classification: 'REVIEW', reason: 'AMOUNT_MISMATCH', recover: false, neverProposal: true };
  }
}
