// R15 mutation check: deliberately break one safety guard at a time and prove the suite notices.
//
//   node --disable-warning=ExperimentalWarning scripts/mutation-test.ts
//
// Safety: refuses to run on a dirty tree; every mutant is reverted with `git checkout -- <file>` in a finally block and
// the tree is verified clean again at the end. A SURVIVING mutant (suite still green) is reported as a failure.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Mutant = { id: string; guard: string; file: string; edits: [from: string, to: string][] };

const MUTANTS: Mutant[] = [
  {
    id: 'M1',
    guard: 'one recovery per ledger operation (UNIQUE network+operation_id)',
    file: 'packages/store/src/schema.ts',
    edits: [
      [
        '  UNIQUE (network, operation_id),\n  FOREIGN KEY (network, operation_id) REFERENCES ledger_operations (network, operation_id),\n  CHECK (state IN',
        '  FOREIGN KEY (network, operation_id) REFERENCES ledger_operations (network, operation_id),\n  CHECK (state IN',
      ],
    ],
  },
  {
    id: 'M2',
    guard: 'one accepted intent per operation (partial unique index)',
    file: 'packages/store/src/schema.ts',
    edits: [
      [
        'CREATE UNIQUE INDEX matches_one_intent_per_operation',
        'CREATE INDEX matches_one_intent_per_operation',
      ],
    ],
  },
  {
    id: 'M3',
    guard: 'one live recovery per sender account',
    file: 'packages/store/src/schema.ts',
    edits: [
      ['CREATE UNIQUE INDEX recoveries_one_live_per_sender', 'CREATE INDEX recoveries_one_live_per_sender'],
    ],
  },
  {
    id: 'M4',
    guard: 'asset issuer guard',
    file: 'packages/core/src/match.ts',
    edits: [['a.code === b.code && a.issuer === b.issuer', 'a.code === b.code']],
  },
  {
    id: 'M5',
    guard: 'exact amount guard',
    file: 'packages/core/src/match.ts',
    edits: [
      [
        "if (op.amountStroops !== i.amountStroops) return 'AMOUNT_MISMATCH';",
        "if (op.amountStroops < i.amountStroops) return 'AMOUNT_MISMATCH';",
      ],
    ],
  },
  {
    id: 'M6',
    guard: 'compare-and-set approval: state pre-check AND state-conditional UPDATE both removed',
    file: 'packages/store/src/store.ts',
    edits: [
      [
        "if (rec.state !== 'PROPOSED')\n          return deny(",
        'if (false as boolean)\n          return deny(',
      ],
      [
        "WHERE intent_id=? AND state='PROPOSED' AND decision_version=?",
        'WHERE intent_id=? AND decision_version=?',
      ],
    ],
  },
  {
    id: 'M7',
    guard: 'grace period before proposing',
    file: 'packages/core/src/match.ts',
    edits: [['nowMs - ms(op.closedAt) >= policy.graceMs', 'nowMs - ms(op.closedAt) >= 0']],
  },
  {
    id: 'M8',
    guard: 'ledger coverage: an unfinished scan is not complete (takeover H1)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['      if (!reachedEnd) {', '      if (false as boolean) {']],
  },
  {
    id: 'M9',
    guard: 'durable provider acknowledgement after FINAL_CONFIRMED (takeover H2)',
    file: 'packages/store/src/store.ts',
    edits: [
      [
        "WHERE intent_id=? AND state='FINAL_CONFIRMED' AND provider_completed_at IS NULL`",
        "WHERE intent_id=? AND state='AUTHORIZED' AND provider_completed_at IS NULL`",
      ],
    ],
  },
  {
    id: 'M10',
    guard: 'per-record provider freshness (takeover H3)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        'if (i.providerObservedAt !== null && i.providerObservedAt >= providerRefreshedAt)',
        'if (i.providerObservedAt !== null)',
      ],
    ],
  },
  {
    id: 'M11',
    guard: 'evidence revalidated before the provider claim (takeover H4)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['      if (stale) return stale;', '      void stale;']],
  },
  {
    id: 'M12',
    guard: 'no first submission when another payment for the intent appeared (takeover H4)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['        if (blocked) return blocked;', '        void blocked;']],
  },
  {
    id: 'M13',
    guard: 'stored envelope checked against the approval before submission (takeover §11)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['      if (diff.length > 0) {', '      if (diff.length < 0) {']],
  },
  {
    id: 'M14',
    guard: 'prior payout on the ledger ends the obligation (takeover H5)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "    if (prior.status === 'found') {\n      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVOKED', {",
        "    if (prior.status === ('never' as string)) {\n      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVOKED', {",
      ],
    ],
  },
  {
    id: 'M15',
    guard: 'approval validity window (takeover H4)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        '    if (notAfter && Date.parse(store.now()) > Date.parse(notAfter))\n      return revoke(',
        '    if (false)\n      return revoke(',
      ],
    ],
  },
  {
    id: 'M16',
    guard: 'provider acknowledgement signer pinning (takeover §13)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["if (pinned && a.signer !== pinned) return { valid: false, reason: 'UNEXPECTED_SIGNER' };", '']],
  },
  {
    id: 'M17',
    guard: 'verifier: duplicate payout in the history (takeover §14)',
    file: 'scripts/receipt-verify.ts',
    edits: [['      if (hits.length > 1)\n', '      if (hits.length > 99)\n']],
  },
  {
    id: 'M18',
    guard: 'verifier: incomplete history is not a pass (takeover §14)',
    file: 'scripts/receipt-verify.ts',
    edits: [['      if (!reachedEnd)\n', '      if (false)\n']],
  },
  {
    id: 'M19',
    guard: 'verifier: issuer key pinning (takeover §14)',
    file: 'scripts/receipt-verify.ts',
    edits: [['else if (o.issuerKey && o.issuerKey !== signed.issuer.signer)', 'else if (false)']],
  },
  {
    id: 'M20',
    guard: 'shared report allowlist (takeover §15)',
    file: 'packages/receipts/src/report.ts',
    edits: [
      [
        '        privateRefCommitments: commitments,',
        '        privateRefCommitments: { ...commitments, ...r.obligation.privateRefs },',
      ],
    ],
  },
  {
    id: 'M21',
    guard: 'a port must implement resolution, not just declare it (takeover §8)',
    file: 'packages/provider/src/port.ts',
    edits: [
      ["    typeof q.claimRecovery === 'function' &&\n", ''],
      ["    typeof q.completeRecovery === 'function'\n", '    true\n'],
    ],
  },
  {
    id: 'M22',
    guard: 'approval refused outside resolve mode (takeover §7)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "    if (this.mode !== 'resolve') {\n      store.audit(actor, 'APPROVAL_DENIED'",
        "    if (false) {\n      store.audit(actor, 'APPROVAL_DENIED'",
      ],
    ],
  },
  {
    id: 'M23',
    guard: 'no signing key outside resolve mode (takeover §7)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['    } else if (d.config.payoutSecret) {', '    } else if (false) {']],
  },
  {
    id: 'M26',
    guard: 'verifier: declared asset compared exactly with the ledger (post-takeover R1)',
    file: 'scripts/receipt-verify.ts',
    edits: [['  return actual === want ? null :', '  return actual === actual ? null :']],
  },
  {
    id: 'M27',
    guard: 'verifier: RESOLVED needs a completed provider statement (post-takeover R2)',
    file: 'scripts/receipt-verify.ts',
    edits: [["  else if (r.disposition === 'RESOLVED' && !ackCompleted)", '  else if (false)']],
  },
  {
    id: 'M28',
    guard: 'verifier: disposition allowed by the recorded recovery state (post-takeover R3)',
    file: 'scripts/receipt-verify.ts',
    edits: [['  if (!DISPOSITION_STATES[r.disposition]!.includes(state))', '  if (false)']],
  },
  {
    id: 'M29',
    guard: 'verifier: payment operation source is the payout account (post-takeover R4)',
    file: 'scripts/receipt-verify.ts',
    edits: [['if (opSource !== outb.from || p.from !== outb.from)', 'if (false)']],
  },
  {
    id: 'M30',
    guard: 'verifier: structure validated before any value is trusted',
    file: 'scripts/receipt-verify.ts',
    edits: [['  if (malformed.length) {', '  if (false) {']],
  },
  {
    id: 'M31',
    guard: 'verifier: payout bound to obligation and recovery key',
    file: 'scripts/receipt-verify.ts',
    edits: [['    if (out.memoText !== want)', '    if (false)']],
  },
  {
    id: 'M32',
    guard: 'verifier: an open envelope that already settled contradicts the receipt',
    file: 'scripts/receipt-verify.ts',
    edits: [
      ["        closed <= Date.parse(r.issuedAt) ? 'CONTRADICTED' : 'INCOMPLETE',", "        'INCOMPLETE',"],
    ],
  },
  {
    id: 'M33',
    guard: 'receipt obligation from the immutable proposal snapshot, not the current intent row',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      ['    let expected = proposal.expected;', '    let expected = undefined as typeof proposal.expected;'],
    ],
  },
  {
    id: 'M34',
    // Since release finding A the window is checked twice (after the claim, and again just before signing); removing
    // only the first is not observable (the full run at 9a7a5ac reported it SURVIVED for that reason), so this mutant
    // removes the guard as a whole and M48 covers the second check alone.
    guard:
      'no envelope is built after the approval window, even when the provider claim succeeded (post-takeover §7)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        '    if (notAfter && Date.parse(store.now()) > Date.parse(notAfter)) {\n      const why =',
        '    if (false) {\n      const why =',
      ],
      ['    if (remainingMs < MIN_SIGNING_WINDOW_MS) {', '    if (false) {'],
    ],
  },
  {
    id: 'M35',
    guard: 'database: only a never-signed recovery can be re-authorized',
    file: 'packages/store/src/schema.ts',
    edits: [
      [
        '  AND (OLD.signed_envelope_xdr IS NOT NULL OR OLD.outbound_tx_hash IS NOT NULL OR OLD.immutable_payload IS NULL)',
        '  AND 0',
      ],
    ],
  },
  {
    id: 'M36',
    guard: 'renewal re-checks for other payments for the obligation',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "    if (others.length > 0) return deny('CONFLICTING_PAYMENT'",
        "    if (others.length < 0) return deny('CONFLICTING_PAYMENT'",
      ],
    ],
  },
  {
    id: 'M37',
    guard: 'payout memo derives from the inbound operation, not the provider intent id (post-takeover R8)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        '      memoText: obligationMemo(config.network, rec.operationId),',
        '      memoText: `sp:${rec.idempotencyKey.slice(0, 16)}`,',
      ],
    ],
  },
  {
    id: 'M38',
    guard:
      'each approval claims the provider with its own key, so a second deployment is excluded (post-takeover R9)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["      claimKey: randomBytes(32).toString('hex'),", '      claimKey: rec.idempotencyKey,']],
  },
  {
    id: 'M39',
    guard: 'payout history re-read before the first submission (post-takeover R10)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "    if (prior.status === 'found') {\n      store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'REVIEW', {",
        "    if (false) {\n      store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'REVIEW', {",
      ],
    ],
  },
  {
    id: 'M40',
    guard: 'a REVIEW case whose envelope settled is confirmed, not concealed (post-takeover R11)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["    if (rec.state === 'REVIEW') return this.settleReview(rec);\n", '']],
  },
  {
    id: 'M41',
    guard: 'database: only a recovery holding a signed envelope can be confirmed from review',
    file: 'packages/store/src/schema.ts',
    edits: [['  AND (OLD.signed_envelope_xdr IS NULL OR OLD.outbound_tx_hash IS NULL)', '  AND 0']],
  },
  {
    id: 'M42',
    guard: 'an invalid provider statement never marks the provider completed (post-takeover R12)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["    if (!ack.valid && (ack.reason !== 'UNSIGNED' || signs)) {", '    if (false) {']],
  },
  {
    id: 'M43',
    guard: 'dead-lettered acknowledgements are not retried automatically',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['      if (st.deadLetter || waiting)', '      if (waiting)']],
  },
  {
    id: 'M44',
    guard: 'matches older than the history boundary support no recovery (post-takeover R13)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["    if (origin?.kind === 'creation') return v;", '    return v;']],
  },
  {
    id: 'M45',
    guard: 'payout-history guard requires the history to reach the payout account creation',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["          if (origin.kind !== 'creation')\n", '          if (false)\n']],
  },
  {
    id: 'M46',
    guard: 'verifier: a pruned payout history is INCOMPLETE, not "no duplicate"',
    file: 'scripts/receipt-verify.ts',
    edits: [
      [
        "      if (pages === 1 && !(recs[0]?.type === 'create_account' && recs[0]?.account === outb.from)) {",
        '      if (false) {',
      ],
    ],
  },
  {
    id: 'M47',
    guard:
      'both payout-history guards (before the claim AND before the first submission) removed together: the invariant model (tests/invariants.test.ts) must see a second payout when the provider does not enforce claims',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "    if (prior.status === 'found') {\n      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVOKED', {",
        "    if (prior.status === ('never' as string)) {\n      store.transition(rec.intentId, fence, 'AUTHORIZED', 'REVOKED', {",
      ],
      [
        "    if (prior.status === 'found') {\n      store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'REVIEW', {",
        "    if (false) {\n      store.transition(rec.intentId, fence, 'SUBMISSION_PENDING', 'REVIEW', {",
      ],
    ],
  },
  {
    id: 'M48',
    guard:
      'release A: the approval window is checked again immediately before signing (after the sequence lookup)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['    if (remainingMs < MIN_SIGNING_WINDOW_MS) {', '    if (false) {']],
  },
  {
    id: 'M49',
    guard: "release A: the envelope's ledger time bound never exceeds the approval window",
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        '    const validForSeconds = Math.min(config.validWindowSeconds, Math.floor(remainingMs / 1000));',
        '    const validForSeconds = config.validWindowSeconds;',
      ],
    ],
  },
  {
    id: 'M50',
    guard:
      'release A: a first submission needs a live approval (checked before and after the ledger re-check)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        '    if (!notAfter || Date.parse(this.store.now()) <= Date.parse(notAfter)) return null;',
        '    return null;',
      ],
    ],
  },
  {
    id: 'M51',
    guard:
      'release B: the verifier counts payouts under the legacy recovery-key memo as payouts for the obligation',
    file: 'scripts/receipt-verify.ts',
    edits: [
      ["      [`sp:${String(r.issuerAssertions.idempotencyKey).slice(0, 16)}`, 'recovery-key memo'],\n", ''],
    ],
  },
  {
    id: 'M52',
    guard:
      'release B: the obligation-level claim is judged on the obligation-level hits, not the memo-level ones',
    file: 'scripts/receipt-verify.ts',
    edits: [
      [
        "    judge('payouts for this obligation', obligationHits,",
        "    judge('payouts for this obligation', memoHits,",
      ],
    ],
  },
  {
    id: 'M53',
    guard: 'release C: a 404 for the payout account history is unknown, never "no earlier payout"',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "        if (p.notFound)\n          return {\n            status: 'unknown',",
        "        if (false)\n          return {\n            status: 'unknown',",
      ],
    ],
  },
  {
    id: 'M54',
    guard: 'release C: a 404 for the receiving account is incomplete coverage, never the end of the feed',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['        if (page.notFound) {', '        if (false) {']],
  },
  {
    id: 'M55',
    guard: 'release C: a paging token that does not move forward is not progress',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['return BigInt(next) > BigInt(prev);', 'return true;']],
  },
  {
    id: 'M56',
    guard: 'release C: a malformed history-origin record is an unknown origin',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["    if (o.kind === 'creation' || o.kind === 'boundary')", '    if (true)']],
  },
  {
    id: 'M57',
    guard: 'release D1: a claim is never released while a payout for the obligation is on the ledger',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["    if (prior.status === 'found') return deny('PAYOUT_ON_LEDGER', prior.txHash);", '']],
  },
  {
    id: 'M58',
    guard: 'release D1: a claim is never released while a stored envelope could still apply',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["        if (dead !== 'expired') return deny('ENVELOPE_STILL_VALID', rec.outboundTxHash);", '']],
  },
  {
    id: 'M59',
    guard: 'release D1: the provider releases only for the holder of the claim (compare-and-set on the key)',
    file: 'packages/provider/src/server.ts',
    edits: [
      [
        "          if (r.claim_key !== b.claim_key)\n            return send(res, 409, { code: 'CLAIM_MISMATCH', record: record(r) });\n          if (r.state !== 'pending_receiver')",
        "          if (r.state !== 'pending_receiver')",
      ],
      [
        "WHERE id=? AND state='pending_receiver' AND claim_key=? AND payout_tx_hash IS NULL\",\n              iso(),\n              id,\n              b.claim_key,",
        "WHERE id=? AND state='pending_receiver' AND payout_tx_hash IS NULL\",\n              iso(),\n              id,",
      ],
    ],
  },
  {
    id: 'M60',
    guard: 'release D1: a payout-history guard that cannot be read refuses the release',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      ["    if (prior.status === 'unknown') return deny('PAYOUT_HISTORY_UNREADABLE', prior.detail);", ''],
    ],
  },
  {
    id: 'M61',
    guard: 'release D2: a live worker renews its lease while it works (heartbeat)',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['      this.heartbeatMs > 0\n', '      false\n']],
  },
  {
    id: 'M62',
    guard: 'release D2: lease renewal is a compare-and-set on the fence',
    file: 'packages/store/src/store.ts',
    edits: [
      [
        "'UPDATE recoveries SET lease_expires_at=? WHERE intent_id=? AND fence=? AND claimed_by=?'",
        "'UPDATE recoveries SET lease_expires_at=? WHERE intent_id=? AND (fence=? OR 1) AND claimed_by IS NOT NULL AND ? IS NOT NULL'",
      ],
    ],
  },
  {
    id: 'M63',
    guard: 'release E: an approval inherited from before a restore never starts a payout by itself',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['    if (rec.ownerEpoch < epoch) {', '    if (false) {']],
  },
  {
    id: 'M64',
    guard:
      'release E: a takeover claims under its own key, so the provider excludes the original or the copy',
    file: 'packages/store/src/store.ts',
    edits: [['    if (rec.takeoverClaimKey && ', '    if (false && rec.takeoverClaimKey && ']],
  },
  {
    id: 'M65',
    guard: 'release E: a takeover needs the operator to confirm the original deployment is stopped',
    file: 'apps/runner/src/reconciler.ts',
    edits: [['      if (!o.originalStopped)', '      if (false)']],
  },
  {
    id: 'M66',
    guard: 'no proposal when the customer was already paid from any account',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "      if (paid.status === 'found') throw new AlreadyPaidError(paid.payment);",
        '      void AlreadyPaidError;',
      ],
    ],
  },
  {
    id: 'M67',
    guard: 'no provider claim or signature when the customer was already paid after the approval',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "payload, null, 'before-claim');",
        "payload, null, 'before-claim');\n    if (paid.status === 'found') (paid as { status: string }).status = 'none';",
      ],
    ],
  },
  {
    id: 'M68',
    guard: 'a signed payout is never submitted when the customer was already paid meanwhile',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "      'before-first-submit',\n    );",
        "      'before-first-submit',\n    );\n    if (paid.status === 'found') (paid as { status: string }).status = 'none';",
      ],
    ],
  },
  {
    id: 'M69',
    guard: 'the already-paid check counts any sender, not only the Shortpaid payout account',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        '              c.txHash !== exceptTxHash &&',
        '              c.txHash !== exceptTxHash && c.from === payout.from &&',
      ],
    ],
  },
  {
    id: 'M70',
    guard: 'an unreadable customer history is not "never paid"',
    file: 'apps/runner/src/reconciler.ts',
    edits: [
      [
        "          return { status: 'unknown', detail: 'Horizon has no payment history for the customer (404)' };",
        "          return { status: 'none' };",
      ],
    ],
  },
  {
    id: 'M71',
    guard: 'no renewal of an approval when the customer was already paid',
    file: 'apps/runner/src/reconciler.ts',
    edits: [["    if (paid.status !== 'none')", "    if (paid.status === ('never' as string))"]],
  },
  {
    id: 'M25',
    guard: 'indexed stray search equals the full scan (differential test, takeover §21)',
    file: 'packages/core/src/match.ts',
    edits: [
      ['byDestAmount.get(`${i.destination}|${i.amountStroops}`)', 'byDestAmount.get(`${i.destination}`)'],
    ],
  },
];

