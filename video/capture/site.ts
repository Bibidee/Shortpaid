// Footage of the public judge site for the demo video (read-only: nothing here can pay or approve anything).
// Records from the production URL unless SITE is set, at 1600×900 CSS px, captured at 2880×1620 so the editor can zoom in without blur.
//
//   node video/capture/site.ts [clip...]      clips: home demo provider verify
import { readdirSync, readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { CURSOR_SCRIPT, glideClick, glideTo, smoothScroll, startCapture } from './lib.ts';

const SITE = process.env.SITE ?? 'https://shortpaid-proof.vercel.app';
const OUT = 'video/build/clips';
const [W, H] = [2880, 1620];
const want = process.argv.slice(2);
const pause = (p: Page, ms: number) => p.waitForTimeout(ms);

/** Scroll so `selector` sits `top` px below the top of the viewport. */
async function scrollToTop(p: Page, selector: string, top = 96, ms = 1100) {
  const box = await p.locator(selector).first().boundingBox();
  if (!box) throw new Error(`not visible: ${selector}`);
  await smoothScroll(p, box.y - top, ms);
}

// the payout of the live two-operator run (evidence/video/<run>/run.json)
function livePayoutHash(): string {
  const dir = readdirSync('evidence/video')
    .filter((d) => d.startsWith('video-operator-'))
    .sort()
    .pop();
  const run = JSON.parse(readFileSync(`evidence/video/${dir}/run.json`, 'utf8')) as {
    recovery: { payout_tx: string };
  };
  return run.recovery.payout_tx;
}

const clips: Record<string, (p: Page) => Promise<void>> = {
  async home(p) {
    await p.goto(SITE + '/', { waitUntil: 'networkidle' });
    await p.mouse.move(1180, 300);
    await pause(p, 600);
    const cap = await startCapture(p, `${OUT}/home`, W, H);
    await pause(p, 2500);
    await glideTo(p, 'a:has-text("Start the 5-step walkthrough")', 40);
    await pause(p, 1800);
    await cap.stop();
  },
  async demo(p) {
    await p.goto(SITE + '/demo', { waitUntil: 'networkidle' });
    await p.waitForSelector('h2:has-text("What the ledger says")');
    await p.mouse.move(1400, 400);
    await scrollToTop(p, 'h2:has-text("What the provider said")', 96, 10);
    await pause(p, 800);
    const cap = await startCapture(p, `${OUT}/demo`, W, H);
    await pause(p, 1800);
    cap.mark('provider');
    await glideTo(p, 'h2:has-text("What the provider said")', 30);
    await pause(p, 2600);
    cap.mark('ledger');
    await scrollToTop(p, 'h2:has-text("What the ledger says")');
    await pause(p, 3800);
    cap.mark('decision');
    await scrollToTop(p, 'h2:has-text("What Shortpaid decided")');
    await pause(p, 4200);
    cap.mark('recovery');
    await scrollToTop(p, 'h2:has-text("The one recovery")');
    await pause(p, 4200);
    await cap.stop();
  },
  async provider(p) {
    await p.goto(SITE + '/provider', { waitUntil: 'networkidle' });
    await p.waitForSelector('h2:has-text("Case by case")');
    await p.mouse.move(1300, 300);
    await pause(p, 600);
    const cap = await startCapture(p, `${OUT}/provider`, W, H);
    await pause(p, 2200);
    cap.mark('cases');
    await scrollToTop(p, 'h2:has-text("Case by case")', 96, 1300);
    await pause(p, 900);
    const reread = p.getByRole('button', { name: /re-read/i }).first();
    if (await reread.count()) {
      const box = await reread.boundingBox();
      if (box) await smoothScroll(p, box.y - 300, 700);
      cap.mark('reread');
      await glideClick(p, 'button:has-text("Re-read")');
      await p.waitForFunction(() => document.body.innerText.includes('✓'), undefined, { timeout: 60_000 });
      await pause(p, 3500);
    }
    cap.mark('ambiguous');
    await scrollToTop(p, 'tr:has-text("Paid the same withdrawal twice")', 360, 1400);
    await glideTo(p, 'tr:has-text("Paid the same withdrawal twice") >> text=AMBIGUOUS', 30);
    await pause(p, 4200);
    await cap.stop();
  },
  async verify(p) {
    const tx = livePayoutHash();
    await p.goto(`${SITE}/verify`, { waitUntil: 'networkidle' });
    await p.mouse.move(1300, 500);
    const cap = await startCapture(p, `${OUT}/verify`, W, H);
    await pause(p, 1200);
    const input = p.locator('input').first();
    await glideClick(p, 'input >> nth=0');
    await input.pressSequentially(tx, { delay: 12 });
    await pause(p, 400);
    cap.mark('check');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => /successful|ledger \d+/i.test(document.body.innerText), undefined, {
      timeout: 60_000,
    });
    await pause(p, 600);
    await smoothScroll(p, 280, 900);
    await pause(p, 4200);
    await cap.stop();
  },
};

const browser = await chromium.launch();
try {
  for (const [name, fn] of Object.entries(clips)) {
    if (want.length && !want.includes(name)) continue;
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.8 });
    await ctx.addInitScript(CURSOR_SCRIPT);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await fn(page);
    console.log(`${name}: recorded${errors.length ? `; page errors: ${errors.join(' | ')}` : ''}`);
    await ctx.close();
  }
} finally {
  await browser.close();
}
