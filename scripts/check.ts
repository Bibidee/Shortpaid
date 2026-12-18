// The single deterministic check command: format, lint, typecheck, unit + real-SQLite integration tests, build.
// No public network, no payments, no live credentials. Exits non-zero if any required step fails.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const steps: { name: string; cmd: string; args: string[] }[] = [
  { name: 'format', cmd: 'pnpm', args: ['exec', 'prettier', '--check', '.'] },
  { name: 'lint', cmd: 'pnpm', args: ['exec', 'eslint', '.'] },
  { name: 'typecheck', cmd: 'pnpm', args: ['run', 'typecheck'] },
  { name: 'test', cmd: 'pnpm', args: ['exec', 'vitest', 'run'] },
  { name: 'build', cmd: 'pnpm', args: ['run', 'build'] },
];

const results: { name: string; ok: boolean; seconds: number }[] = [];
for (const s of steps) {
  const t0 = Date.now();
  console.log(`\n=== check: ${s.name} ===`);
  const r = spawnSync(s.cmd, s.args, { stdio: 'inherit', env: { ...process.env, SHORTPAID_CHECK: '1' } });
  const ok = r.status === 0;
  results.push({ name: s.name, ok, seconds: Math.round((Date.now() - t0) / 100) / 10 });
  if (!ok) console.error(`\n!!! check step FAILED: ${s.name} (exit ${r.status ?? 'signal ' + r.signal})`);
}

console.log('\n=== check summary ===');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(10)} ${r.seconds}s`);
const failed = results.filter((r) => !r.ok);
mkdirSync('var', { recursive: true });
writeFileSync(
  'var/last-check.json',
  JSON.stringify({ at: new Date().toISOString(), results, passed: failed.length === 0 }, null, 2),
);
if (failed.length > 0) {
  console.error(`\ncheck FAILED: ${failed.map((f) => f.name).join(', ')}`);
  process.exit(1);
}
console.log('\ncheck PASSED');