const OUT_DIR = mkdtempSync(join(tmpdir(), 'shortpaid-mut-'));
const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
if (git('status', '--porcelain') !== '') {
  console.error('refusing to mutate a dirty working tree');
  process.exit(2);
}
const commit = git('rev-parse', '--short=10', 'HEAD');

const restore = (file: string) => git('checkout', '--', file);
let current: string | null = null;
const bail = () => {
  if (current) restore(current);
  process.exit(130);
};
process.on('SIGINT', bail);
process.on('SIGTERM', bail);

// --only M1,M6: run just these mutants; --tests <file>: run only this test file (a focused probe, e.g. to show that
// one test model catches a guard on its own). A focused run never writes the committed results file.
const argValue = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const only = argValue('--only')?.split(',');
const testFiles = argValue('--tests') ? [argValue('--tests') as string] : [];
const focused = only !== undefined || testFiles.length > 0;

function runSuite(): { exit: number; failed: string[]; total: number } {
  const out = join(OUT_DIR, 'mutant.json');
  const r = spawnSync(
    'pnpm',
    ['exec', 'vitest', 'run', ...testFiles, '--reporter=json', `--outputFile=${out}`],
    {
      encoding: 'utf8',
      stdio: 'ignore',
    },
  );
  let failed: string[] = [];
  let total = 0;
  try {
    const j = JSON.parse(readFileSync(out, 'utf8')) as {
      numTotalTests: number;
      testResults: { assertionResults: { status: string; fullName: string }[] }[];
    };
    total = j.numTotalTests;
    failed = j.testResults.flatMap((t) =>
      t.assertionResults.filter((a) => a.status === 'failed').map((a) => a.fullName),
    );
  } catch {
    /* a mutant can break loading entirely; that still counts as caught via exit code */
  }
  return { exit: r.status ?? 1, failed, total };
}

