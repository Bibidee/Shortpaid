import { RECOVERY_STATES, RECOVERY_TRANSITIONS } from '@shortpaid/core';
import type { Db } from './db.ts';

const q = (xs: readonly string[]): string => xs.map((x) => `'${x}'`).join(',');

/** The transition guard is generated from the same table the core state machine uses (one source of truth). */
function transitionTrigger(): string {
  const arms = RECOVERY_STATES.filter((s) => RECOVERY_TRANSITIONS[s].length > 0)
    .map((s) => `(OLD.state = '${s}' AND NEW.state IN (${q(RECOVERY_TRANSITIONS[s])}))`)
    .join(' OR ');
  return `
CREATE TRIGGER recoveries_state_guard BEFORE UPDATE OF state ON recoveries
WHEN NEW.state <> OLD.state AND NOT (${arms})
BEGIN SELECT RAISE(ABORT, 'illegal recovery transition'); END;`;
}

const MIGRATION_1 = `
CREATE TABLE intents (
  id TEXT PRIMARY KEY,
  provider_scope TEXT NOT NULL,
  external_id TEXT NOT NULL,
  network TEXT NOT NULL CHECK (network IN ('testnet','public')),
  expected_asset_type TEXT NOT NULL CHECK (expected_asset_type IN ('native','credit_alphanum4','credit_alphanum12')),
  asset_code TEXT,
  issuer TEXT,
  destination TEXT NOT NULL,
  memo_type TEXT NOT NULL CHECK (memo_type IN ('none','text','id','hash','return')),
  memo_value TEXT NOT NULL,
  expected_stroops INTEGER NOT NULL CHECK (expected_stroops > 0),
  created_at TEXT NOT NULL,
  expiry_at TEXT NOT NULL,
  recipient_test_account TEXT NOT NULL,
  provider_state TEXT NOT NULL,
  provider_version INTEGER NOT NULL CHECK (provider_version >= 0),
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (provider_scope, external_id),
  CHECK (
    (expected_asset_type = 'native' AND asset_code IS NULL AND issuer IS NULL) OR
    (expected_asset_type <> 'native' AND asset_code IS NOT NULL AND issuer IS NOT NULL)
  )
) STRICT;

CREATE TABLE ledger_operations (
  network TEXT NOT NULL CHECK (network IN ('testnet','public')),
  operation_id TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  ledger INTEGER NOT NULL,
  op_type TEXT NOT NULL,
  source TEXT NOT NULL,
  destination TEXT NOT NULL,
  asset_type TEXT NOT NULL,
  asset_code TEXT,
  issuer TEXT,
  amount_stroops INTEGER NOT NULL CHECK (amount_stroops >= 0),
  memo_type TEXT NOT NULL,
  memo_value TEXT NOT NULL,
  success INTEGER NOT NULL CHECK (success IN (0,1)),
  closed_at TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  raw_evidence_hash TEXT NOT NULL,
  PRIMARY KEY (network, operation_id)
) STRICT;
CREATE INDEX ledger_operations_tx ON ledger_operations (network, tx_hash);

CREATE TABLE matches (
  intent_id TEXT PRIMARY KEY REFERENCES intents(id),
  network TEXT,
  operation_id TEXT,
  classification TEXT NOT NULL CHECK (classification IN ('WAITING','MATCHED','REVIEW','INCONCLUSIVE','ALREADY_PROCESSED')),
  reason TEXT,
  hold TEXT,
  proposal INTEGER NOT NULL CHECK (proposal IN (0,1)),
  policy_version TEXT NOT NULL,
  evidence_digest TEXT,
  operation_ids TEXT NOT NULL,
  intent_version INTEGER NOT NULL,
  provider_version INTEGER,
  evaluated_at TEXT NOT NULL,
  FOREIGN KEY (network, operation_id) REFERENCES ledger_operations (network, operation_id)
) STRICT;
-- one incoming operation belongs to at most one accepted intent
CREATE UNIQUE INDEX matches_one_intent_per_operation
  ON matches (network, operation_id)
  WHERE operation_id IS NOT NULL AND classification IN ('MATCHED','ALREADY_PROCESSED');

CREATE TABLE recoveries (
  intent_id TEXT PRIMARY KEY REFERENCES intents(id),
  network TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  decision_version INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN (${q(RECOVERY_STATES)})),
  proposal_payload TEXT NOT NULL,
  sender_account TEXT NOT NULL,
  approval_actor TEXT,
  approved_at TEXT,
  immutable_payload TEXT,
  signed_envelope_xdr TEXT,
  signed_envelope_hash TEXT,
  outbound_tx_hash TEXT UNIQUE,
  valid_until TEXT,
  claimed_by TEXT,
  lease_expires_at TEXT,
  fence INTEGER NOT NULL DEFAULT 0,
  provider_claimed_at TEXT,
  provider_completed_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (network, operation_id),
  FOREIGN KEY (network, operation_id) REFERENCES ledger_operations (network, operation_id),
  CHECK (state IN ('PROPOSED','REVOKED','REVIEW') OR (approval_actor IS NOT NULL AND immutable_payload IS NOT NULL)),
  CHECK (state NOT IN ('SUBMISSION_PENDING','UNKNOWN_OUTCOME','RECONCILE','FINAL_CONFIRMED')
         OR (signed_envelope_xdr IS NOT NULL AND outbound_tx_hash IS NOT NULL AND signed_envelope_hash IS NOT NULL))
) STRICT;
-- serialise execution per sender account: at most one live (unresolved) recovery per payout account
CREATE UNIQUE INDEX recoveries_one_live_per_sender
  ON recoveries (sender_account)
  WHERE state IN ('AUTHORIZED','SUBMISSION_PENDING','UNKNOWN_OUTCOME','RECONCILE');

${transitionTrigger()}

CREATE TRIGGER recoveries_immutable BEFORE UPDATE ON recoveries
WHEN NEW.intent_id <> OLD.intent_id
  OR NEW.network <> OLD.network
  OR NEW.operation_id <> OLD.operation_id
  OR NEW.idempotency_key <> OLD.idempotency_key
  OR NEW.sender_account <> OLD.sender_account
  OR (OLD.immutable_payload IS NOT NULL AND NEW.immutable_payload IS NOT OLD.immutable_payload)
  OR (OLD.approval_actor IS NOT NULL AND NEW.approval_actor IS NOT OLD.approval_actor)
  OR (OLD.signed_envelope_xdr IS NOT NULL AND (
        NEW.signed_envelope_xdr IS NOT OLD.signed_envelope_xdr
     OR NEW.signed_envelope_hash IS NOT OLD.signed_envelope_hash
     OR NEW.outbound_tx_hash IS NOT OLD.outbound_tx_hash
     OR NEW.valid_until IS NOT OLD.valid_until))
BEGIN SELECT RAISE(ABORT, 'immutable recovery field'); END;

CREATE TRIGGER recoveries_no_delete BEFORE DELETE ON recoveries
BEGIN SELECT RAISE(ABORT, 'recoveries are never deleted'); END;

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  event TEXT NOT NULL,
  intent_id TEXT,
  details TEXT NOT NULL
) STRICT;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;

CREATE TABLE checkpoints (
  name TEXT PRIMARY KEY,
  cursor TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
`;

