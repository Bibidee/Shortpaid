/**
 * FROZEN matcher acceptance cases (protocol SP-VAL-1, frozen 2026-12-18).
 *
 * Expected values below are authored from the specification, NOT derived from the matcher.
 * This file deliberately imports nothing from packages/core. All identifiers are synthetic.
 * Changing any expectation requires a dated entry in docs/validation.md ("Change log") and a
 * refreshed docs/validation.lock; tests/frozen.test.ts fails otherwise.
 *
 * Time model: grace G = 30 s measured from the operation's ledger close time.
 * "Elapsed" means now - closed_at >= G (boundary inclusive).
 */

export const GRACE_SECONDS = 30;

const T0 = Date.parse('2026-12-18T10:00:00Z');
export const at = (offsetSeconds: number): string => new Date(T0 + offsetSeconds * 1000).toISOString();

const DEST = 'GANCHORRECEIVINGACCOUNTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER_DEST = 'GSOMEOTHERACCOUNTBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const SENDER = 'GCUSTOMERSENDERACCOUNTCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const RECIPIENT = 'GRECIPIENTTESTACCOUNTDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
const ISSUER_A = 'GISSUERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ISSUER_B = 'GISSUERBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const MUXED = 'MAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HASH_HEX = 'ab'.repeat(32);
const HASH_B64 = 'q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s=';

export type Asset = { type: 'native' } | { type: 'credit_alphanum4' | 'credit_alphanum12'; code: string; issuer: string };
export type Memo = { type: 'none' | 'text' | 'id' | 'hash' | 'return'; value: string };

export interface CaseIntent {
  id: string;
  external_id: string;
  network: 'testnet' | 'public';
  asset: Asset;
  destination: string;
  memo: Memo;
  amount: string;
  created_at: string;
  expiry_at: string;
  recipient: string;
}
export interface CaseOp {
  id: string;
  tx_hash: string;
  network: 'testnet' | 'public';
  type: string;
  source: string;
  destination: string;
  asset: Asset;
  amount: string;
  memo: Memo;
  success: boolean;
  closed_at: string;
}
export interface Expected {
  classification: 'WAITING' | 'MATCHED' | 'REVIEW' | 'INCONCLUSIVE' | 'ALREADY_PROCESSED';
  reason: string | null;
  proposal: boolean;
  hold: 'WITHIN_GRACE' | null;
  operation_ids: string[];
}
export interface Case {
  id: string;
  group: 'healthy' | 'missed' | 'delayed' | 'adverse' | 'canonical' | 'inconclusive' | 'ambiguity';
  title: string;
  intents: CaseIntent[];
  ops: CaseOp[];
  now: string;
  provider: Record<string, { state: string; version: number }>;
  ledger: 'ok' | 'timeout' | 'cursor_reset';
  expected: Record<string, Expected>;
}

const intent = (o: Partial<CaseIntent> = {}): CaseIntent => ({
  id: 'I1',
  external_id: 'ext-1',
  network: 'testnet',
  asset: { type: 'native' },
  destination: DEST,
  memo: { type: 'text', value: 'sp-0001' },
  amount: '10.0000000',
  created_at: at(0),
  expiry_at: at(3600),
  recipient: RECIPIENT,
  ...o,
});
const op = (o: Partial<CaseOp> = {}): CaseOp => ({
  id: 'OP1',
  tx_hash: 'tx1',
  network: 'testnet',
  type: 'payment',
  source: SENDER,
  destination: DEST,
  asset: { type: 'native' },
  amount: '10.0000000',
  memo: { type: 'text', value: 'sp-0001' },
  success: true,
  closed_at: at(60),
  ...o,
});
const pending = { I1: { state: 'pending_sender', version: 1 } };
const exp = (e: Partial<Expected> & Pick<Expected, 'classification'>): Expected => ({
  reason: null,
  proposal: false,
  hold: null,
  operation_ids: [],
  ...e,
});
const mk = (
  id: string,
  group: Case['group'],
  title: string,
  p: Partial<Case> & Pick<Case, 'expected'>,
): Case => ({
  id,
  group,
  title,
  intents: [intent()],
  ops: [op()],
  now: at(60 + 31),
  provider: pending,
  ledger: 'ok',
  ...p,
});
const review = (reason: string, ops: string[] = ['OP1']) =>
  ({ I1: exp({ classification: 'REVIEW', reason, operation_ids: ops }) }) as Record<string, Expected>;