// preflight: every mutant must apply to exactly one place before anything runs
for (const m of MUTANTS) {
  const src = readFileSync(m.file, 'utf8');
  for (const [from] of m.edits)
    if (src.split(from).length !== 2) {
      console.error(`${m.id}: pattern not found exactly once in ${m.file}: ${from.slice(0, 80)}`);
      process.exit(2);
    }
}
if (process.argv.includes('--preflight')) {
  console.log(`preflight: all ${MUTANTS.length} mutants apply exactly once`);
  process.exit(0);
}

const baseline = runSuite();
if (baseline.exit !== 0) {
  console.error('baseline suite is not green; refusing to run mutants');
  process.exit(2);
}
console.log(`baseline: ${baseline.total} tests green at ${commit}`);

const results: Record<string, unknown>[] = [];
let survived = 0;
try {
  for (const m of MUTANTS.filter((x) => !only || only.includes(x.id))) {
    let src = readFileSync(m.file, 'utf8');
    for (const [from, to] of m.edits) {
      if (src.split(from).length !== 2) {
        console.error(`${m.id}: pattern not found exactly once in ${m.file}: ${from.slice(0, 60)}`);
        process.exit(2);
      }
      src = src.replace(from, to);
    }
    current = m.file;
    writeFileSync(m.file, src);
    const r = runSuite();
    restore(m.file);
    current = null;
    const caught = r.exit !== 0;
    if (!caught) survived++;
    console.log(`${m.id} ${caught ? 'CAUGHT  ' : 'SURVIVED'} ${m.guard}: ${r.failed.length} failing test(s)`);
    for (const f of r.failed.slice(0, 4)) console.log(`      - ${f}`);
    results.push({ id: m.id, guard: m.guard, file: m.file, caught, failing_tests: r.failed });
  }
} finally {
  if (current) restore(current);
}

const clean = git('status', '--porcelain') === '';
const after = runSuite();
console.log(`after revert: tree clean=${clean}, suite exit=${after.exit} (${after.total} tests)`);
if (focused) {
  console.log(
    `focused run: ${results.length - survived}/${results.length} caught (results file not written)`,
  );
  process.exit(survived > 0 || !clean || after.exit !== 0 ? 1 : 0);
}
mkdirSync('evidence/mutation', { recursive: true });
writeFileSync(
  'evidence/mutation/results.json',
  JSON.stringify(
    {
      schema: 'shortpaid-mutation-1',
      commit,
      ran_utc: new Date().toISOString(),
      baseline_tests: baseline.total,
      mutants: results,
      survived,
      reverted_clean: clean && after.exit === 0,
    },
    null,
    2,
  ) + '\n',
);
if (survived > 0 || !clean || after.exit !== 0) {
  console.error(`FAILED: ${survived} mutant(s) survived or revert not clean`);
  process.exit(1);
}
console.log(`all ${MUTANTS.length} mutants caught; tree restored`);
