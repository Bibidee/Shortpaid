// Builds the publishable npm artifacts of the two library packages an outside project uses:
//   @shortpaid/core     : the pure matcher, amounts, memos, canonical JSON, obligation keys, recovery states
//   @shortpaid/receipts : exception reports, shared reports, resolution receipts, attestations, and the standalone
//                         receipt verifier (`shortpaid-verify-receipt`, also importable as @shortpaid/receipts/verify)
// Each is compiled to ES modules with type declarations and packed with `npm pack` into dist/sdk/, with a sha256 and
// the file list of every tarball in dist/sdk/artifacts.json. The build refuses a tarball holding anything that looks
// like a secret. Packing publishes nothing: publication is a separate, owner-authorized step (docs/sdk.md, "Release").
//
// usage: node scripts/pack-sdk.ts
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

export const SDK_VERSION = '0.1.0';
const REPO = 'https://github.com/Bibidee/Shortpaid';
const root = resolve(import.meta.dirname, '..');
const out = join(root, 'dist/sdk');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const README_NOTE = `
## Scope and status

- Stellar **testnet** tooling. Nothing in these packages holds or moves funds; no signing key for funds is needed.
- Version ${SDK_VERSION} is the first public release. The API may change before 1.0.
- Not an independent professional audit: the checks are automated tests and an agent-performed review.
- Documentation: ${REPO}/blob/main/docs/sdk.md · Security: ${REPO}/blob/main/SECURITY.md
`;

const PACKAGES = [
  {
    dir: 'core',
    description:
      'Shortpaid core: a pure, deterministic matcher between payment-provider records and Stellar ledger payments, with exact amounts, memo identity, canonical JSON, obligation keys and recovery states.',
    keywords: ['stellar', 'reconciliation', 'payments', 'testnet', 'ledger', 'matching'],
    deps: {} as Record<string, string>,
    verifier: false,
    readme: `# @shortpaid/core

Pure, deterministic classification of payment-provider records against Stellar ledger payments. No I/O, no keys.

\`\`\`sh
npm install @shortpaid/core
\`\`\`

\`\`\`ts
import { evaluate, obligationKey, obligationMemo, parseStroops, formatStroops } from '@shortpaid/core';

// one verdict per provider intent (MATCHED, UNDERPAID, OVERPAID, WRONG_ASSET, …) with the operations it used
const verdicts = evaluate({ intents, ops, provider, now, ledger: 'ok', policy: { version: 'mine', graceMs: 30_000 } });

// the identity of a recovery obligation: derived from the inbound ledger operation only
obligationKey('testnet', '1234567890'); // sha256 hex
obligationMemo('testnet', '1234567890'); // "sp:" + 16 hex: the memo a recovery payout carries
\`\`\`

Amounts are integer stroops (\`bigint\`): \`parseStroops('2.5')\` and \`formatStroops(25_000_000n)\` convert exactly.
`,
  },
  {
    dir: 'receipts',
    description:
      'Shortpaid receipts: canonical exception reports, privacy-preserving shared reports, resolution receipts, Ed25519 attestations and a standalone receipt verifier for Stellar payment reconciliation.',
    keywords: ['stellar', 'reconciliation', 'receipts', 'ed25519', 'attestation', 'verifier', 'testnet'],
    deps: { '@shortpaid/core': SDK_VERSION, '@stellar/stellar-sdk': '17.5.0' } as Record<string, string>,
    verifier: true,
    readme: `# @shortpaid/receipts

Canonical exception reports, shared (redacted) reports, resolution receipts and Ed25519 attestations, plus an
independent verifier for resolution receipts.

\`\`\`sh
npm install @shortpaid/receipts
\`\`\`

\`\`\`ts
import { receiptIdValid, verifyReceiptSignature } from '@shortpaid/receipts';
receiptIdValid(signed.receipt); // the id is the digest of the receipt's canonical JSON
verifyReceiptSignature(signed); // the issuer key signed exactly this receipt: proves WHO said it, not that it is true
\`\`\`

## Verify a receipt (no install needed)

\`\`\`sh
npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json            # re-reads Stellar testnet
npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json --offline  # signatures and consistency only; exits 3
\`\`\`

Every claim gets one class: CHAIN_VERIFIED, SIGNATURE_VERIFIED, INTERNALLY_CONSISTENT, ISSUER_ASSERTION,
CONTRADICTED, INCOMPLETE, UNAVAILABLE or UNSUPPORTED. Exit code 0: every checkable claim verified; 1: a contradiction
or tampering; 3: something could not be read or was incomplete, including the chain in --offline mode (never a
pass). The verifier imports nothing from
these packages and no Stellar SDK. It is also importable:

\`\`\`ts
import { verifyReceipt, exitCodeFor } from '@shortpaid/receipts/verify';
\`\`\`
`,
  },
];

