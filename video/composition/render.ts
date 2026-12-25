// Render the demo video composition frame by frame (Playwright → JPEG → ffmpeg). Inputs: video/narration.json,
// the voice durations, the recorded clips in video/build/clips and the live run's evidence in evidence/video.
//
//   node video/composition/render.ts                 full silent render → video/build/silent.mp4 + timeline.json
//   node video/composition/render.ts --stills 2      one PNG every 2 s → video/build/stills/ (for review)
//   node video/composition/render.ts --from 40 --to 60
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const FPS = 30;
const B = 'video/build';
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as unknown;

const narration = read('video/narration.json') as { lines: { id: string; text: string }[] };
const durations = (read(`${B}/voice/durations.json`) as { durations: Record<string, number> }).durations;
const clips = Object.fromEntries(
  ['demo', 'operator-1', 'operator-2', 'verify', 'provider'].map((n) => [n, read(`${B}/clips/${n}.json`)]),
) as Record<string, { frames: number; width: number; height: number; marks: Record<string, number> }>;
const runDir = readdirSync('evidence/video')
  .filter((d) => d.startsWith('video-operator-'))
  .sort()
  .pop()!;
const run = read(`evidence/video/${runDir}/run.json`) as {
  intent: { id: string; amount: string; memo: string };
  sessions: {
    approve: { one: string; two: string };
    resume: { one: string; two: string };
    resume_again: string;
  };
  started_ledger: number;
};
const receipt = read(`evidence/video/${runDir}/receipt.json`) as {
  receipt: {
    obligation: { amountStroops: number };
    chainFacts: { inbound: { ledger: number; operationId: string } };
  };
};
const body = (s: string) => JSON.parse(s.slice(s.indexOf('{'))) as Record<string, unknown>;
const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-5)}`;
type Spec = { kind: string; title: string; detail: string; json?: string };
/** the recorded response body, compact, with a transaction hash shortened for the screen */
const shown = (s: string) =>
  JSON.stringify(body(s))
    .replace(/"txHash":"([0-9a-f]{64})"/, (_, h: string) => `"txHash":"${short(h)}"`)
    .replace(/,"/g, ',\n "');
const approveSpec = (s: string): Spec => ({ ...approveSpec0(s), json: shown(s) });
const resumeSpec = (s: string): Spec => ({ ...resumeSpec0(s), json: shown(s) });
const approveSpec0 = (s: string): Spec => {
  const b = body(s);
  return b.approved
    ? { kind: 'ok', title: '✓ Approved', detail: `state ${String(b.state)}` }
    : { kind: 'no', title: '✕ Refused', detail: String(b.denial) };
};
const resumeSpec0 = (s: string): Spec => {
  const b = body(s);
  if (b.status === 'CONFIRMED')
    return { kind: 'ok', title: '✓ One payout sent', detail: `tx ${short(String(b.txHash))}` };
  if (b.status === 'BUSY')
    return { kind: 'info', title: '⏳ Busy', detail: 'the other session is already running it' };
  return { kind: 'info', title: String(b.status), detail: '' };
};
const againSlot = run.sessions.resume_again.startsWith('operator-1') ? 'A' : 'B';
const againBody = body(run.sessions.resume_again);
const firstTx = [run.sessions.resume.one, run.sessions.resume.two].map(body).find((b) => b.txHash)?.txHash;
const againSpec: Spec =
  againBody.status === 'CONFIRMED' && againBody.txHash === firstTx
    ? {
        kind: 'ok',
        title: '↺ Same transaction',
        detail: `${short(String(againBody.txHash))} · no second payout`,
        json: shown(run.sessions.resume_again),
      }
    : { kind: 'no', title: String(againBody.status), detail: 'unexpected: check the evidence' };
const m1 = clips['operator-1']!.marks;
const verifierText = readFileSync(`evidence/video/${runDir}/npx-verify.txt`, 'utf8').split('\n');
const pick = (re: RegExp) => verifierText.find((l) => re.test(l)) ?? '';
const verifier = [
  { kind: 'cmd', text: '$ npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json' },
  { kind: 'sig', text: pick(/^SIGNATURE_VERIFIED\s+issuer/) },
  { kind: 'sig', text: pick(/^SIGNATURE_VERIFIED\s+provider/) },
  { kind: 'cons', text: pick(/^INTERNALLY_CONSISTENT\s+disposition/) },
  { kind: 'chain', text: pick(/^CHAIN_VERIFIED\s+inbound/) },
  { kind: 'chain', text: pick(/^CHAIN_VERIFIED\s+payout:/) },
  { kind: 'chain', text: pick(/^CHAIN_VERIFIED\s+payouts with the receipt memo/) },
  { kind: 'chain', hl: true, text: pick(/^CHAIN_VERIFIED\s+payouts for this obligation/) },
  { kind: 'result', text: `${pick(/^RESULT/)}   (exit code 0)` },
];
if (verifier.some((l) => !l.text)) throw new Error('verifier output is missing an expected line');

const DATA = {
  durations,
  text: Object.fromEntries(narration.lines.map((l) => [l.id, l.text])),
  clips,
  verifier,
  // the decisive verifier line, in full, without the search detail in parentheses
  verifierFocus: pick(/^CHAIN_VERIFIED\s+payouts for this obligation/)
    .replace(/^CHAIN_VERIFIED\s+/, '')
    .replace(/\s*\(searched[^]*$/, '')
    .replace(' (1 page(s))', ''),
  stats: [
    { value: '379', label: 'automated tests passing', source: 'pnpm check' },
    { value: '64/64', label: 'deliberately broken safeguards caught', source: 'mutation suite, clean tree' },
    { value: '132/132', label: 'ledger re-checks of every saved run', source: 'pnpm evidence:verify, live' },
    { value: '8/8', label: "cases against SDF's test anchor", source: 'read-only, pre-registered' },
  ],
  run: {
    amount: run.intent.amount,
    memo: run.intent.memo,
    intent: run.intent.id,
    ledger: receipt.receipt.chainFacts.inbound.ledger,
    opId: receipt.receipt.chainFacts.inbound.operationId,
    stroops: receipt.receipt.obligation.amountStroops,
    graceS: 30, // the run's detection policy (video/capture/operator-live.ts graceMs), shown in the recorded report
    date: '25 Dec 2026',
    // clip seconds where results become visible (checked against the footage; see video/README.md)
    events: {
      typeStart: m1.approve! - 5.2,
      approvePress: m1.approve! + 0.95,
      approveShown: m1.approve! + 1.75,
      resumeShown: m1.resume! + 7.6,
      againShown: m1.again! + 3.4,
    },
    outcome: {
      approve: { A: approveSpec(run.sessions.approve.one), B: approveSpec(run.sessions.approve.two) },
      resume: { A: resumeSpec(run.sessions.resume.one), B: resumeSpec(run.sessions.resume.two) },
      again: { [againSlot]: againSpec },
    },
  },
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('file://' + resolve('video/composition/index.html'));
await page.evaluate(() => document.fonts.ready);
const tl = (await page.evaluate(
  (d) => (window as unknown as { setup(d: unknown): unknown }).setup(d),
  DATA,
)) as {
  total: number;
  cues: { id: string; start: number; end: number; text: string }[];
  scenes: { id: string; start: number; end: number }[];
  sfx: { t: number; kind: string }[];
};
writeFileSync(`${B}/timeline.json`, JSON.stringify(tl, null, 2));
console.log(`timeline: ${tl.total.toFixed(2)} s, ${tl.cues.length} cues`);
for (const s of tl.scenes) console.log(`  ${s.id.padEnd(12)} ${s.start.toFixed(2)} → ${s.end.toFixed(2)}`);
const frame = (t: number) =>
  page.evaluate((x) => (window as unknown as { renderFrame(t: number): Promise<void> }).renderFrame(x), t);

const stills = arg('--stills');
if (stills) {
  const dir = `${B}/stills`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (let t = Number(arg('--from') ?? 0); t < Number(arg('--to') ?? tl.total); t += Number(stills)) {
    await frame(t);
    await page.screenshot({ path: `${dir}/t${t.toFixed(1).padStart(6, '0')}.png` });
  }
  console.log(`stills in ${dir}`);
} else {
  const from = Number(arg('--from') ?? 0);
  const to = Math.min(Number(arg('--to') ?? tl.total), tl.total);
  const outFile = arg('--out') ?? `${B}/silent.mp4`;
  const ff = spawn(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'image2pipe',
      '-framerate',
      String(FPS),
      '-c:v',
      'mjpeg',
      '-i',
      '-',
      '-c:v',
      'libx264',
      '-preset',
      'slow',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outFile,
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );
  const n0 = Math.round(from * FPS);
  const n1 = Math.round(to * FPS);
  const started = Date.now();
  for (let n = n0; n < n1; n++) {
    await frame(n / FPS);
    const buf = await page.screenshot({ type: 'jpeg', quality: 93 });
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if (n % 300 === 0) console.log(`  frame ${n}/${n1} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  console.log(`wrote ${outFile} (${((n1 - n0) / FPS).toFixed(1)} s)`);
}
if (errors.length) console.log('page errors:', errors.join(' | '));
await browser.close();
