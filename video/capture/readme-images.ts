// Screenshots of the public site for the README (docs/img). Read-only: it only loads pages and clicks "Re-read".
//   SITE=https://shortpaid-proof.vercel.app node video/capture/readme-images.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const SITE = process.env.SITE ?? 'https://shortpaid-proof.vercel.app';
const OUT = 'docs/img';
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));

async function shotAt(path: string, heading: RegExp | null, file: string, height = 800) {
  await page.goto(SITE + path, { waitUntil: 'networkidle' });
  await page.setViewportSize({ width: 1280, height });
  if (heading) {
    const h = page.getByRole('heading', { name: heading }).first();
    await h.waitFor();
    await h.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 110));
  }
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/${file}`, type: 'jpeg', quality: 86 });
}

await shotAt('/', null, 'home.jpg');
await shotAt('/demo', /What Shortpaid decided/, 'decided.jpg', 860);
await shotAt('/demo', /The one recovery/, 'recovery.jpg', 760);
// the anchor page, re-read live from Horizon
await page.goto(SITE + '/provider', { waitUntil: 'networkidle' });
await page.setViewportSize({ width: 1280, height: 900 });
const reread = page.getByRole('button', { name: /re-read/i }).first();
const cases = page.getByRole('heading', { name: /Case by case/ }).first();
await cases.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 110));
await reread.click();
await page
  .getByRole('button', { name: /reading testnet/i })
  .first()
  .waitFor();
await page
  .getByRole('button', { name: /re-read/i })
  .first()
  .waitFor({ timeout: 90_000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/anchor.jpg`, type: 'jpeg', quality: 86 });

// banner, from the brand assets
const font = (f: string) => 'file://' + resolve('apps/web/src/fonts', f);
const logo = `<svg viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="9" fill="#0e7c7b" stroke="#1b1f2a" stroke-width="2"/><rect x="7" y="8.5" width="18" height="6" rx="2" fill="#fff"/><rect x="7" y="17.5" width="10" height="6" rx="2" fill="#ff8a65"/></svg>`;
const banner = await ctx.newPage();
await banner.setViewportSize({ width: 1280, height: 320 });
const bannerFile = resolve('var/banner.html');
writeFileSync(
  bannerFile,
  `<style>
  @font-face{font-family:B;src:url(${font('Bricolage-Variable.woff2')})}
  @font-face{font-family:G;src:url(${font('Geist-Variable.woff2')})}
  body{margin:0;background:#faf7f2;font-family:G;color:#1b1f2a}
  .w{height:320px;display:flex;align-items:center;gap:44px;padding:0 70px;box-sizing:border-box;border-bottom:6px solid #1b1f2a}
  .l{width:150px;height:150px;flex:none}.l svg{width:100%;height:100%}
  h1{font:800 92px/1 B;margin:0;letter-spacing:-2px}
  p{font:600 34px/1.3 G;margin:16px 0 0}
  em{font-style:normal;background:#0e7c7b;color:#fff;padding:0 10px;border-radius:10px}
  small{display:block;margin-top:14px;font:500 20px G;color:#5b6170}
</style><div class="w"><div class="l">${logo}</div><div><h1>Shortpaid</h1>
<p>The ledger says paid. The provider says pending.<br/>Find out what happened, then <em>pay once.</em></p>
<small>Stellar testnet · read-only checks against SDF's test anchor · recovery shown on a controlled fixture</small></div></div>`,
);
await banner.goto('file://' + bannerFile);
await banner.evaluate(() => document.fonts.ready);
await banner.screenshot({ path: `${OUT}/banner.png` });

console.log(errors.length ? `page errors: ${errors.join(' | ')}` : 'no page errors');
await browser.close();
