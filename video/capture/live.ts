// Footage of the public /live page for the film: two real runs on Stellar Testnet, recorded from the deployed site.
// Each press of the button makes new Testnet accounts and, in the first case, one real 2 XLM Testnet payout.
//
//   node video/capture/live.ts --keep     both cases from https://shortpaid-proof.vercel.app, saved in evidence/video
//   SITE=http://localhost:4173 node video/capture/live.ts missed
//
// The page is recorded in one tall window, so nothing scrolls: the film's camera moves over it instead. Frames keep
// their real timestamps. What the page showed is saved next to them: the events, the receipt and the elements' places.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright';
import { CURSOR_SCRIPT, glideClick } from './lib.ts';

const SITE = process.env.SITE ?? 'https://shortpaid-proof.vercel.app';
const OUT = 'video/build/clips';
const [W, H, DPR] = [1000, 3600, 2];
const CASES: Record<string, string> = { missed: 'one-payout', 'already-paid': 'already-paid' };
const keep = process.argv.includes('--keep');
const want = process.argv.slice(2).filter((a) => !a.startsWith('--'));

async function record(page: Page, which: string) {
  const dir = `${OUT}/${which}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await page.goto(`${SITE}/live`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(760, 250);

  const cdp = await page.context().newCDPSession(page);
  const frames: number[] = [];
  const t0 = Date.now() / 1000;
  cdp.on(
    'Page.screencastFrame',
    (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
      frames.push((f.metadata.timestamp ?? Date.now() / 1000) - t0);
      writeFileSync(`${dir}/${String(frames.length).padStart(5, '0')}.jpg`, Buffer.from(f.data, 'base64'));
      void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
    },
  );
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 86,
    maxWidth: W * DPR,
    maxHeight: H * DPR,
  });
  const marks: Record<string, number> = {};
  const mark = (name: string) => (marks[name] = Date.now() / 1000 - t0);
  const see = async (name: string, selector: string) => {
    await page.waitForSelector(selector, { timeout: 120_000 });
    mark(name);
  };

  await page.waitForTimeout(1200);
  if (which !== 'missed') await glideClick(page, `label:has(input[value="${which}"])`);
  else await page.mouse.move(300, 420, { steps: 40 });
  await page.waitForTimeout(700);
  await glideClick(page, '.lv-go');
  mark('press');
  await page.mouse.move(880, 760, { steps: 50 });
  await see('paid', '.lv-step.done:has-text("The customer sent 2 XLM")');
  if (which === 'already-paid')
    await see('earlier', '.lv-step.done:has-text("The provider already paid the customer")');
  await see('found', '.lv-step:has-text("Shortpaid found the payment")');
  await see('wait', '.lv-wait.on');
  await see('waited', '.lv-wait:not(.on)');
  if (which === 'missed') {
    await see('proposed', '.lv-step:has-text("Shortpaid proposes one payout")');
    await see('approve', '.lv-ops');
    await see('sent', '.lv-step.done:has-text("One payout of 2 XLM is sent")');
    await see('again', '.lv-ops >> nth=1');
  } else {
    await see('stops', '.lv-step:has-text("Shortpaid stops")');
    await see('approve', '.lv-ops');
  }
  await see('result', '.lv-result');
  await page.waitForTimeout(3500);
  mark('end');
  await cdp.send('Page.stopScreencast');

  // the page must have fitted the window the whole time, or the camera's positions would be wrong
  const spare = await page.evaluate(() => innerHeight - document.documentElement.scrollHeight);
  if (spare < 0 || (await page.evaluate(() => scrollY)) !== 0)
    throw new Error(`${which}: the page is ${-spare} px taller than the window, so it can scroll: raise H`);

  // where everything is, in page pixels: the film's camera aims at these
  const boxes = await page.evaluate(() => {
    const box = (el: Element) => {
      const b = el.getBoundingClientRect();
      return { x: b.x + scrollX, y: b.y + scrollY, w: b.width, h: b.height };
    };
    const one = (name: string, el: Element | null | undefined) => (el ? { [name]: box(el) } : {});
    const steps = Array.from(document.querySelectorAll('.lv-step'));
    const step = (text: string) => steps.find((s) => s.textContent?.includes(text));
    const ops = document.querySelectorAll('.lv-ops');
    return {
      ...one('cases', document.querySelector('.lv-cases')),
      ...one('button', document.querySelector('.lv-go')),
      ...one('accounts', step('new Testnet accounts')),
      ...one('paid', step('The customer sent 2 XLM')),
      ...one('earlier', step('The provider already paid the customer')),
      ...one('record', step('record still says')),
      ...one('found', step('Shortpaid found the payment')),
      ...one('wait', document.querySelector('.lv-wait')),
      ...one('proposed', step('Shortpaid proposes one payout')),
      ...one('stops', step('Shortpaid stops')),
      ...one('approve', ops[0]),
      ...one('sent', step('One payout of 2 XLM is sent')),
      ...one('again', ops[1]),
      ...one('result', document.querySelector('.lv-result')),
    };
  });
  const stored = JSON.parse(
    (await page.evaluate(() => sessionStorage.getItem('shortpaid-live-run'))) ?? '{"events":[]}',
  ) as { events: { type: string; outcome?: string }[] };
  const outcome = stored.events.find((e) => e.type === 'result')?.outcome;
  if (outcome !== CASES[which]) throw new Error(`${which}: the run ended with ${outcome}`);
  writeFileSync(
    `${dir}.json`,
    JSON.stringify({ site: SITE, width: W, height: H, frames, marks, boxes }, null, 1),
  );
  writeFileSync(`${dir}.jsonl`, stored.events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  if (which === 'missed') {
    writeFileSync(
      `${dir}.verify.txt`,
      (await page.locator('.lv-receipt pre').innerText()).replace(/\\\s*/g, ''),
    );
  }
  console.log(`${which}: ${frames.length} frames, ${marks.end?.toFixed(1)} s, ${outcome}`);
}

// a real 2x screen: the screencast then arrives at 2000×7200, sharp enough for the film to zoom in
const browser = await chromium.launch({
  args: [`--force-device-scale-factor=${DPR}`, `--window-size=${W},${H}`, '--hide-scrollbars'],
});
try {
  await Promise.all(
    Object.keys(CASES)
      .filter((which) => !want.length || want.includes(which))
      .map(async (which) => {
        const ctx = await browser.newContext({ viewport: null });
        await ctx.addInitScript(CURSOR_SCRIPT);
        await record(await ctx.newPage(), which);
        await ctx.close();
      }),
  );
} finally {
  await browser.close();
}

if (keep) {
  // the runs in the film, as the page received them, and the published checker's word on the receipt
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const dir = resolve(`evidence/video/film-${stamp}`);
  mkdirSync(dir, { recursive: true });
  const files = Object.keys(CASES).map((which) => {
    const bytes = readFileSync(`${OUT}/${which}.jsonl`);
    writeFileSync(`${dir}/${which}.jsonl`, bytes);
    return { path: `${which}.jsonl`, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  writeFileSync(`${dir}/checksums.json`, JSON.stringify({ files }, null, 2) + '\n');
  const empty = mkdtempSync(join(tmpdir(), 'shortpaid-check-'));
  const result = readFileSync(`${OUT}/missed.jsonl`, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { type: string; receipt?: unknown })
    .find((e) => e.type === 'result')!;
  writeFileSync(`${empty}/receipt.json`, JSON.stringify(result.receipt));
  const command = readFileSync(`${OUT}/missed.verify.txt`, 'utf8').trim();
  const words = command.split(/\s+/);
  if (words[0] !== 'npx') throw new Error(`the page shows an unexpected command: ${command}`);
  const output = execFileSync('npx', ['--yes', ...words.slice(1)], {
    cwd: empty,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  writeFileSync(`${dir}/npx-verify.txt`, `$ ${command}\n${output}`);
  console.log(`kept in ${dir}\n${output.trim().split('\n').pop()}`);
}
