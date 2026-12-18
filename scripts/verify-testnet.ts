// Explicit, bounded, testnet-only live run: creates FRESH funded testnet accounts, sends a few real testnet payments,
// lets the controlled provider fixture miss one callback, runs one authorized recovery, then re-verifies the result
// independently. Output is an exploratory run (counted:false), never added to the frozen or holdout results.
//
//   pnpm verify:testnet -- --network testnet --i-understand-testnet-only
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const argv = process.argv.slice(2);
const net = argv[argv.indexOf('--network') + 1];
if (net !== 'testnet' || !argv.includes('--i-understand-testnet-only')) {
  console.error(
    'refused: pass `--network testnet --i-understand-testnet-only`. This command only ever touches testnet,',
  );
  console.error(
    'uses fresh Friendbot-funded accounts, and spends a bounded handful of test XLM (about 3 XLM).',
  );
  process.exit(2);
}
const before = new Set(readdirSync('evidence/runs'));
const run = spawnSync(
  process.execPath,
  [
    '--disable-warning=ExperimentalWarning',
    'scripts/demo-testnet.ts',
    '--scenario',
    'missed-callback',
    '--batch',
    'spike',
  ],
  { stdio: 'inherit' },
);
if (run.status !== 0) {
  console.error(`live run failed (exit ${run.status})`);
  process.exit(run.status ?? 1);
}
const fresh = readdirSync('evidence/runs').filter((r) => !before.has(r));
if (fresh.length !== 1) {
  console.error('could not identify the new evidence run');
  process.exit(1);
}
const verify = spawnSync(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', 'scripts/evidence-verify.ts', '--run', fresh[0] as string],
  { stdio: 'inherit' },
);
process.exit(verify.status ?? 1);
