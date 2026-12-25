/// <reference lib="dom" />
// Judge-path verification: drives the BUILT static site in a real browser (Playwright + axe).
//
//   pnpm build && pnpm verify:judge
//
// Checks: walkthrough replay reproduces every recorded evaluation; grace-period slider behaves; live Horizon verify
// (success path AND a deliberately wrong claim); invalid/unknown hashes; 360 px layout; keyboard reach; axe
// accessibility; the page makes only GET requests (read-only); the built bundle carries no secret-shaped strings or
// mutation endpoints. Live checks need the public testnet: if it is unreachable they are reported SKIPPED (exit 3),
// never passed.
import { AxeBuilder } from '@axe-core/playwright';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';

const PORT = 4179;
const BASE = `http://127.0.0.1:${PORT}`;
type R = { id: string; status: 'PASS' | 'FAIL' | 'SKIP'; detail: string };
const results: R[] = [];
const rec = (id: string, ok: boolean | 'skip', detail: string) =>
  void results.push({ id, status: ok === 'skip' ? 'SKIP' : ok ? 'PASS' : 'FAIL', detail });

if (!existsSync('apps/web/dist/index.html')) {
  console.error('apps/web/dist missing: run `pnpm build` first');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync('evidence/manifest.json', 'utf8')) as {
  runs: { run_id: string; counted: boolean }[];
};
const runId = manifest.runs.filter((r) => r.counted).at(-1)?.run_id as string;
const run = JSON.parse(readFileSync(`evidence/runs/${runId}/run.json`, 'utf8')) as {
  cases: {
    case: string;
    kind: string;
    customer_tx: { hash: string };
    recovery: null | { outbound_tx_hash: string };
    expected_amount: string;
  }[];
};
const missed = run.cases.find((c) => c.kind === 'missed' && c.recovery)!;

// ---------- static bundle scan (R18) ----------
function scanBundle() {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk('apps/web/dist');
  const bad: string[] = [];
  for (const f of files) {
    if (!/\.(js|html|css|json|map)$/.test(f)) continue;
    const t = readFileSync(f, 'utf8');
    if (/\bS[A-Z2-7]{55}\b/.test(t)) bad.push(`${f}: Stellar secret-key shape`);
    if (/BEGIN [A-Z ]*PRIVATE KEY/.test(t)) bad.push(`${f}: private key block`);
    if (/operator[-_]?token/i.test(t)) bad.push(`${f}: operator token reference`);
    if (f.endsWith('.js') && /method\s*:\s*["'`](POST|PUT|PATCH|DELETE)["'`]/i.test(t))
      bad.push(`${f}: non-GET fetch`);
    if (f.endsWith('.js') && /\/api\/cases|\/recovery-claim|\/approve/.test(t))
      bad.push(`${f}: operator/provider endpoint string`);
  }
  rec(
    'R18 public bundle: no secrets, no mutation routes',
    bad.length === 0,
    bad.length ? bad.join('; ') : `${files.length} files scanned`,
  );
}
scanBundle();

// ---------- serve + browse ----------
const server = spawn(
  'pnpm',
  [
    '--filter',
    '@shortpaid/web',
    'exec',
    'vite',
    'preview',
    '--port',
    String(PORT),
    '--strictPort',
    '--host',
    '127.0.0.1',
  ],
  { stdio: 'ignore' },
);
async function up() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(BASE)).ok) return true;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

const csp =
  /Content-Security-Policy:\s*(.+)/.exec(readFileSync('apps/web/public/_headers', 'utf8'))?.[1]?.trim() ?? '';
if (!csp) throw new Error('no Content-Security-Policy found in apps/web/public/_headers');
// vite preview does not apply _headers, so apply the same CSP to every response from the site: any violation (inline
// style, external script, a request to a host not allow-listed) shows up as a console error and fails the run.
const applyCsp = async (c: BrowserContext) =>
  c.route(`${BASE}/**`, async (route) => {
    const resp = await route.fetch();
    await route.fulfill({ response: resp, headers: { ...resp.headers(), 'content-security-policy': csp } });
  });

