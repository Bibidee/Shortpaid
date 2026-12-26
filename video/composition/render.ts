// Render the film composition frame by frame (Playwright → JPEG → ffmpeg). Inputs: video/narration.json, the voice
// durations, the footage in video/build/clips (video/capture/live.ts) and that recording's evidence in evidence/video.
//
//   node video/composition/render.ts                 full silent render → video/build/silent.mp4 + timeline.json
//   node video/composition/render.ts --stills 2      one PNG every 2 s → video/build/stills/ (for review)
//   node video/composition/render.ts --stills 1 --from 40 --to 60
//   node video/composition/render.ts --thumbnail     → video/out/shortpaid-thumbnail.png
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const FPS = 30;
const JOBS = 3; // pages rendering at once, each its own part of the film
const B = 'video/build';
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as unknown;

const narration = read('video/narration.json') as { lines: { id: string; text: string }[] };
const { durations } = read(`${B}/voice/durations.json`) as { durations: Record<string, number> };
const clips = Object.fromEntries(['missed', 'already-paid'].map((n) => [n, read(`${B}/clips/${n}.json`)]));

// the recording's evidence: the events the page received and the published checker's output for its receipt
const runDir = `evidence/video/${readdirSync('evidence/video')
  .filter((d) => d.startsWith('film-'))
  .sort()
  .pop()}`;
const events = (name: string) =>
  readFileSync(`${runDir}/${name}.jsonl`, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { type: string; startedAt?: string; payoutsOnLedger?: number });
const started = events('missed').find((e) => e.type === 'start')!.startedAt!;
for (const [name, payouts] of [
  ['missed', 1],
  ['already-paid', 0],
] as const) {
  const n = events(name).find((e) => e.type === 'result')?.payoutsOnLedger;
  if (n !== payouts) throw new Error(`${name}: ${n} payouts on the ledger, the film says ${payouts}`);
}
const output = readFileSync(`${runDir}/npx-verify.txt`, 'utf8').split('\n');
const line = (re: RegExp) => {
  const l = output.find((x) => re.test(x));
  if (!l) throw new Error(`the checker's output has no line like ${re}`);
  return l;
};
const short = (s: string) => s.replace(/\b(G[A-Z2-7]{4})[A-Z2-7]{47}([A-Z2-7]{4})\b/g, '$1…$2');
const verifier = [
  { kind: 'sig', re: /^SIGNATURE_VERIFIED\s+(issuer signature: signed by \S+)/ },
  { kind: 'chain', re: /^CHAIN_VERIFIED\s+(inbound payment: .*?) with memo/ },
  { kind: 'chain', re: /^CHAIN_VERIFIED\s+(payout: .*?), memo/ },
  { kind: 'result', re: /^(RESULT: every checkable claim verified)/ },
  {
    kind: 'chain hl',
    re: /^CHAIN_VERIFIED\s+payouts for this obligation: .* (has exactly this one payout for this obligation)/,
  },
].map(({ kind, re }) => {
  const l = line(re);
  const text = short(re.exec(l)![1]!).replace(/operation \d+: /, '');
  return kind === 'result'
    ? { kind, label: 'RESULT', text: text.replace('RESULT: ', '') }
    : {
        kind,
        label: kind === 'sig' ? 'SIGNATURE' : 'ON LEDGER',
        text: kind === 'chain hl' ? `the full payout history ${text}` : text,
      };
});

// the counts shown on the last card: `pnpm check` and `node scripts/mutation-test.ts`
const TESTS = 406;
const mutants = (read('evidence/mutation/results.json') as { mutants: { caught: boolean }[] }).mutants;
const caught = mutants.filter((m) => m.caught).length;

const DATA = {
  durations,
  text: Object.fromEntries(narration.lines.map((l) => [l.id, l.text])),
  clips,
  recorded: new Date(started).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }),
  command: 'npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json',
  verifier,
  stats: `${TESTS} tests pass. ${caught} of ${mutants.length} safeguards broken on purpose were caught.`,
};