export const CASES: Case[] = [
  mk('L01', 'healthy', 'Healthy payment, provider callback worked (pending_receiver)', {
    provider: { I1: { state: 'pending_receiver', version: 2 } },
    expected: { I1: exp({ classification: 'ALREADY_PROCESSED', operation_ids: ['OP1'] }) },
  }),
  mk('L01b', 'healthy', 'Healthy payment, provider already completed', {
    provider: { I1: { state: 'completed', version: 3 } },
    expected: { I1: exp({ classification: 'ALREADY_PROCESSED', operation_ids: ['OP1'] }) },
  }),
  mk('L02', 'missed', 'Callback omitted; grace elapsed -> proposal', {
    expected: { I1: exp({ classification: 'MATCHED', proposal: true, operation_ids: ['OP1'] }) },
  }),
  mk('L03', 'delayed', 'Callback not yet seen, inside grace (10 s) -> hold, no proposal', {
    now: at(60 + 10),
    expected: { I1: exp({ classification: 'MATCHED', hold: 'WITHIN_GRACE', operation_ids: ['OP1'] }) },
  }),
  mk('L03b', 'delayed', 'One second before the grace boundary (29 s) -> still held', {
    now: at(60 + 29),
    expected: { I1: exp({ classification: 'MATCHED', hold: 'WITHIN_GRACE', operation_ids: ['OP1'] }) },
  }),
  mk('L04', 'missed', 'Exactly at the grace boundary (30 s) -> proposal (inclusive)', {
    now: at(60 + 30),
    expected: { I1: exp({ classification: 'MATCHED', proposal: true, operation_ids: ['OP1'] }) },
  }),
  mk('L05', 'delayed', 'Delayed callback arrives inside window -> already processed, no stale proposal', {
    now: at(60 + 10),
    provider: { I1: { state: 'pending_receiver', version: 2 } },
    expected: { I1: exp({ classification: 'ALREADY_PROCESSED', operation_ids: ['OP1'] }) },
  }),
  mk('L06', 'delayed', 'Provider self-recovers after grace elapsed -> stale proposal suppressed', {
    provider: { I1: { state: 'completed', version: 4 } },
    expected: { I1: exp({ classification: 'ALREADY_PROCESSED', operation_ids: ['OP1'] }) },
  }),
  mk('L07', 'healthy', 'No payment observed yet', {
    ops: [],
    expected: { I1: exp({ classification: 'WAITING' }) },
  }),
  mk('L08', 'adverse', 'Wrong destination', {
    ops: [op({ destination: OTHER_DEST })],
    expected: review('DESTINATION_MISMATCH'),
  }),
  mk('L09', 'adverse', 'Underpayment by 1 stroop', {
    ops: [op({ amount: '9.9999999' })],
    expected: review('AMOUNT_MISMATCH'),
  }),
  mk('L10', 'adverse', 'Overpayment by 1 stroop', {
    ops: [op({ amount: '10.0000001' })],
    expected: review('AMOUNT_MISMATCH'),
  }),
  mk('L11', 'adverse', 'Issued asset with wrong issuer', {
    intents: [intent({ asset: { type: 'credit_alphanum4', code: 'USDC', issuer: ISSUER_A } })],
    ops: [op({ asset: { type: 'credit_alphanum4', code: 'USDC', issuer: ISSUER_B } })],
    expected: review('ASSET_MISMATCH'),
  }),
  mk('L12', 'adverse', 'Issued asset coded "XLM" must not satisfy native XLM', {
    ops: [op({ asset: { type: 'credit_alphanum4', code: 'XLM', issuer: ISSUER_A } })],
    expected: review('ASSET_MISMATCH'),
  }),
  mk('L13', 'adverse', 'Memo type differs (text "123" vs id 123)', {
    intents: [intent({ memo: { type: 'text', value: '123' } })],
    ops: [op({ memo: { type: 'id', value: '123' } })],
    expected: review('MEMO_MISMATCH'),
  }),
  mk('L14', 'adverse', 'Memo value differs', {
    ops: [op({ memo: { type: 'text', value: 'sp-9999' } })],
    expected: review('MEMO_MISMATCH'),
  }),
  mk('L14b', 'adverse', 'Payment carries no memo', {
    ops: [op({ memo: { type: 'none', value: '' } })],
    expected: review('MEMO_MISMATCH'),
  }),
  mk('L15', 'adverse', 'Evidence from a different network', {
    ops: [op({ network: 'public' })],
    expected: review('NETWORK_MISMATCH'),
  }),
  mk('L16', 'adverse', 'Only candidate is in a failed transaction -> no receipt', {
    ops: [op({ success: false })],
    expected: { I1: exp({ classification: 'WAITING' }) },
  }),
  mk('L17', 'adverse', 'Payment closed before the intent existed', {
    intents: [intent({ created_at: at(100), expiry_at: at(3700) })],
    ops: [op({ closed_at: at(60) })],
    now: at(60 + 31 + 200),
    expected: review('OUTSIDE_WINDOW'),
  }),
  mk('L18', 'adverse', 'Payment closed after the intent expired', {
    intents: [intent({ expiry_at: at(50) })],
    ops: [op({ closed_at: at(60) })],
    expected: review('OUTSIDE_WINDOW'),
  }),
  mk('L19', 'adverse', 'Unsupported operation type (path payment)', {
    ops: [op({ type: 'path_payment_strict_receive' })],
    expected: review('UNSUPPORTED_OPERATION'),
  }),
  mk('L20', 'adverse', 'Muxed destination is flagged unsupported', {
    ops: [op({ destination: MUXED })],
    expected: review('UNSUPPORTED_MUXED'),
  }),
  mk('L21', 'ambiguity', 'Two payments each satisfy one intent (one-to-many)', {
    ops: [op({ id: 'OP1', tx_hash: 'tx1' }), op({ id: 'OP2', tx_hash: 'tx2', closed_at: at(65) })],
    expected: review('AMBIGUOUS_ONE_TO_MANY', ['OP1', 'OP2']),
  }),
  mk('L22', 'ambiguity', 'One payment satisfies two intents (many-to-one)', {
    intents: [intent({ id: 'I1', external_id: 'ext-1' }), intent({ id: 'I2', external_id: 'ext-2' })],
    provider: { I1: { state: 'pending_sender', version: 1 }, I2: { state: 'pending_sender', version: 1 } },
    expected: {
      I1: exp({ classification: 'REVIEW', reason: 'AMBIGUOUS_MANY_TO_ONE', operation_ids: ['OP1'] }),
      I2: exp({ classification: 'REVIEW', reason: 'AMBIGUOUS_MANY_TO_ONE', operation_ids: ['OP1'] }),
    },
  }),
  mk('L23', 'ambiguity', 'Two operations in one transaction map to two intents without double consumption', {
    intents: [
      intent({ id: 'I1', external_id: 'ext-1', amount: '5.0000000' }),
      intent({ id: 'I2', external_id: 'ext-2', amount: '7.0000000' }),
    ],
    ops: [
      op({ id: 'OP1', tx_hash: 'txBatch', amount: '5.0000000' }),
      op({ id: 'OP2', tx_hash: 'txBatch', amount: '7.0000000' }),
    ],
    provider: { I1: { state: 'pending_sender', version: 1 }, I2: { state: 'pending_sender', version: 1 } },
    expected: {
      I1: exp({ classification: 'MATCHED', proposal: true, operation_ids: ['OP1'] }),
      I2: exp({ classification: 'MATCHED', proposal: true, operation_ids: ['OP2'] }),
    },
  }),
  mk('L24', 'canonical', 'Same operation listed twice (repeated scan) is one match', {
    ops: [op(), op()],
    expected: { I1: exp({ classification: 'MATCHED', proposal: true, operation_ids: ['OP1'] }) },
  }),
  mk('L25a', 'canonical', 'Memo id with leading zeros is canonically equal ("007" == 7)', {
    intents: [intent({ memo: { type: 'id', value: '007' } })],
    ops: [op({ memo: { type: 'id', value: '7' } })],
    expected: { I1: exp({ classification: 'MATCHED', proposal: true, operation_ids: ['OP1'] }) },
  }),
  mk('L25b', 'canonical', 'Hash memo: upper-case hex vs base64 encodes the same 32 bytes', {
    intents: [intent({ memo: { type: 'hash', value: HASH_HEX.toUpperCase() } })],
    ops: [op({ memo: { type: 'hash', value: HASH_B64 } })],
    expected: { I1: exp({ classification: 'MATCHED', proposal: true, operation_ids: ['OP1'] }) },
  }),
  mk('L25c', 'canonical', 'Text memo is compared exactly (no case folding)', {
    ops: [op({ memo: { type: 'text', value: 'SP-0001' } })],
    expected: review('MEMO_MISMATCH'),
  }),
  mk('L26', 'canonical', 'Meaningful change: expected amount differs by one stroop -> refusal', {
    intents: [intent({ amount: '10.0000001' })],
    expected: review('AMOUNT_MISMATCH'),
  }),
  mk('L27', 'canonical', 'Meaningful change: expected issuer changed -> refusal', {
    intents: [intent({ asset: { type: 'credit_alphanum4', code: 'USDC', issuer: ISSUER_B } })],
    ops: [op({ asset: { type: 'credit_alphanum4', code: 'USDC', issuer: ISSUER_A } })],
    expected: review('ASSET_MISMATCH'),
  }),
  mk('L28', 'adverse', 'Provider expired the intent but the chain shows receipt -> never auto-recover', {
    provider: { I1: { state: 'expired', version: 5 } },
    expected: review('PROVIDER_STATE_NOT_RECOVERABLE'),
  }),
  mk('L29', 'adverse', 'Provider in error state -> never auto-recover', {
    provider: { I1: { state: 'error', version: 5 } },
    expected: review('PROVIDER_STATE_NOT_RECOVERABLE'),
  }),
  mk('L30', 'inconclusive', 'Unknown provider state string', {
    provider: { I1: { state: 'weird_new_state', version: 5 } },
    expected: { I1: exp({ classification: 'INCONCLUSIVE', reason: 'PROVIDER_STATE_UNKNOWN', operation_ids: ['OP1'] }) },
  }),
  mk('L31', 'inconclusive', 'Provider unavailable (no record) -> inconclusive, never proposal', {
    provider: {},
    expected: { I1: exp({ classification: 'INCONCLUSIVE', reason: 'PROVIDER_UNAVAILABLE', operation_ids: ['OP1'] }) },
  }),
  mk('L32', 'inconclusive', 'Horizon timeout during scan -> inconclusive, no inferred success', {
    ledger: 'timeout',
    expected: { I1: exp({ classification: 'INCONCLUSIVE', reason: 'LEDGER_UNAVAILABLE', operation_ids: ['OP1'] }) },
  }),
  mk('L33', 'inconclusive', 'Ledger cursor inconsistent / reset -> inconclusive', {
    ledger: 'cursor_reset',
    expected: { I1: exp({ classification: 'INCONCLUSIVE', reason: 'LEDGER_CURSOR_INCONSISTENT', operation_ids: ['OP1'] }) },
  }),
  mk('L34', 'adverse', 'Intent without a memo identity cannot be matched safely', {
    intents: [intent({ memo: { type: 'none', value: '' } })],
    ops: [op({ memo: { type: 'none', value: '' } })],
    expected: { I1: exp({ classification: 'REVIEW', reason: 'INTENT_MEMO_REQUIRED' }) },
  }),
  mk('L35', 'adverse', 'Return memo type is not accepted as identity', {
    intents: [intent({ memo: { type: 'return', value: HASH_HEX } })],
    ops: [op({ memo: { type: 'return', value: HASH_HEX } })],
    expected: { I1: exp({ classification: 'REVIEW', reason: 'INTENT_MEMO_REQUIRED' }) },
  }),
];