const browser = await chromium.launch();
const nonGet: string[] = [];
const consoleErrors: string[] = [];
let liveReachable = false;
try {
  if (!(await up())) throw new Error('preview server did not start');
  try {
    liveReachable = (
      await fetch('https://horizon-testnet.stellar.org/', { signal: AbortSignal.timeout(8000) })
    ).ok;
  } catch {
    liveReachable = false;
  }
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const watch = (p: Page) => {
    p.on('request', (r) => r.method() !== 'GET' && nonGet.push(`${r.method()} ${r.url()}`));
    p.on('console', (m) => {
      // Horizon legitimately answers 404 for an unknown transaction hash; Chrome logs that as a console error
      if (m.type() === 'error' && !m.location().url.startsWith('https://horizon-testnet.stellar.org/'))
        consoleErrors.push(`${m.text()} @ ${m.location().url}`);
    });
    p.on('pageerror', (e) => consoleErrors.push(String(e)));
  };
  await applyCsp(ctx);
  const page = await ctx.newPage();
  watch(page);

  // home
  await page.goto(BASE);
  const h1 = await page.locator('h1').innerText();
  rec(
    'home: headline and fixture/testnet banner',
    /never two/i.test(h1) && (await page.locator('.banner').innerText()).includes('testnet only'),
    h1,
  );
  await page.locator('.stat').first().waitFor({ timeout: 10_000 });
  rec(
    'home: recorded results are loaded from the manifest',
    (await page.locator('.stat').count()) >= 3,
    `${await page.locator('.stat').count()} stat tiles`,
  );

  // walkthrough: replay reproduces every recorded evaluation
  await page.goto(`${BASE}/demo?run=${runId}&case=${missed.case}`);
  await page.waitForSelector('summary:has-text("Recorded evaluations reproduced")');
  const sum = await page.locator('summary').first().innerText();
  const m = /(\d+) of (\d+)/.exec(sum);
  rec(
    'walkthrough: replay reproduces all recorded evaluations',
    !!m && m[1] === m[2] && Number(m[2]) > 0 && /all match/.test(sum),
    sum.replace(/\s+/g, ' '),
  );
  const setT = async (t: number) => {
    await page.locator('#t').evaluate((el, v) => {
      const input = el as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, String(v));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, t);
  };
  await setT(10);
  const early = await page.locator('p[aria-live="polite"]').innerText();
  await setT(31);
  const late = await page.locator('p[aria-live="polite"]').innerText();
  rec(
    'walkthrough: inside grace = held, no proposal (10 s)',
    /WAITING|hold|MATCHED/.test(early) && /proposal: no/.test(early) && /WITHIN_GRACE/.test(early),
    early,
  );
  rec(
    'walkthrough: after grace = MATCHED with proposal (31 s)',
    /MATCHED/.test(late) && /proposal: yes/.test(late),
    late,
  );
  rec(
    'walkthrough: shows one recovery and a refused second approval',
    /refused/.test(await page.locator('main').innerText()) &&
      /FINAL_CONFIRMED/.test(await page.locator('main').innerText()),
    'step 4 text',
  );
  // replay sandbox: exactly one approval can win, the others are refused
  await page.click('button:has-text("Operator A approves")');
  await page.click('button:has-text("Operator B approves")');
  await page.click('button:has-text("Execute again")');
  const slog = await page.locator('ol[aria-live="polite"]').innerText();
  rec(
    'sandbox: A approves once, B is denied ALREADY_RECOVERED, execute returns the same hash',
    /Operator A: APPROVED/.test(slog) &&
      /Operator B: DENIED, ALREADY_RECOVERED/.test(slog) &&
      /SAME transaction/.test(slog),
    slog.replace(/\s+/g, ' ').slice(0, 200),
  );
  // adverse case must never show a recovery
  const adverse = run.cases.find((c) => c.kind === 'adverse_memo' || c.kind === 'adverse_amount');
  if (adverse) {
    await page.goto(`${BASE}/demo?run=${runId}&case=${adverse.case}`);
    await page.waitForSelector('text=No recovery was made');
    rec(`walkthrough: adverse case ${adverse.case} shows no recovery`, true, 'No recovery was made');
  }

  // record
  await page.goto(`${BASE}/record/${runId}`);
  await page.waitForSelector('table');
  rec(
    'record: run page lists every case and the audit log',
    (await page.locator('table').first().locator('tbody tr').count()) === run.cases.length &&
      (await page.locator('text=Audit log').count()) > 0,
    `${run.cases.length} cases`,
  );

  // verify (live)
  if (!liveReachable) {
    rec('verify: live success path', 'skip', 'public testnet Horizon unreachable from this machine');
    rec('verify: wrong claim is flagged', 'skip', 'public testnet Horizon unreachable from this machine');
    rec(
      'verify: unknown hash reported not found',
      'skip',
      'public testnet Horizon unreachable from this machine',
    );
  } else {
    await page.goto(`${BASE}/verify?tx=${missed.recovery!.outbound_tx_hash}`);
    await page.waitForSelector('text=/Found, successful|Found, FAILED|not found|Could not confirm/', {
      timeout: 30000,
    });
    const txt = await page.locator('main').innerText();
    rec(
      'verify: live success path',
      /Found, successful/.test(txt) && txt.includes(missed.expected_amount),
      'payout transaction read from Horizon by the browser',
    );
    await page.fill('#amt', '999.0000000');
    await page.click('button:has-text("Check on testnet")');
    await page.waitForSelector('text=does NOT match', { timeout: 30000 });
    rec('verify: wrong claim is flagged', true, 'claimed 999 XLM -> "does NOT match"');
    await page.goto(`${BASE}/verify?tx=${'ab'.repeat(32)}`);
    await page.waitForSelector('text=/not found|Could not confirm/', { timeout: 30000 });
    rec(
      'verify: unknown hash reported not found',
      /not found/i.test(await page.locator('main').innerText()),
      'random 64-hex hash',
    );
  }
  // resolution receipts: listed with their verifier results and refusals; a payout is checked live on demand
  await page.goto(`${BASE}/verify`);
  await page.waitForSelector('h3:has-text("resolution-receipt/2")', { timeout: 15000 });
  const rtxt = await page.locator('main').innerText();
  rec(
    'verify: receipts listed (v1 and v2) with verifier exits and refusals',
    /resolution-receipt\/1/.test(rtxt) &&
      /resolution-receipt\/2/.test(rtxt) &&
      (rtxt.match(/refused as required/g) ?? []).length === 3,
    'v1 + v2; 3 refusals refused as required',
  );
  if (liveReachable) {
    await page.locator('button:has-text("Check this payout on testnet")').last().click();
    await page.waitForSelector('text=/Found, successful|not found|Could not confirm/', { timeout: 30000 });
    rec(
      'verify: a receipt payout re-read live',
      /Found, successful/.test(await page.locator('main').innerText()),
      'v2 receipt payout read from Horizon by the browser',
    );
  } else rec('verify: a receipt payout re-read live', 'skip', 'testnet unreachable');
  // real provider page (SP-ANCHOR-1): saved anchor snapshot + live ledger re-read
  await page.goto(`${BASE}/provider`);
  await page.waitForSelector('table tbody tr');
  const anchorRows = await page.locator('table tbody tr').count();
  rec('provider: all anchor cases listed', anchorRows === 8, `${anchorRows} rows`);
  rec(
    'provider: snapshot and live labels both shown',
    (await page.locator('.badge-anchor').count()) > 0 && (await page.locator('.badge-live').count()) > 0,
    'INDEPENDENT TESTNET ANCHOR · SNAPSHOT + LIVE TESTNET VERIFICATION',
  );
  if (liveReachable) {
    await page.click('button:has-text("Re-read every payment on testnet")');
    await page.waitForFunction(() => document.querySelectorAll('table .status').length === 8, null, {
      timeout: 90_000,
    });
    const okCount = await page.locator('table .status.ok').count();
    rec('provider: every declared payment re-read live and matches', okCount === 8, `${okCount}/8 ✓`);
  } else rec('provider: every declared payment re-read live and matches', 'skip', 'testnet unreachable');

  // testnet unavailable: the browser must say so, never claim verification
  const offline = await browser.newContext();
  await applyCsp(offline);
  await offline.route('https://horizon-testnet.stellar.org/**', (r) => r.abort('internetdisconnected'));
  const op = await offline.newPage();
  await op.goto(`${BASE}/provider`);
  await op.waitForSelector('table tbody tr');
  await op.click('button:has-text("Re-read every payment on testnet")');
  await op.waitForFunction(() => document.querySelectorAll('table .status').length === 8, null, {
    timeout: 60_000,
  });
  const warn = await op.locator('table .status.warn').count();
  const falseOk = await op.locator('table .status.ok').count();
  rec(
    'testnet down: provider page reports unreachable, claims nothing',
    // N1 ("did not pay") is a checked absence: with testnet down it is unreachable too, never a bare ✓ (takeover H8)
    warn === 8 && falseOk === 0,
    `${warn} unreachable, ${falseOk} ok`,
  );
  await op.goto(`${BASE}/verify?tx=${'ab'.repeat(32)}`);
  await op.waitForSelector('text=/Could not confirm|unreachable/i', { timeout: 30000 });
  rec(
    'testnet down: verify page says it could not confirm',
    !/Found, successful/.test(await op.locator('main').innerText()),
    'no success shown',
  );
  await offline.close();

  await page.goto(`${BASE}/verify?tx=not-a-hash`);
  await page.waitForSelector('text=/Could not confirm/');
  rec('verify: malformed hash rejected without any request', true, 'format error shown');

  // unknown route
  await page.goto(`${BASE}/no-such-page`);
  rec(
    'unknown route shows a not-found page',
    (await page.locator('h1').innerText()) === 'Not found',
    'h1 Not found',
  );

  // keyboard: skip link is the first tab stop; nav reachable
  await page.goto(BASE);
  await page.keyboard.press('Tab');
  rec(
    'keyboard: first Tab lands on the skip link',
    (await page.evaluate(() => document.activeElement?.textContent)) === 'Skip to content',
    'skip link focused',
  );
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  rec(
    'keyboard: nav links reachable by Tab',
    (await page.evaluate(() => document.activeElement?.closest('nav') !== null)) === true,
    'focus inside nav',
  );

  // mobile 360 px + axe on every route
  const mobile = await browser.newContext({ viewport: { width: 360, height: 740 } });
  await applyCsp(mobile);
  const mp = await mobile.newPage();
  watch(mp);
  const routes = [
    '/',
    `/demo?run=${runId}&case=${missed.case}`,
    '/record',
    `/record/${runId}`,
    '/verify',
    '/provider',
    '/docs',
    '/watch',
  ];
  for (const r of routes) {
    await mp.goto(BASE + r);
    await mp.waitForLoadState('networkidle');
    await mp.waitForTimeout(300);
    const over = await mp.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    rec(`mobile 360px: no horizontal page overflow ${r.split('?')[0]}`, over <= 1, `overflow ${over}px`);
    const ax = await new AxeBuilder({ page: mp }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const serious = ax.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    rec(
      `axe wcag2a/aa ${r.split('?')[0]}`,
      serious.length === 0,
      serious.length
        ? serious.map((v) => `${v.id}(${v.nodes.length})`).join(', ')
        : `${ax.violations.length} minor/moderate, 0 serious/critical`,
    );
  }
  rec(
    'read-only: the browser made no non-GET request',
    nonGet.length === 0,
    nonGet.length ? nonGet.join('; ') : 'GET only',
  );
  rec(
    'no browser console errors or uncaught exceptions',
    consoleErrors.length === 0,
    consoleErrors.join(' | ').slice(0, 300) || 'none',
  );
} catch (e) {
  rec('harness', false, (e as Error).stack?.split('\n').slice(0, 3).join(' ') ?? String(e));
} finally {
  await browser.close();
  server.kill();
}

const w = Math.max(...results.map((r) => r.id.length));
for (const r of results) console.log(`${r.status.padEnd(5)} ${r.id.padEnd(w)}  ${r.detail}`);
const fail = results.filter((r) => r.status === 'FAIL').length;
const skip = results.filter((r) => r.status === 'SKIP').length;
console.log(`\n${results.filter((r) => r.status === 'PASS').length} passed, ${fail} failed, ${skip} skipped`);
if (fail) process.exit(1);
if (skip) {
  console.log('INCOMPLETE: live checks skipped (no public testnet reachability); not a full pass');
  process.exit(3);
}
console.log('JUDGE PATH VERIFIED');