interface Timeline {
  total: number;
  cues: { id: string; start: number; end: number; text: string }[];
  scenes: { id: string; start: number; end: number }[];
  sfx: { t: number; kind: string }[];
}
const browser = await chromium.launch();
const errors: string[] = [];
async function stage() {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('file://' + resolve('video/composition/index.html'));
  await page.evaluate(() => document.fonts.ready);
  const tl = (await page.evaluate(
    (d) => (window as unknown as { setup(d: unknown): unknown }).setup(d),
    DATA,
  )) as Timeline;
  const frame = (t: number) =>
    page.evaluate((x) => (window as unknown as { renderFrame(t: number): Promise<void> }).renderFrame(x), t);
  return { page, tl, frame };
}

const first = await stage();
const { tl } = first;
writeFileSync(`${B}/timeline.json`, JSON.stringify(tl, null, 2));
console.log(`timeline: ${tl.total.toFixed(2)} s, ${tl.cues.length} cues`);
for (const s of tl.scenes) console.log(`  ${s.id.padEnd(12)} ${s.start.toFixed(2)} → ${s.end.toFixed(2)}`);

const stills = arg('--stills');
const from = Number(arg('--from') ?? 0);
const to = Math.min(Number(arg('--to') ?? tl.total), tl.total);
/** run `work` on JOBS pages at once */
const onPages = (work: (s: typeof first, job: number) => Promise<void>) =>
  Promise.all(Array.from({ length: JOBS }, async (_, i) => work(i === 0 ? first : await stage(), i)));

if (process.argv.includes('--thumbnail')) {
  await first.page.evaluate(() =>
    (window as unknown as { renderThumbnail(): Promise<void> }).renderThumbnail(),
  );
  await first.page.screenshot({ path: 'video/out/shortpaid-thumbnail.png' });
} else if (stills) {
  const dir = `${B}/stills`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const times: number[] = [];
  for (let t = from; t < to; t += Number(stills)) times.push(t);
  await onPages(async ({ page, frame }) => {
    for (let t = times.shift(); t !== undefined; t = times.shift()) {
      await frame(t);
      await page.screenshot({ path: `${dir}/t${t.toFixed(1).padStart(6, '0')}.png` });
    }
  });
  console.log(`stills in ${dir}`);
} else {
  const n0 = Math.round(from * FPS);
  const n1 = Math.round(to * FPS);
  const cut = (i: number) => Math.round(n0 + ((n1 - n0) * i) / JOBS);
  const began = Date.now();
  await onPages(async ({ page, frame }, job) => {
    const out = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p'];
    const ff = spawn(
      'ffmpeg',
      `-loglevel error -y -f image2pipe -framerate ${FPS} -c:v mjpeg -i -`
        .split(' ')
        .concat(out, `${B}/part${job}.mp4`),
      { stdio: ['pipe', 'inherit', 'inherit'] },
    );
    for (let n = cut(job); n < cut(job + 1); n++) {
      await frame(n / FPS);
      const buf = await page.screenshot({ type: 'jpeg', quality: 93 });
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    }
    ff.stdin.end();
    const code = await new Promise((r) => ff.on('close', r));
    if (code !== 0) throw new Error(`ffmpeg: ${code}`);
  });
  const list = Array.from({ length: JOBS }, (_, i) => `file 'part${i}.mp4'`).join('\n');
  writeFileSync(`${B}/parts.txt`, list + '\n');
  const join = `-loglevel error -y -f concat -safe 0 -i ${B}/parts.txt -c copy -movflags +faststart ${B}/silent.mp4`;
  execFileSync('ffmpeg', join.split(' '));
  const took = ((Date.now() - began) / 1000).toFixed(0);
  console.log(`wrote ${B}/silent.mp4 (${((n1 - n0) / FPS).toFixed(1)} s) in ${took} s`);
}
if (errors.length) console.log('page errors:', errors.join(' | '));
await browser.close();