/**
 * 2 (2026-12-21, takeover H1): every scan records what part of the account's payment feed it actually covered.
 * Append-only, so the coverage a decision relied on stays inspectable. Also records, per intent, when the provider
 * last confirmed its record (takeover H3).
 */
const MIGRATION_2 = `
CREATE TABLE ledger_coverage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  network TEXT NOT NULL CHECK (network IN ('testnet','public')),
  from_cursor TEXT,
  to_cursor TEXT,
  complete INTEGER NOT NULL CHECK (complete IN (0,1)),
  latest_ledger INTEGER NOT NULL,
  pages INTEGER NOT NULL,
  observed_at TEXT NOT NULL
) STRICT;
CREATE INDEX ledger_coverage_scope ON ledger_coverage (scope, id);
CREATE TRIGGER ledger_coverage_no_update BEFORE UPDATE ON ledger_coverage BEGIN SELECT RAISE(ABORT, 'coverage log is append-only'); END;
CREATE TRIGGER ledger_coverage_no_delete BEFORE DELETE ON ledger_coverage BEGIN SELECT RAISE(ABORT, 'coverage log is append-only'); END;
-- takeover H3: when the provider last confirmed this record (a successful listing alone does not refresh records it omits)
ALTER TABLE intents ADD COLUMN provider_observed_at TEXT;
`;

/** Migration 3: the provider's signed completion acknowledgement, kept verbatim for resolution receipts. */
const MIGRATION_3 = `
ALTER TABLE recoveries ADD COLUMN provider_ack_attestation TEXT;
CREATE TRIGGER recoveries_ack_immutable BEFORE UPDATE OF provider_ack_attestation ON recoveries
WHEN OLD.provider_ack_attestation IS NOT NULL AND NEW.provider_ack_attestation IS NOT OLD.provider_ack_attestation
BEGIN SELECT RAISE(ABORT, 'immutable recovery field'); END;
`;

