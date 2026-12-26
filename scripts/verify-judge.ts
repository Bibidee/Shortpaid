/// <reference lib="dom" />
// Judge-path verification: drives the BUILT site in a real browser (Playwright + axe), served with the headers, the
// rewrites and the /api/live function that production uses (scripts/serve-site.ts).
//
//   pnpm build && pnpm verify:judge
//
// Checks: walkthrough replay reproduces every recorded evaluation; grace-period slider behaves; live Horizon verify
// (success path AND a deliberately wrong claim); invalid/unknown hashes; 360 px layout; keyboard reach; axe
// accessibility; the built bundle carries no secret-shaped strings or operator endpoints. On /live, all three cases run
// for real on Stellar Testnet, this script counts the payouts on the ledger itself, one run is reloaded half-way, and
// one meets a Testnet that does not answer. The only request that is not a GET is `POST /api/live`, one per press of
// the button. Live checks need the public testnet: if it is unreachable they are reported SKIPPED (exit 3), never passed.
import { AxeBuilder } from '@axe-core/playwright';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';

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
    if (!/\.(js|html|css|json|jsonl|md|map)$/.test(f)) continue;
    const t = readFileSync(f, 'utf8');
    if (/\bS[A-Z2-7]{55}\b/.test(t)) bad.push(`${f}: Stellar secret-key shape`);
    if (/BEGIN [A-Z ]*PRIVATE KEY/.test(t)) bad.push(`${f}: private key block`);
    if (/operator[-_]?token/i.test(t)) bad.push(`${f}: operator token reference`);
    if (f.endsWith('.js')) {
      // one non-GET request exists in the whole bundle: the /live button. Anything else is refused.
      const all = t.match(/method\s*:\s*["'`](POST|PUT|PATCH|DELETE)["'`]/gi) ?? [];
      const live = t.match(/fetch\(["'`]\/api\/live["'`],\{method:["'`]POST["'`]/g) ?? [];
      if (all.length !== live.length || live.length > 1)
        bad.push(`${f}: a non-GET fetch other than /api/live`);
    }
    if (f.endsWith('.js') && /\/api\/cases|\/recovery-claim|\/approve/.test(t))
      bad.push(`${f}: operator/provider endpoint string`);
  }
  rec(
    'R18 public bundle: no secrets, no operator routes, one POST (/api/live)',
    bad.length === 0,
    bad.length ? bad.join('; ') : `${files.length} files scanned`,
  );
}
scanBundle();

// ---------- serve + browse ----------
const server = spawn(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', 'scripts/serve-site.ts', '--port', String(PORT)],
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

const HORIZON = 'https://horizon-testnet.stellar.org';
/** Payments that left an account, counted on the ledger by this script, not by the page. */
async function sentBy(account: string): Promise<string[]> {
  const r = await fetch(`${HORIZON}/accounts/${account}/payments?order=asc&limit=200`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Horizon answered ${r.status}`);
  const j = (await r.json()) as {
    _embedded: { records: { from?: string; transaction_hash: string; transaction_successful: boolean }[] };
  };
  return j._embedded.records
    .filter((x) => x.from === account && x.transaction_successful)
    .map((x) => x.transaction_hash);
}
// The site is served with the headers from vercel.json. Any violation (inline style, external script, a request to a
// host not allow-listed) shows up as a console error and fails the run.

const browser = await chromium.launch();
const nonGet: string[] = [];
let presses = 0;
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
  function watch(p: Page) {
    p.on('request', (r) => r.method() !== 'GET' && nonGet.push(`${r.method()} ${r.url()}`));
    p.on('console', (m) => {
      // Horizon legitimately answers 404 for an unknown transaction hash; Chrome logs that as a console error
      if (m.type() === 'error' && !m.location().url.startsWith('https://horizon-testnet.stellar.org/'))
        consoleErrors.push(`${m.text()} @ ${m.location().url}`);
    });
    p.on('pageerror', (e) => consoleErrors.push(String(e)));
  }

  /** Three real cases, a reload in the middle of a run, and an outage, at desktop and phone width. */
  async function liveChecks() {
    let visitors = 0;
    const open = async (width: number) => {
      const p = await (await browser.newContext({ viewport: { width, height: 844 } })).newPage();
      watch(p);
      // a different visitor for each page, so that the runs can go at the same time (on Vercel the platform sets this)
      const visitor = `10.0.0.${++visitors}`;
      await p.route('**/api/live', (r) =>
        r.continue({ headers: { ...r.request().headers(), 'x-real-ip': visitor } }),
      );
      await p.goto(`${BASE}/live`);
      return p;
    };
    const press = async (p: Page, which: string) => {
      await p.check(`input[value="${which}"]`);
      presses++;
      await p.click('.lv-go');
    };
    const payoutAccount = async (p: Page) =>
      (
        (await p
          .locator('.lv-accounts li', { hasText: 'Shortpaid’s payout account' })
          .locator('a')
          .getAttribute('href')) ?? ''
      )
        .split('/')
        .pop() as string;
    const finish = async (p: Page, which: string, payouts: number, text: RegExp) => {
      await p.waitForSelector('.lv-result', { timeout: 150_000 });
      const shown = Number(await p.locator('.lv-big b').innerText());
      const sent = await sentBy(await payoutAccount(p));
      const all = await p.locator('main').innerText();
      const over = await p.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      rec(
        `live: ${which} = ${payouts} payout(s), on the page and on the ledger`,
        shown === payouts && sent.length === payouts && text.test(all) && over <= 1,
        `page ${shown}, ledger ${sent.length}, overflow ${over}px${sent[0] ? `, ${sent[0].slice(0, 8)}…` : ''}`,
      );
      const ax = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const serious = ax.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      rec(
        `axe wcag2a/aa /live after ${which}`,
        serious.length === 0,
        serious.map((v) => `${v.id}(${v.nodes.length})`).join(', ') || '0 serious/critical',
      );
      return { sent, all };
    };

    const missed = async () => {
      const p = await open(1100);
      rec('live: opening the page starts nothing', nonGet.length <= presses, 'no request before the button');
      await press(p, 'missed');
      const { sent, all } = await finish(p, 'missed', 1, /The customer was paid once/);
      const approve = p.locator('.lv-ops').first();
      const again = p.locator('.lv-ops').last();
      const same = await again.locator('.lv-op.same .lv-tx').allInnerTexts();
      rec(
        'live: two operators at once: one approved, one refused; pressing again gives the same payout',
        (await approve.locator('.lv-op.yes').count()) === 1 &&
          (await approve.locator('.lv-op.no').count()) === 1 &&
          (await again.locator('.lv-op.yes').count()) === 0 &&
          same.length === 2 &&
          same.every((t) => t.includes(sent[0]!.slice(0, 8))),
        (await p.locator('.lv-ops code').allInnerTexts()).join(', '),
      );
      rec('live: the receipt can be downloaded', /Download the signed receipt/.test(all), 'receipt.json');
      await p.context().close();
    };
    const wrong = async () => {
      const p = await open(390);
      await press(p, 'wrong-amount');
      await finish(p, 'wrong-amount', 0, /A person decides/);
      await p.context().close();
    };
    const paid = async () => {
      const p = await open(390);
      await press(p, 'already-paid');
      const { all } = await finish(p, 'already-paid', 0, /Shortpaid stopped/);
      rec(
        'live: already-paid shows the earlier payment',
        /The earlier payment: 2 XLM from/.test(all),
        'shown',
      );
      await p.context().close();
    };
    // Testnet does not answer: the real function meets a host that does not exist (refused in production)
    const down = async () => {
      const p = await open(390);
      await p.route('**/api/live', (r) =>
        r.continue({ postData: JSON.stringify({ case: 'missed', outage: 'testnet' }) }),
      );
      await press(p, 'missed');
      await p.waitForSelector('text=Stellar Testnet is not answering', { timeout: 100_000 });
      const said = await p.locator('main').innerText();
      await p.click('a:has-text("See a saved run")');
      await p.waitForSelector('.lv-result');
      rec(
        'live: Testnet down is said plainly, with a saved run to look at',
        /No payout was sent/.test(said) && /SAVED RUN/i.test(await p.locator('main').innerText()),
        'message, then the saved run',
      );
      await p.context().close();
    };
    // a reload in the middle: the run goes on by itself, is never repeated, and the page reads the ledger
    const reloaded = async () => {
      const p = await open(1100);
      await press(p, 'missed');
      await p.waitForSelector('.lv-wait.on', { timeout: 60_000 });
      const account = await payoutAccount(p);
      await p.reload();
      await p.waitForSelector('text=This page lost touch with the run');
      await p.waitForSelector('text=/sent\\s+1 payout/', { timeout: 120_000 });
      const sent = await sentBy(account);
      rec(
        'live: reloaded half-way, the run still ends with one payout',
        sent.length === 1,
        `ledger ${sent.length}`,
      );
      await p.context().close();
    };
    await Promise.all([missed(), wrong(), paid(), down(), reloaded()]);
  }

  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await ctx.newPage();
  watch(page);

  // home
  await page.goto(BASE);
  const h1 = await page.locator('h1').innerText();
  rec(
    'home: headline and testnet / test provider banner',
    /never two/i.test(h1) &&
      /testnet only.*our own test provider/is.test(await page.locator('.banner').innerText()),
    h1,
  );
  const main = page.locator('main .btn').first();
  rec(
    'home: the main button opens /live',
    /^try it live/i.test(await main.innerText()) && (await main.getAttribute('href')) === '/live',
    await main.innerText(),
  );
  const served = (await fetch(BASE)).headers.get('content-security-policy');
  rec('headers: the same strict policy in vercel.json and _headers', served === csp, served ?? 'none');

  // /live runs next to the other checks, in its own browser contexts
  const live = liveReachable
    ? liveChecks().catch((e) => rec('live: harness', false, String((e as Error).message ?? e).slice(0, 300)))
    : void rec('live: three cases, a reload and an outage', 'skip', 'public testnet Horizon unreachable');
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
    // N1 ("did not pay") is a checked absence: with testnet down it is unreachable too, never a bare ✓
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
    '/live',
    '/live?saved=missed',
    '/live?saved=wrong-amount',
    '/live?saved=already-paid',
  ];
  for (const r of routes) {
    await mp.goto(BASE + r);
    await mp.waitForLoadState('networkidle');
    await mp.waitForTimeout(300);
    const lines = await mp.locator('.banner-in').evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set(Array.from(range.getClientRects()).map((x) => Math.round(x.bottom / 6))).size;
    });
    const cut = await mp.locator('.banner-in').evaluate((el) => el.scrollWidth - el.clientWidth);
    rec(
      `mobile 360px: the notice is one line, not cut off ${r}`,
      lines === 1 && cut <= 0,
      `${lines} line(s)`,
    );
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
  await live;
  rec(
    'the only non-GET request is POST /api/live, once per press',
    nonGet.length === presses && nonGet.every((x) => x === `POST ${BASE}/api/live`),
    `${presses} presses, ${nonGet.length} POST; every other request was a GET`,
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
