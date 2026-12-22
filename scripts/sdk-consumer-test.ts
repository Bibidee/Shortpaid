// An outside project uses the SDK. A fresh directory outside this repository installs @shortpaid/core and
// @shortpaid/receipts, typechecks a consumer under strict settings against the shipped declarations, and runs it with
// plain Node:
//   - classify a missed payment with @shortpaid/core evaluate()
//   - recompute an obligation key and payout memo
//   - verify a REAL historical receipt from evidence/receipts (id digest and issuer signature), and detect tampering
//   - load both packages from CommonJS (require of an ES module, Node >= 22.12)
//   - run the standalone verifier: the `shortpaid-verify-receipt` bin (offline, and against Stellar testnet) and the
//     @shortpaid/receipts/verify subpath
// Source: the local tarballs from scripts/pack-sdk.ts (default), or with --registry the published versions from the
// npm registry, whose dist.integrity must equal the local tarballs'. Writes evidence/sdk/consumer-<utc>.json.
//
// usage: node scripts/pack-sdk.ts && node scripts/sdk-consumer-test.ts [--registry]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const fromRegistry = process.argv.includes('--registry');
const artifacts = JSON.parse(readFileSync(join(root, 'dist/sdk/artifacts.json'), 'utf8')) as {
  package: string;
  version: string;
  tarball: string;
  sha256: string;
  integrity: string;
}[];
for (const a of artifacts) {
  const h = createHash('sha256')
    .update(readFileSync(join(root, a.tarball)))
    .digest('hex');
  if (h !== a.sha256) throw new Error(`${a.tarball} does not match artifacts.json`);
}
const RECEIPT = 'evidence/receipts/receipt-20261221T083520Z/receipt.json';

const dir = mkdtempSync(join(tmpdir(), 'shortpaid-consumer-'));
const run = (cmd: string, args: string[]) =>
  execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
writeFileSync(
  join(dir, 'package.json'),
  JSON.stringify({ name: 'consumer', private: true, type: 'module' }, null, 2),
);
copyFileSync(join(root, RECEIPT), join(dir, 'receipt.json'));
// the registry's record of each published version must be the exact bytes built here
const registry: Record<string, { integrity: string; tarball: string } | null> = {};
if (fromRegistry)
  for (const a of artifacts) {
    const v = JSON.parse(run('npm', ['view', `${a.package}@${a.version}`, 'dist', '--json'])) as {
      integrity: string;
      tarball: string;
    };
    registry[a.package] = { integrity: v.integrity, tarball: v.tarball };
    if (v.integrity !== a.integrity)
      throw new Error(`${a.package}@${a.version} on the registry differs from the local build`);
  }
else mkdirSync(join(dir, 'vendor'));
if (!fromRegistry)
  for (const a of artifacts)
    copyFileSync(join(root, a.tarball), join(dir, 'vendor', a.tarball.split('/').at(-1)!));
run('npm', [
  'install',
  '--no-audit',
  '--no-fund',
  ...artifacts.map((a) =>
    fromRegistry ? `${a.package}@${a.version}` : `./vendor/${a.tarball.split('/').at(-1)}`,
  ),
  'typescript@5.9.3',
  '@types/node@22',
]);