/**
 * Migration 4 (post-takeover §7): an approval that ends after the provider claim but before anything was signed moves
 * the recovery to REVIEW, and an operator may renew it once fresh evidence is re-checked. The renewal never changes the
 * approved payout (immutable_payload stays as it is); it is an append-only record of who extended the window, until
 * when, and on what evidence. The state guard is rebuilt from the transition table, and REVIEW -> AUTHORIZED is refused
 * by the database whenever an envelope was ever signed.
 */
const MIGRATION_4 = `
DROP TRIGGER recoveries_state_guard;
${transitionTrigger()}
CREATE TRIGGER recoveries_renew_unsigned_only BEFORE UPDATE OF state ON recoveries
WHEN OLD.state = 'REVIEW' AND NEW.state = 'AUTHORIZED'
  AND (OLD.signed_envelope_xdr IS NOT NULL OR OLD.outbound_tx_hash IS NOT NULL OR OLD.immutable_payload IS NULL)
BEGIN SELECT RAISE(ABORT, 'only an approved recovery that never signed a payout can be re-authorized'); END;
CREATE TABLE approval_renewals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_id TEXT NOT NULL REFERENCES recoveries (intent_id),
  actor TEXT NOT NULL,
  renewed_at TEXT NOT NULL,
  not_after TEXT NOT NULL,
  evidence TEXT NOT NULL
) STRICT;
CREATE INDEX approval_renewals_intent ON approval_renewals (intent_id, id);
CREATE TRIGGER approval_renewals_no_update BEFORE UPDATE ON approval_renewals BEGIN SELECT RAISE(ABORT, 'renewals are append-only'); END;
CREATE TRIGGER approval_renewals_no_delete BEFORE DELETE ON approval_renewals BEGIN SELECT RAISE(ABORT, 'renewals are append-only'); END;
`;

/**
 * Migration 5 (post-takeover §8): a REVIEW case whose stored envelope is later found applied on the ledger moves to
 * FINAL_CONFIRMED. The database allows it only for a recovery that holds a signed envelope and its hash; whether the
 * hash is on the ledger is checked by the runner immediately before.
 */
const MIGRATION_5 = `
DROP TRIGGER recoveries_state_guard;
${transitionTrigger()}
CREATE TRIGGER recoveries_review_settles_signed_only BEFORE UPDATE OF state ON recoveries
WHEN OLD.state = 'REVIEW' AND NEW.state = 'FINAL_CONFIRMED'
  AND (OLD.signed_envelope_xdr IS NULL OR OLD.outbound_tx_hash IS NULL)
BEGIN SELECT RAISE(ABORT, 'only a recovery holding a signed envelope can be confirmed from review'); END;
`;

/**
 * Migration 6 (post-takeover §8): every attempt to obtain the provider's acknowledgement of a confirmed payout, kept
 * append-only so the acknowledgement state is reconstructable: retryable failures back off, conflicts and invalid
 * statements are dead-lettered for an operator.
 */
const MIGRATION_6 = `
CREATE TABLE acknowledgement_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_id TEXT NOT NULL REFERENCES recoveries (intent_id),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('accepted','retryable','conflict','invalid')),
  code TEXT NOT NULL,
  detail TEXT
) STRICT;
CREATE INDEX acknowledgement_attempts_intent ON acknowledgement_attempts (intent_id, id);
CREATE TRIGGER acknowledgement_attempts_no_update BEFORE UPDATE ON acknowledgement_attempts BEGIN SELECT RAISE(ABORT, 'acknowledgement log is append-only'); END;
CREATE TRIGGER acknowledgement_attempts_no_delete BEFORE DELETE ON acknowledgement_attempts BEGIN SELECT RAISE(ABORT, 'acknowledgement log is append-only'); END;
`;

