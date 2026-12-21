// Drives the operator workspace in a real browser against an OFFLINE world (fake Horizon + controlled fixture): sign in,
// inbox, case detail, typed-confirmation approval, execution, receipt; plus axe, 360 px layout, keyboard and a
// review-mode runner that offers no approval. Nothing here touches a network.
//
//   node scripts/verify-workspace.ts
import { AxeBuilder } from '@axe-core/playwright';
import { chromium } from 'playwright';
import { startOperatorServer } from '@shortpaid/runner';
import { World } from '../tests/helpers/world.ts';

const TOKEN = 'w'.repeat(32);
const results: { name: string; ok: boolean; detail: string }[] = [];
const rec = (name: string, ok: boolean, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
};

const w = await World.create();
const s = await w.createIntent('2.0000000');
await w.drop(s);
w.customerPays(s);
await w.runPastGrace();
await w.recon.scan();
const id = s.intent.id;
const srv = await startOperatorServer(w.recon, { token: TOKEN });
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const httpStatuses: string[] = [];
  // the browser logs every 4xx response as a console error; the 401 (wrong token, on purpose) and 404 (no receipt yet)
  // are expected answers, listed separately; anything else is a real error
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/Failed to load resource: the server responded with a status of (401|404)/.test(m.text()))
      httpStatuses.push(m.text().slice(-20));
    else errors.push(m.text());
  });
  await page.goto(srv.url + '/');
  await page.fill('#token', 'x'.repeat(32));
  await page.click('button[type=submit]');
  await page.waitForSelector('#status:has-text("not accepted")');
  rec('wrong token is refused, nothing shown', await page.locator('#app').isHidden());

  await page.fill('#token', TOKEN);
  await page.click('button[type=submit]');
  await page.waitForSelector('#cases tr');
  rec('sign in shows health and the inbox', (await page.locator('#health').innerText()).includes('resolve'));
  rec(
    'token is not kept in storage',
    (await page.evaluate(() => localStorage.length + sessionStorage.length)) === 0,
  );
  await page.click(`button[aria-label="Open case ${id}"]`);
  await page.waitForSelector('#facts dd');
  const facts = await page.locator('#facts').innerText();
  rec(
    'case detail shows the finding and recommended action',
    /MATCHED/.test(facts) && /PROPOSE_RECOVERY/.test(facts),
  );
  rec(
    'focus moves to the case heading',
    (await page.evaluate(() => document.activeElement?.id)) === 'detail-h',
  );

  await page.click('button:has-text("Record a proposal")');
  await page.waitForSelector('#status:has-text("propose")');
  const approve = page.locator('button:has-text("Approve one recovery")');
  rec('approval is disabled until the intent id is typed', await approve.isDisabled());
  await page.fill('#confirm', id.slice(0, -1));
  rec('a partial id does not enable approval', await approve.isDisabled());
  await page.fill('#confirm', id);
  await approve.click();
  await page.waitForSelector('#status:has-text("approve")');
  rec('approval accepted', /"approved":true/.test(await page.locator('#status').innerText()));
  await page.click('button:has-text("Resume an approved recovery")');
  await page.waitForSelector('#status:has-text("CONFIRMED")', { timeout: 20_000 });
  await page.waitForSelector('#receipt:has-text("RESOLVED")');
  rec('execution confirmed and a receipt is shown', true, 'disposition RESOLVED');
  rec('exactly one payout on the (fake) ledger', w.fh.submits === 1, `${w.fh.submits} submit(s)`);
  rec(
    'after completion: no proposal or approval control, recovery state shown',
    (await page.locator('button:has-text("Approve"), button:has-text("Record a proposal")').count()) === 0 &&
      /FINAL_CONFIRMED/.test(await page.locator('#facts').innerText()),
  );

  if (process.env.WORKSPACE_SCREENSHOT)
    await page.screenshot({ path: process.env.WORKSPACE_SCREENSHOT, fullPage: true });
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  rec(
    'axe wcag2a/aa on the workspace',
    axe.violations.length === 0,
    axe.violations.map((v) => v.id).join(', ') || '0 violations',
  );
  await page.setViewportSize({ width: 360, height: 800 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  rec('360 px: no horizontal page overflow', overflow <= 0, `${overflow}px`);
  const kb = await ctx.newPage();
  await kb.goto(srv.url + '/');
  await kb.keyboard.press('Tab');
  rec(
    'keyboard: first Tab lands on the skip link',
    (await kb.evaluate(() => document.activeElement?.className)) === 'skip',
  );
  // an approval that ended after the provider claim, before anything was signed: the case is in REVIEW
  const s2 = await w.createIntent('3.0000000');
  await w.drop(s2);
  w.customerPays(s2);
  await w.runPastGrace();
  await w.recon.scan();
  await w.recon.propose(s2.intent.id);
  await w.recon.approve(s2.intent.id, 'operator');
  const crashing = w.newReconciler((p) => {
    if (p === 'afterProviderClaim') throw new Error('crash');
  });
  await crashing.execute(s2.intent.id).catch(() => undefined);
  const live = w.newReconciler();
  await w.advance(16 * 60_000);
  await live.execute(s2.intent.id);
  await srv.close();
  const srvB = await startOperatorServer(live, { token: TOKEN });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(srvB.url + '/');
  await page.fill('#token', TOKEN);
  await page.click('button[type=submit]');
  await page.waitForSelector(`button[aria-label="Open case ${s2.intent.id}"]`);
  rec(
    'health shows dead letters and where the ledger history starts',
    /Ledger history starts at[\s\S]*account creation/.test(await page.locator('#health').innerText()),
  );
  await page.click(`button[aria-label="Open case ${s2.intent.id}"]`);
  await page.waitForSelector('button:has-text("Renew the approval")');
  const renew = page.locator('button:has-text("Renew the approval")');
  const close = page.locator('button:has-text("Close as no payout")');
  rec(
    'expired approval: renew and close are offered, both disabled until confirmed',
    (await renew.isDisabled()) && (await close.isDisabled()),
  );
  const axe2 = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  rec(
    'axe wcag2a/aa on a REVIEW case with renew and close controls',
    axe2.violations.length === 0,
    axe2.violations.map((v) => v.id).join(', ') || '0 violations',
  );
  await page.fill('#close-note', 'checking');
  rec('close stays disabled with a note but without the typed id', await close.isDisabled());
  await page.fill('#confirm-renew', s2.intent.id);
  await renew.click();
  await page.waitForSelector('#status:has-text("renew")');
  rec(
    'renewal accepted after its re-checks',
    /"renewed":true/.test(await page.locator('#status').innerText()),
  );
  await srvB.close();
  rec(
    'no script or console errors (expected 401/404 answers excluded)',
    errors.length === 0,
    errors.join(' | ') || `none; expected HTTP answers: ${httpStatuses.length}`,
  );
} finally {
  await browser.close();
  await srv.close().catch(() => undefined);
}

// a review-mode runner on the same data never offers approval
w.config = { ...w.config, payoutSecret: undefined, payoutAccount: w.payout.publicKey, mode: 'review' };
const review = w.newReconciler();
const srv2 = await startOperatorServer(review, { token: TOKEN });
const b2 = await chromium.launch();
try {
  const p = await b2.newPage();
  await p.goto(srv2.url + '/');
  await p.fill('#token', TOKEN);
  await p.click('button[type=submit]');
  await p.waitForSelector(`button[aria-label="Open case ${id}"]`);
  await p.click(`button[aria-label="Open case ${id}"]`);
  await p.waitForSelector('#actions p');
  rec(
    'review mode: no approval control, says it cannot send',
    (await p.locator('button:has-text("Approve")').count()) === 0 &&
      /cannot approve/.test(await p.locator('#actions').innerText()),
  );
} finally {
  await b2.close();
  await srv2.close();
  await w.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
