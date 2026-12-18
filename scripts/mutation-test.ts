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

type Mutant = { id: string; guard: string; file: string; from: string; to: string };

const MUTANTS: Mutant[] = [
  {
    id: 'M1',
    guard: 'one recovery per ledger operation (UNIQUE network+operation_id)',
    file: 'packages/store/src/schema.ts',
    from: '  UNIQUE (network, operation_id),\n  FOREIGN KEY (network, operation_id) REFERENCES ledger_operations (network, operation_id),\n  CHECK (state IN',
    to: '  FOREIGN KEY (network, operation_id) REFERENCES ledger_operations (network, operation_id),\n  CHECK (state IN',
  },
  {
    id: 'M2',
    guard: 'one accepted intent per operation (partial unique index)',
    file: 'packages/store/src/schema.ts',
    from: 'CREATE UNIQUE INDEX matches_one_intent_per_operation',
    to: 'CREATE INDEX matches_one_intent_per_operation',
  },
  {
    id: 'M3',
    guard: 'one live recovery per sender account',
    file: 'packages/store/src/schema.ts',
    from: 'CREATE UNIQUE INDEX recoveries_one_live_per_sender',
    to: 'CREATE INDEX recoveries_one_live_per_sender',
  },
  {
    id: 'M4',
    guard: 'asset issuer guard',
    file: 'packages/core/src/match.ts',
    from: 'a.code === b.code && a.issuer === b.issuer',
    to: 'a.code === b.code',
  },
  {
    id: 'M5',
    guard: 'exact amount guard',
    file: 'packages/core/src/match.ts',
    from: "if (op.amountStroops !== i.amountStroops) return 'AMOUNT_MISMATCH';",
    to: "if (op.amountStroops < i.amountStroops) return 'AMOUNT_MISMATCH';",
  },
  {
    id: 'M6',
    guard: 'compare-and-set approval (state must still be PROPOSED)',
    file: 'packages/store/src/store.ts',
    from: "WHERE intent_id=? AND state='PROPOSED' AND decision_version=?",
    to: 'WHERE intent_id=? AND decision_version=?',
  },
  {
    id: 'M7',
    guard: 'grace period before proposing',
    file: 'packages/core/src/match.ts',
    from: 'nowMs - ms(op.closedAt) >= policy.graceMs',
    to: 'nowMs - ms(op.closedAt) >= 0',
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

function runSuite(): { exit: number; failed: string[]; total: number } {
  const out = join(OUT_DIR, 'mutant.json');
  const r = spawnSync('pnpm', ['exec', 'vitest', 'run', '--reporter=json', `--outputFile=${out}`], {
    encoding: 'utf8',
    stdio: 'ignore',
  });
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

const baseline = runSuite();
if (baseline.exit !== 0) {
  console.error('baseline suite is not green; refusing to run mutants');
  process.exit(2);
}
console.log(`baseline: ${baseline.total} tests green at ${commit}`);

const results: Record<string, unknown>[] = [];
let survived = 0;
try {
  for (const m of MUTANTS) {
    const src = readFileSync(m.file, 'utf8');
    if (src.split(m.from).length !== 2) {
      console.error(`${m.id}: pattern not found exactly once in ${m.file}`);
      process.exit(2);
    }
    current = m.file;
    writeFileSync(m.file, src.replace(m.from, m.to));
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
