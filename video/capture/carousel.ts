// Five 1080×1350 carousel slides from real screenshots (docs/img) and a real frame of the live testnet run.
//   node video/capture/carousel.ts     (run video/capture/readme-images.ts and video/package.sh first)
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const OUT = 'docs/hackathon/carousel';
mkdirSync(OUT, { recursive: true });
// the "Approved / Refused" frame, straight from the rendered video
const timeline = JSON.parse(execFileSync('cat', ['video/build/timeline.json'], { encoding: 'utf8' })) as {
  cues: { id: string; start: number }[];
};
const at = (id: string, d: number) => String(timeline.cues.find((c) => c.id === id)!.start + d);
// two real moments, stacked: the approvals, then the resumes
execFileSync('ffmpeg', [
  '-loglevel',
  'error',
  '-y',
  '-ss',
  at('L10', 1.6),
  '-i',
  'video/build/silent.mp4',
  '-ss',
  at('L11', 2.8),
  '-i',
  'video/build/silent.mp4',
  '-filter_complex',
  '[0:v]trim=end_frame=1,crop=1920:620:0:170[a];[1:v]trim=end_frame=1,crop=1920:620:0:170[b];[a][b]vstack',
  '-frames:v',
  '1',
  'var/carousel-ops.png',
]);

const f = (p: string) => 'file://' + resolve(p);
const LOGO = `<svg viewBox="0 0 32 32" width="64" height="64"><rect x="1" y="1" width="30" height="30" rx="9" fill="#0e7c7b" stroke="#1b1f2a" stroke-width="2"/><rect x="7" y="8.5" width="18" height="6" rx="2" fill="#fff"/><rect x="7" y="17.5" width="10" height="6" rx="2" fill="#ff8a65"/></svg>`;
const css = `@font-face{font-family:B;src:url(${f('apps/web/src/fonts/Bricolage-Variable.woff2')})}
@font-face{font-family:G;src:url(${f('apps/web/src/fonts/Geist-Variable.woff2')})}
@font-face{font-family:M;src:url(${f('apps/web/src/fonts/GeistMono-Variable.woff2')})}
body{margin:0;width:1080px;height:1350px;background:#faf7f2;color:#1b1f2a;font-family:G;overflow:hidden}
.p{padding:80px 76px 0;box-sizing:border-box;height:100%;display:flex;flex-direction:column}
.k{font:600 22px M;letter-spacing:2px;text-transform:uppercase;color:#5b6170}
h1{font:800 84px/1.02 B;letter-spacing:-2px;margin:22px 0 26px}
em{font-style:normal;background:#0e7c7b;color:#fff;padding:0 12px;border-radius:12px}
em.w{background:#ff8a65;color:#1b1f2a}
p{font:500 34px/1.35 G;margin:0 0 30px}
.shot{flex:1;border:4px solid #1b1f2a;border-bottom:0;border-radius:22px 22px 0 0;background-size:cover;background-position:top left}
.f{position:absolute;bottom:0;left:0;right:0;height:96px;display:flex;align-items:center;gap:18px;padding:0 76px;background:#1b1f2a;color:#faf7f2;font:600 26px G}
.f small{margin-left:auto;font:500 20px M;color:#c9cdd8}`;
const foot = (n: number) =>
  `<div class="f">${LOGO.replace('width="64" height="64"', 'width="44" height="44"')}Shortpaid<small>${n}/5 · Stellar testnet</small></div>`;
const slides = [
  `<div class="p"><div class="k">The problem</div><h1>The ledger says <em>paid.</em><br/>The provider says <em class="w">pending.</em></h1>
   <p>On Stellar, provider callbacks are optional. When one is lost, support works it out by hand: right amount? right memo? paid twice?</p>
   <p>Get it wrong, or let two people fix the same ticket, and the money goes out twice.</p><div class="shot" style="background-image:url(${f('docs/img/home.jpg')})"></div></div>`,
  `<div class="p"><div class="k">What Shortpaid does</div><h1>Find out <em>what happened.</em></h1>
   <p>It reads the provider's record and the public ledger side by side, and proposes a recovery only on exact evidence.</p>
   <div class="shot" style="background-image:url(${f('docs/img/decided.jpg')})"></div></div>`,
  `<div class="p"><div class="k">Live on Stellar testnet · 25 Dec 2026</div><h1>Two operators. <em>One payout.</em></h1>
   <p>Both approve at the same moment: one is refused. Both resume: one payout, the other is told "busy". Pressing again returns the same transaction.</p>
   <div class="shot" style="background-image:url(${f('var/carousel-ops.png')});background-size:100% auto;background-repeat:no-repeat;background-color:#fff"></div></div>`,
  `<div class="p"><div class="k">SDF's test anchor · read-only</div><h1>It refuses <em class="w">to guess.</em></h1>
   <p>Against an anchor we don't control: 8 of 8 pre-registered cases. Healthy payments left alone; mismatches sent to a person, 0 guesses.</p>
   <div class="shot" style="background-image:url(${f('docs/img/anchor.jpg')})"></div></div>`,
  `<div class="p"><div class="k">Check it yourself</div><h1>Don't trust us. <em>Verify.</em></h1>
   <p style="font:500 30px/1.5 M;background:#1b1f2a;color:#7ee0c8;padding:26px 30px;border-radius:18px">npx -p @shortpaid/receipts<br/>shortpaid-verify-receipt receipt.json</p>
   <p><b>Live, no wallet:</b> shortpaid-proof.vercel.app<br/><b>Code (MIT):</b> github.com/Bibidee/Shortpaid</p>
   <p style="font-size:26px;color:#5b6170">Stellar testnet only. Recovery shown against our own provider fixture; the payout is testnet XLM, not fiat. No users yet: if you run Stellar payments, tell us how you handle this today.</p></div>`,
];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
for (const [i, body] of slides.entries()) {
  const file = resolve(`var/carousel-${i + 1}.html`);
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${css}</style>${body}${foot(i + 1)}`);
  await page.goto('file://' + file);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${OUT}/slide-${i + 1}.png` });
}
await browser.close();
console.log(`wrote ${slides.length} slides to ${OUT}`);