// Release finding D1: a provider claim held for a recovery that ended without a payout can be released, once, by the
// holder. Recorded write-once: the release itself, and how it happened (through the provider's capability, or by an
// operator at the provider for providers without one).
const MIGRATION_7 = `
ALTER TABLE recoveries ADD COLUMN provider_claim_released_at TEXT;
ALTER TABLE recoveries ADD COLUMN provider_claim_release TEXT;
CREATE TRIGGER recoveries_claim_release_once BEFORE UPDATE OF provider_claim_released_at ON recoveries
WHEN OLD.provider_claim_released_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'a provider claim release is recorded once'); END;
CREATE TRIGGER recoveries_claim_release_rules BEFORE UPDATE OF provider_claim_released_at ON recoveries
WHEN NEW.provider_claim_released_at IS NOT NULL AND (NEW.state <> 'REVOKED' OR NEW.provider_claimed_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'only a claim held by a recovery closed without payout can be released'); END;
CREATE TRIGGER recoveries_released_stays_closed BEFORE UPDATE OF state ON recoveries
WHEN OLD.provider_claim_released_at IS NOT NULL AND NEW.state <> OLD.state
BEGIN SELECT RAISE(ABORT, 'a recovery whose claim was released stays closed'); END;
`;

// Release finding E: deployment ownership after a restore. Each restore starts a new deployment epoch (append-only).
// A recovery remembers the epoch that owns it; one inherited from an earlier epoch never starts a new payout: it can
// only reconcile an envelope it already signed, or be taken over explicitly, which gives it a new provider claim key
// so the provider's compare-and-set lets at most one of the original and the restored copy hold the claim.
const MIGRATION_8 = `
CREATE TABLE deployment_epochs (
  epoch INTEGER PRIMARY KEY CHECK (epoch >= 1),
  at TEXT NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT NOT NULL
) STRICT;
CREATE TRIGGER deployment_epochs_no_update BEFORE UPDATE ON deployment_epochs BEGIN SELECT RAISE(ABORT, 'deployment epochs are append-only'); END;
CREATE TRIGGER deployment_epochs_no_delete BEFORE DELETE ON deployment_epochs BEGIN SELECT RAISE(ABORT, 'deployment epochs are append-only'); END;
ALTER TABLE recoveries ADD COLUMN owner_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE recoveries ADD COLUMN takeover_claim_key TEXT;
CREATE TRIGGER recoveries_owner_epoch_on_insert AFTER INSERT ON recoveries
BEGIN UPDATE recoveries SET owner_epoch = (SELECT COALESCE(MAX(epoch), 0) FROM deployment_epochs) WHERE intent_id = NEW.intent_id; END;
CREATE TRIGGER recoveries_ownership_forward BEFORE UPDATE OF owner_epoch, takeover_claim_key ON recoveries
WHEN NEW.owner_epoch < OLD.owner_epoch
  OR NEW.owner_epoch > (SELECT COALESCE(MAX(epoch), 0) FROM deployment_epochs)
  OR (NEW.takeover_claim_key IS NOT OLD.takeover_claim_key AND (
        OLD.signed_envelope_xdr IS NOT NULL OR OLD.provider_claimed_at IS NOT NULL OR NEW.takeover_claim_key IS NULL))
BEGIN SELECT RAISE(ABORT, 'ownership only moves forward, and only before a claim or a signature'); END;
`;

export const MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  { version: 1, sql: MIGRATION_1 },
  { version: 2, sql: MIGRATION_2 },
  { version: 3, sql: MIGRATION_3 },
  { version: 4, sql: MIGRATION_4 },
  { version: 5, sql: MIGRATION_5 },
  { version: 6, sql: MIGRATION_6 },
  { version: 7, sql: MIGRATION_7 },
  { version: 8, sql: MIGRATION_8 },
];

export const LATEST_SCHEMA = Math.max(...MIGRATIONS.map((m) => m.version));

/** The database's schema version against this code's. `ahead`: written by a newer Shortpaid than this one. */
export function schemaStatus(db: Db): { current: number; latest: number; ahead: boolean; behind: boolean } {
  const has = db.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'");
  const current = has ? Number(db.get('SELECT MAX(version) AS v FROM schema_migrations')?.v ?? 0) : 0;
  return { current, latest: LATEST_SCHEMA, ahead: current > LATEST_SCHEMA, behind: current < LATEST_SCHEMA };
}

export function migrate(db: Db, now: () => string = () => new Date().toISOString()): number[] {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT',
  );
  // a rollback must not run old code on a database whose newer rules (triggers, constraints) it does not know
  const st = schemaStatus(db);
  if (st.ahead)
    throw new Error(
      `database schema ${st.current} is newer than this code (${st.latest}): run the newer release, or restore the backup taken before it`,
    );
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    db.transaction(() => {
      if (db.get('SELECT 1 AS x FROM schema_migrations WHERE version = ?', m.version)) return;
      db.exec(m.sql);
      db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', m.version, now());
      applied.push(m.version);
    });
  }
  return applied;
}
