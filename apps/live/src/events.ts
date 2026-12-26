// What a live run tells the page, one JSON object per line. Public facts only: addresses, transaction hashes, amounts
// and plain-word explanations. No event type has a field for a key or a token, and run.ts refuses to send one.

export const LIVE_CASES = ['missed', 'wrong-amount', 'already-paid'] as const;
export type LiveCase = (typeof LIVE_CASES)[number];

export type AccountRole = 'customer' | 'deposit' | 'payout' | 'recipient' | 'provider-payout';

export interface TxLink {
  label: string;
  hash: string;
}

export interface OperatorResult {
  name: 'Operator A' | 'Operator B';
  accepted: boolean;
  /** the product's own answer, for example APPROVED or CONCURRENT_APPROVAL */
  code: string;
  text: string;
  tx?: TxLink;
}

export type LiveEvent =
  | {
      type: 'start';
      runId: string;
      case: LiveCase;
      startedAt: string;
      network: 'testnet';
      /** public addresses of the accounts made for this run */
      accounts: { role: AccountRole; address: string }[];
    }
  | {
      /** a later event with the same id replaces the earlier one */
      type: 'step';
      id: string;
      state: 'doing' | 'done' | 'refused' | 'stopped';
      at: string;
      title: string;
      detail?: string;
      tx?: TxLink;
    }
  | { type: 'countdown'; until: string; seconds: number }
  | { type: 'operators'; id: string; at: string; title: string; results: OperatorResult[] }
  | {
      type: 'result';
      outcome: 'one-payout' | 'sent-to-a-person' | 'already-paid';
      at: string;
      /** payments out of the run's Shortpaid payout account, counted on the ledger after the run */
      payoutsOnLedger: number;
      payoutAccount: string;
      reason: string;
      payout?: TxLink;
      earlier?: { tx: TxLink; amount: string; from: string; at: string };
      /** the signed receipt, and the public keys to check it with */
      receipt?: unknown;
      issuerKey?: string;
      providerKey?: string;
    }
  | { type: 'unavailable'; service: 'Stellar Testnet' | 'Friendbot'; detail: string; payoutPossible: boolean }
  | { type: 'failed'; detail: string; payoutPossible: boolean };
