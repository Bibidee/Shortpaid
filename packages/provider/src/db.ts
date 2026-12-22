import { type Db } from '@shortpaid/store';

export function migrateProvider(db: Db): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS provider_intents (
  id TEXT PRIMARY KEY,
  destination TEXT NOT NULL,
  memo TEXT NOT NULL UNIQUE,
  amount_stroops INTEGER NOT NULL CHECK (amount_stroops > 0),
  recipient TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending_sender','pending_receiver','completed','expired','error')),
  version INTEGER NOT NULL DEFAULT 1,
  claim_key TEXT,
  payout_tx_hash TEXT,
  created_at TEXT NOT NULL,
  expiry_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS provider_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_id TEXT NOT NULL REFERENCES provider_intents(id),
  operation_id TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_ms INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','delivered','abandoned','ignored')),
  last_attempt_at TEXT,
  UNIQUE (intent_id, operation_id)
) STRICT;
CREATE TABLE IF NOT EXISTS provider_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  state TEXT NOT NULL,
  at TEXT NOT NULL,
  note TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS provider_released_claims (
  intent_id TEXT NOT NULL REFERENCES provider_intents(id),
  claim_key TEXT NOT NULL,
  released_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (intent_id, claim_key)
) STRICT;
CREATE TABLE IF NOT EXISTS provider_cursor (name TEXT PRIMARY KEY, cursor TEXT NOT NULL) STRICT;
`);
}