// A tarball must not carry anything that looks like a credential.
const SECRET_PATTERNS: [string, RegExp][] = [
  ['Stellar secret seed', /\bS[A-Z2-7]{55}\b/],
  ['npm token', /\bnpm_[A-Za-z0-9]{20,}/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['npm auth setting', /_authToken\s*=/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{20,}/],
];

const tsc = join(root, 'node_modules/.bin/tsc');
const results: Record<string, unknown>[] = [];
for (const p of PACKAGES) {
  const pkgSrc = join(root, 'packages', p.dir, 'src');
  const stage = join(out, p.dir);
  const src = join(stage, 'src');
  mkdirSync(src, { recursive: true });
  for (const f of readdirSync(pkgSrc).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')))
    copyFileSync(join(pkgSrc, f), join(src, f));
  if (p.verifier) copyFileSync(join(root, 'scripts/receipt-verify.ts'), join(src, 'verify.ts'));
  const tsconfig = join(stage, 'tsconfig.build.json');
  writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        target: 'ES2023',
        lib: ['ES2023'],
        module: 'nodenext',
        moduleResolution: 'nodenext',
        strict: true,
        noUncheckedIndexedAccess: true,
        allowImportingTsExtensions: true,
        rewriteRelativeImportExtensions: true,
        verbatimModuleSyntax: true,
        declaration: true,
        skipLibCheck: true,
        types: ['node'],
        typeRoots: [join(root, 'node_modules/@types')],
        rootDir: src,
        outDir: join(stage, 'dist'),
        // a dependent package compiles against the already-built declarations, as a consumer would
        paths: { '@shortpaid/core': [join(out, 'core/dist/index.d.ts')] },
      },
      files: readdirSync(src).map((f) => join(src, f)),
    }),
  );
  execFileSync(tsc, ['-p', tsconfig], { stdio: 'inherit', cwd: root });
  rmSync(tsconfig);
  rmSync(src, { recursive: true });
  const exports: Record<string, unknown> = {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    './package.json': './package.json',
  };
  const bin: Record<string, string> = {};
  if (p.verifier) {
    exports['./verify'] = { types: './dist/verify.d.ts', default: './dist/verify.js' };
    mkdirSync(join(stage, 'bin'));
    const binFile = join(stage, 'bin/shortpaid-verify-receipt.js');
    writeFileSync(
      binFile,
      "#!/usr/bin/env node\nimport { main } from '../dist/verify.js';\nawait main(process.argv.slice(2));\n",
    );
    chmodSync(binFile, 0o755);
    bin['shortpaid-verify-receipt'] = 'bin/shortpaid-verify-receipt.js';
  }
  const manifest = {
    name: `@shortpaid/${p.dir}`,
    version: SDK_VERSION,
    description: p.description,
    keywords: p.keywords,
    license: 'MIT',
    author: 'Shortpaid contributors',
    homepage: `${REPO}/blob/main/docs/sdk.md`,
    repository: { type: 'git', url: `git+${REPO}.git`, directory: `packages/${p.dir}` },
    bugs: { url: `${REPO}/issues` },
    type: 'module',
    engines: { node: '>=22.18.0' },
    exports,
    types: './dist/index.d.ts',
    ...(p.verifier ? { bin } : {}),
    files: ['dist', ...(p.verifier ? ['bin'] : []), 'README.md', 'LICENSE', 'SECURITY.md'],
    sideEffects: false,
    dependencies: p.deps,
    publishConfig: { access: 'public' },
  };
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  copyFileSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
  copyFileSync(join(root, 'SECURITY.md'), join(stage, 'SECURITY.md'));
  writeFileSync(join(stage, 'README.md'), p.readme + README_NOTE);
  const packed = JSON.parse(
    execFileSync('npm', ['pack', '--json', '--pack-destination', out], { cwd: stage, encoding: 'utf8' }),
  ) as { filename: string; integrity: string; shasum: string; files: { path: string }[] }[];
  const info = packed[0]!;
  for (const f of info.files) {
    const text = readFileSync(join(stage, f.path), 'utf8');
    for (const [what, re] of SECRET_PATTERNS)
      if (re.test(text))
        throw new Error(`refusing: ${f.path} in ${manifest.name} looks like it holds a ${what}`);
  }
  const bytes = readFileSync(join(out, info.filename));
  results.push({
    package: manifest.name,
    version: SDK_VERSION,
    tarball: `dist/sdk/${info.filename}`,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    // what the npm registry reports as dist.integrity and dist.shasum for these same bytes
    integrity: info.integrity,
    shasum: info.shasum,
    files: info.files.map((f) => f.path).sort(),
  });
}
writeFileSync(join(out, 'artifacts.json'), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify(results, null, 2));
