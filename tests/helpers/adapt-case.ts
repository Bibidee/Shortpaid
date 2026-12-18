import { parseStroops, type IntentRecord, type LedgerOperation, type ProviderRecord } from '@shortpaid/core';
import type { Case, CaseIntent, CaseOp } from '../fixtures/cases.ts';

export const adaptIntent = (i: CaseIntent): IntentRecord => ({
  id: i.id,
  externalId: i.external_id,
  network: i.network,
  asset: i.asset,
  destination: i.destination,
  memo: i.memo,
  amountStroops: parseStroops(i.amount),
  createdAt: i.created_at,
  expiryAt: i.expiry_at,
  recipient: i.recipient,
});

export const adaptOp = (o: CaseOp): LedgerOperation => ({
  operationId: o.id,
  txHash: o.tx_hash,
  network: o.network,
  type: o.type,
  source: o.source,
  destination: o.destination,
  asset: o.asset,
  amountStroops: parseStroops(o.amount),
  memo: o.memo,
  success: o.success,
  closedAt: o.closed_at,
});

export const adaptProvider = (c: Case): Record<string, ProviderRecord | undefined> => ({ ...c.provider });
