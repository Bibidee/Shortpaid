// Builds publish-ready npm artifacts for the two library packages an outside project would use (post-takeover §16):
//   @shortpaid/core     : the pure matcher, amounts, memos, canonical JSON, obligation keys, recovery states
//   @shortpaid/receipts : exception reports, shared reports, resolution receipts, attestations
// Each is compiled to ES modules with type declarations and packed with `npm pack` into dist/sdk/. NOTHING is
// published: every artifact keeps "private": true, so `npm publish` refuses it until the owner authorizes a release
// and removes that line.
//
// usage: node scripts/pack-sdk.ts
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'dist/sdk');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const PACKAGES = [
  {
    dir: 'core',
    description:
      'Shortpaid core: a pure, deterministic matcher between payment-provider records and Stellar ledger payments, with exact amounts, memo identity, canonical JSON and recovery states.',
    deps: {} as Record<string, string>,
  },
  {
    dir: 'receipts',
    description:
      'Shortpaid receipts: canonical exception reports, privacy-preserving shared reports, resolution receipts and Ed25519 attestations for Stellar payment reconciliation.',
    deps: { '@shortpaid/core': '0.1.0', '@stellar/stellar-sdk': '17.5.0' },
  },
];

const tsc = join(root, 'node_modules/.bin/tsc');
const results: Record<string, unknown>[] = [];
for (const p of PACKAGES) {
  const src = join(root, 'packages', p.dir, 'src');
  const stage = join(out, p.dir);
  mkdirSync(stage, { recursive: true });
  const files = readdirSync(src)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => join(src, f));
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
      files,
    }),
  );
  execFileSync(tsc, ['-p', tsconfig], { stdio: 'inherit', cwd: root });
  rmSync(tsconfig);
  const manifest = {
    name: `@shortpaid/${p.dir}`,
    version: '0.1.0',
    // kept until the owner authorizes publication: `npm publish` refuses a private package
    private: true,
    description: p.description,
    license: 'MIT',
    type: 'module',
    engines: { node: '>=22.18.0' },
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    types: './dist/index.d.ts',
    files: ['dist', 'README.md', 'LICENSE'],
    sideEffects: false,
    dependencies: p.deps,
    repository: { type: 'git', url: 'https://github.com/bibidee/shortpaid' },
  };
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  copyFileSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
  writeFileSync(
    join(stage, 'README.md'),
    `# @shortpaid/${p.dir}\n\n${p.description}\n\nTestnet reconciliation tooling. See https://github.com/bibidee/shortpaid ` +
      `(docs/takeover/quickstart.md). Not published; built by scripts/pack-sdk.ts.\n`,
  );
  const tgz = execFileSync('npm', ['pack', '--silent', '--pack-destination', out], {
    cwd: stage,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .at(-1) as string;
  const bytes = readFileSync(join(out, tgz));
  results.push({
    package: manifest.name,
    tarball: `dist/sdk/${tgz}`,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
}
writeFileSync(join(out, 'artifacts.json'), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify(results, null, 2));