writeFileSync(
  join(dir, 'tsconfig.json'),
  JSON.stringify({
    compilerOptions: {
      target: 'ES2023',
      module: 'nodenext',
      moduleResolution: 'nodenext',
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      allowImportingTsExtensions: true,
      noEmit: true,
      // the consumer's own code only; the shipped declarations must be complete enough to need nothing else
      skipLibCheck: false,
      types: ['node'],
    },
    files: ['consumer.ts'],
  }),
);
writeFileSync(
  join(dir, 'consumer.ts'),
  `import { readFileSync } from 'node:fs';
import { evaluate, obligationKey, obligationMemo, parseStroops, type IntentRecord, type LedgerOperation } from '@shortpaid/core';
import { receiptIdValid, verifyReceiptSignature, type SignedReceipt, type ReceiptV1 } from '@shortpaid/receipts';

const RECEIVING = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const CUSTOMER = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const intent: IntentRecord = {
  id: 'order-1', externalId: 'order-1', network: 'testnet', asset: { type: 'native' }, destination: RECEIVING,
  memo: { type: 'text', value: 'order-1' }, amountStroops: parseStroops('2.5'),
  createdAt: '2026-12-20T10:00:00Z', expiryAt: '2026-12-20T11:00:00Z', recipient: CUSTOMER,
};
const op: LedgerOperation = {
  operationId: '900', txHash: 'a'.repeat(64), network: 'testnet', type: 'payment', source: CUSTOMER,
  destination: RECEIVING, asset: { type: 'native' }, amountStroops: 25_000_000n, memo: { type: 'text', value: 'order-1' },
  success: true, closedAt: '2026-12-20T10:01:00Z',
};
const [v] = evaluate({
  intents: [intent], ops: [op], provider: { 'order-1': { state: 'pending_sender', version: 1 } },
  now: '2026-12-20T10:05:00Z', ledger: 'ok', policy: { version: 'consumer', graceMs: 30_000 },
});
const signed = JSON.parse(readFileSync('receipt.json', 'utf8')) as SignedReceipt<ReceiptV1>;
const tampered: SignedReceipt<ReceiptV1> = JSON.parse(JSON.stringify(signed));
(tampered.receipt as { disposition: string }).disposition = 'NO_PAYOUT';
console.log(JSON.stringify({
  verdict: { classification: v?.classification, proposal: v?.proposal, operations: v?.operationIds },
  obligationKey: obligationKey('testnet', '900'),
  payoutMemo: obligationMemo('testnet', '900'),
  realReceipt: { schema: signed.receipt.schema, idValid: receiptIdValid(signed.receipt), signatureValid: verifyReceiptSignature(signed) },
  tamperedReceipt: { idValid: receiptIdValid(tampered.receipt), signatureValid: verifyReceiptSignature(tampered) },
}));
`,
);
run('npx', ['tsc', '-p', 'tsconfig.json']);
const out = JSON.parse(run(process.execPath, ['consumer.ts']).trim()) as {
  verdict: { classification: string; proposal: boolean };
  payoutMemo: string;
  realReceipt: { idValid: boolean; signatureValid: boolean };
  tamperedReceipt: { idValid: boolean; signatureValid: boolean };
};
// CommonJS consumers: require() of the ES modules
writeFileSync(
  join(dir, 'consumer.cjs'),
  `const core = require('@shortpaid/core');
const receipts = require('@shortpaid/receipts');
console.log(JSON.stringify({ memo: core.obligationMemo('testnet', '900'), verify: typeof receipts.verifyReceiptSignature }));
`,
);
const cjs = JSON.parse(run(process.execPath, ['consumer.cjs']).trim()) as { memo: string; verify: string };
// the standalone verifier: the bin, offline and against Stellar testnet, and the importable subpath
const bin = (args: string[]) => {
  const r = spawnSync(join(dir, 'node_modules/.bin/shortpaid-verify-receipt'), args, {
    cwd: dir,
    encoding: 'utf8',
  });
  return { exitCode: r.status, lastLine: (r.stdout.trim().split('\n').at(-1) ?? '').slice(0, 200) };
};
const verifierOffline = bin(['receipt.json', '--offline']);
const verifierTestnet = bin(['receipt.json']);
const tamperedFile = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')) as {
  receipt: { disposition: string };
};
tamperedFile.receipt.disposition = 'NO_PAYOUT';
writeFileSync(join(dir, 'tampered.json'), JSON.stringify(tamperedFile));
const verifierTampered = bin(['tampered.json', '--offline']);
writeFileSync(
  join(dir, 'subpath.mjs'),
  `import { readFileSync } from 'node:fs';
import { verifyReceipt, exitCodeFor } from '@shortpaid/receipts/verify';
const claims = await verifyReceipt(JSON.parse(readFileSync('receipt.json', 'utf8')), { horizon: 'https://horizon-testnet.stellar.org', offline: true, maxPages: 5 });
console.log(JSON.stringify({ exitCode: exitCodeFor(claims), claims: claims.length }));
`,
);
const subpath = JSON.parse(run(process.execPath, ['subpath.mjs']).trim()) as {
  exitCode: number;
  claims: number;
};
const pass =
  cjs.memo === out.payoutMemo &&
  cjs.verify === 'function' &&
  // offline the chain is not read: signatures pass, chain claims are UNAVAILABLE, so the honest exit is 3
  verifierOffline.exitCode === 3 &&
  // testnet may be unreachable or reset: 3 (unavailable) is reported, never counted as a pass or a failure here
  (verifierTestnet.exitCode === 0 || verifierTestnet.exitCode === 3) &&
  verifierTampered.exitCode === 1 &&
  subpath.exitCode === 3 &&
  out.verdict.classification === 'MATCHED' &&
  out.verdict.proposal === true &&
  out.realReceipt.idValid &&
  out.realReceipt.signatureValid &&
  !out.tamperedReceipt.idValid &&
  !out.tamperedReceipt.signatureValid;
const installed = JSON.parse(run('npm', ['ls', '--json', '--depth=0'])) as {
  dependencies: Record<string, { version: string; resolved?: string }>;
};
const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
mkdirSync(join(root, 'evidence/sdk'), { recursive: true });
const evidence = {
  schema: 'shortpaid.sdk-consumer/1',
  ran_utc: new Date().toISOString(),
  git_revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  node: process.version,
  consumer:
    'fresh directory outside the repository; strict tsc against the shipped declarations; run with plain node',
  artifacts,
  installed: Object.fromEntries(Object.entries(installed.dependencies).map(([k, d]) => [k, d.version])),
  source: fromRegistry ? 'npm registry' : 'local tarballs (dist/sdk)',
  registry: fromRegistry ? registry : null,
  receipt_checked: RECEIPT,
  output: out,
  commonjs: cjs,
  verifier: {
    bin_offline: verifierOffline,
    bin_testnet: verifierTestnet,
    bin_tampered: verifierTampered,
    subpath,
  },
  pass,
};
writeFileSync(
  join(root, `evidence/sdk/consumer-${fromRegistry ? 'registry-' : ''}${ts}.json`),
  JSON.stringify(evidence, null, 2) + '\n',
);
console.log(JSON.stringify(evidence, null, 2));
if (!pass) process.exit(1);
